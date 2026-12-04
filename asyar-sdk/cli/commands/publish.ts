import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import * as fs from 'fs';
import { execSync, execFileSync } from 'child_process';
import { requireAuth, logout, login, getOrAuthorizeGitHub, STORE_URL } from '../lib/auth';
import { GitHubClient } from '../lib/github';
import { StoreClient, AuthExpiredError, SubmitResult } from '../lib/store';
import { packageExtension, computeChecksum } from '../lib/zip';
import { getExtensionRepoUrl, saveExtensionRepoUrl } from '../lib/config';
import {
  isOwnGitRoot,
  resolveExtensionGitRepo,
  ensureExtensionGitignore,
  ensureInitialCommit,
  findEnclosingParentOrigin,
} from '../lib/extensionRepo';
import {
  readOriginRepo,
  checkPublishGitState,
  checkReleaseTagMatchesHead,
} from '../lib/publishGitGuard';
import { prepareExtensionForPackaging, readPackagedReadme } from '../lib/packaging';

export function registerPublish(program: Command) {
  program
    .command('publish')
    .description('Package, release to GitHub, and submit to Asyar Store')
    .option('--dry-run', 'Run all steps but do not publish anything')
    .option('--reset-auth', 'Clear stored credentials and re-authenticate')
    .option('--repo <url>', 'GitHub repository URL (overrides auto-detection)')
    .action(async (opts) => {
      const cwd = process.cwd();

      if (opts.resetAuth) {
        await logout();
        console.log(chalk.green('✓ Credentials cleared'));
      }

      // 1–2. Validate, build and check the output (shared with `asyar pack`).
      const manifest = await prepareExtensionForPackaging(cwd);

      // 3. Authenticate with store (GitHub OAuth)
      const { storeToken, githubUsername } = await requireAuth();
      console.log(chalk.green('✓') + ` Authenticated as ${githubUsername}`);

      // 3b. Guard: check if this version is already live in the store
      try {
        const storeCheckRes = await fetch(`${STORE_URL}/api/extensions/${manifest.id}`);
        if (storeCheckRes.ok) {
          const existing = await storeCheckRes.json();
          if (existing.version && existing.version === manifest.version) {
            console.error(
              chalk.red(`\n✗ Version ${manifest.version} is already live in the store.`),
            );
            console.error(chalk.gray('  Bump the version in manifest.json before publishing.'));
            process.exit(1);
          }
        }
      } catch {
        // Store unreachable — skip this guard, will fail at submission if needed
      }

      // 4. Get GitHub Personal Access Token (for creating releases)
      const githubToken = await getOrAuthorizeGitHub();
      const github = new GitHubClient(githubToken);

      // 5. Resolve repo URL — in priority order:
      // 1. --repo flag (explicit override)
      // 2. git remote origin (already configured)
      // 3. ~/.asyar/config.json (stored from previous publish)
      // 4. Auto-create GitHub repo (first time, no remote anywhere)

      let repoUrl: string;

      let gitRepo = resolveExtensionGitRepo(cwd);

      if (opts.repo) {
        // Explicit --repo flag — validate it's a GitHub URL, store it, use it
        if (!/github\.com\//.test(opts.repo)) {
          console.error(chalk.red('✗ --repo must be a GitHub URL'));
          process.exit(1);
        }
        repoUrl = opts.repo.replace(/\.git$/, '');
        saveExtensionRepoUrl(manifest.id, repoUrl);
        console.log(chalk.green('✓') + ` Using repo: ${repoUrl}`);
      } else {
        // Try git remote from the owning repo (either standalone root or
        // unignored monorepo subdirectory). Gitignored subdirectories (e.g.
        // `Asyar-Project/extensions/foo/`) return null from
        // `resolveExtensionGitRepo` so they never hijack the launcher repo.
        let remoteUrl: string | null = null;
        if (gitRepo) {
          try {
            remoteUrl = execSync('git remote get-url origin', {
              cwd: gitRepo.repoRoot,
              stdio: 'pipe',
            })
              .toString()
              .trim()
              .replace('git@github.com:', 'https://github.com/')
              .replace(/\.git$/, '');
          } catch {
            // No remote on this repo — fall through to auto-create
          }
        }

        if (remoteUrl && /github\.com\//.test(remoteUrl)) {
          repoUrl = remoteUrl;
          saveExtensionRepoUrl(manifest.id, repoUrl);
          console.log(chalk.green('✓') + ` Using repo: ${repoUrl}`);
        } else {
          // Try stored config — but invalidate it if it points to the
          // parent monorepo's origin (a "parent-repo trap" from an
          // earlier broken publish that ran before the isOwnGitRoot
          // guard existed; the wrong URL got saved and would otherwise
          // poison every subsequent run). We run this check ALWAYS,
          // not just when !isOwnGitRoot, because a leftover empty
          // `.git/` from an interrupted run makes cwd "its own" root
          // even though the stored URL is still the parent's.
          let storedRepoUrl = getExtensionRepoUrl(manifest.id);
          if (storedRepoUrl) {
            const parentOrigin = findEnclosingParentOrigin(cwd);
            if (parentOrigin && storedRepoUrl === parentOrigin) {
              console.log(
                chalk.yellow('⚠') +
                  ` Stored repo equals the parent monorepo's origin (${parentOrigin}) — discarding stale entry and auto-creating a dedicated repo for this extension.`,
              );
              storedRepoUrl = null;
            }
          }

          if (storedRepoUrl) {
            repoUrl = storedRepoUrl;
            console.log(chalk.green('✓') + ` Using stored repo: ${repoUrl}`);
          } else {
            // Auto-create GitHub repo
            console.log(chalk.cyan('\nNo GitHub repository found for this extension.'));
            console.log(chalk.cyan('Creating one automatically...\n'));

            // Derive a repo name from the extension ID
            // com.xoshbin.greeting → asyar-greeting-extension
            const repoName = 'asyar-' + manifest.id.split('.').pop() + '-extension';

            const createSpinner = ora(`Creating GitHub repo: ${repoName}...`).start();

            let newRepo: { html_url: string; clone_url: string; ssh_url: string };
            try {
              newRepo = await github.createRepo({
                name: repoName,
                description: manifest.description,
                isPrivate: false,
              });
              createSpinner.succeed(`Repository created: ${newRepo.html_url}`);
            } catch (err: any) {
              // 422 means repo already exists — try to use it
              if (err.message?.includes('422')) {
                createSpinner.warn(`Repository "${repoName}" already exists — using it`);
                try {
                  const existingRepo = await github.getRepo(githubUsername, repoName);
                  newRepo = {
                    html_url: existingRepo.html_url,
                    clone_url: existingRepo.clone_url,
                    ssh_url: existingRepo.ssh_url,
                  };
                } catch {
                  createSpinner.fail(`Repository "${repoName}" exists but is not accessible`);
                  console.error(
                    chalk.gray(
                      `  Use --repo https://github.com/${githubUsername}/${repoName} to specify it explicitly`,
                    ),
                  );
                  process.exit(1);
                }
              } else {
                createSpinner.fail('Failed to create repository');
                console.error(chalk.red('✗ ' + err.message));
                process.exit(1);
              }
            }

            repoUrl = newRepo.html_url;

            // Configure git remote and push
            const pushSpinner = ora('Configuring git remote and pushing...').start();
            try {
              // Initialize git repo if cwd is NOT already its own git root.
              // `git rev-parse --git-dir` walks up and finds a parent repo's
              // .git too, so we can't use it on its own — must verify the
              // root is cwd itself (otherwise a parent monorepo would absorb
              // the commit and ignore the extension via .gitignore).
              ensureExtensionGitignore(cwd);
              if (!isOwnGitRoot(cwd)) {
                execSync('git init -b main', { cwd, stdio: 'pipe' });
              }
              // Idempotent: handles both fresh init AND leftover empty .git
              // from an interrupted earlier run.
              ensureInitialCommit(cwd);

              // Add remote (use HTTPS, not SSH, for reliability). If origin
              // already exists from a prior partial run, replace its URL
              // rather than failing with "remote already exists".
              try {
                execFileSync('git', ['remote', 'add', 'origin', newRepo.clone_url], {
                  cwd,
                  stdio: 'pipe',
                });
              } catch {
                execFileSync('git', ['remote', 'set-url', 'origin', newRepo.clone_url], {
                  cwd,
                  stdio: 'pipe',
                });
              }

              // Push
              try {
                execSync('git push -u origin main', { cwd, stdio: 'pipe' });
              } catch {
                try {
                  execSync('git push -u origin master', { cwd, stdio: 'pipe' });
                } catch {
                  // Both branch names failed — try force push on main
                  execSync('git push -u origin main --force', { cwd, stdio: 'pipe' });
                }
              }
              pushSpinner.succeed('Pushed to GitHub');
            } catch (err: any) {
              pushSpinner.fail('Failed to push to GitHub');
              console.error(chalk.red('✗ ' + err.message));
              console.error(
                chalk.gray(
                  `  Repo was created at ${repoUrl}\n` +
                    `  Push manually with: git push -u origin main --force\n` +
                    `  Then run "asyar publish" again.`,
                ),
              );
              process.exit(1);
            }

            // Store for future publishes
            saveExtensionRepoUrl(manifest.id, repoUrl);
            console.log(chalk.green('✓') + ` Repo URL saved for future publishes`);
          }
        }
      }

      // Refresh repository metadata in case auto-create initialized a new
      // standalone git repo inside `cwd`.
      gitRepo = resolveExtensionGitRepo(cwd);

      // At this point repoUrl is guaranteed to be set
      const repoMatch = repoUrl.match(/github\.com\/([^\/]+)\/([^\/]+)/);
      if (!repoMatch) {
        console.error(chalk.red('✗ Could not parse owner/repo from: ' + repoUrl));
        process.exit(1);
      }
      const [, owner, repo] = repoMatch;

      // 5b. The zip is built from local files, but the Store reads the tag
      // on GitHub. Make them the same commit.
      let targetSha: string | undefined;
      const gitState = checkPublishGitState(cwd, { owner, repo });
      if (gitState.status === 'blocked') {
        console.error(chalk.red('\n✗ ' + gitState.reason));
        console.error(chalk.gray('  ' + gitState.hint));
        process.exit(1);
      } else if (gitState.status === 'unverifiable') {
        console.log(
          chalk.yellow('⚠') +
            ` Can't check that GitHub has the same files as your build: ${gitState.reason}.` +
            ' The release will tag the default branch on GitHub.',
        );
      } else {
        targetSha = gitState.headSha;
        console.log(chalk.green('✓') + ` Commit ${targetSha.slice(0, 7)} is pushed`);
      }

      const owningOrigin = gitRepo ? readOriginRepo(gitRepo.repoRoot) : null;
      const targetMatchesLocalRepo =
        Boolean(owningOrigin) &&
        owningOrigin!.owner.toLowerCase() === owner.toLowerCase() &&
        owningOrigin!.repo.toLowerCase() === repo.toLowerCase();
      const useMonorepoLayout = Boolean(gitRepo?.isMonorepo && targetMatchesLocalRepo);

      // 6. Check version not already released
      const releaseTag = useMonorepoLayout
        ? `${manifest.id}@v${manifest.version}`
        : `v${manifest.version}`;
      const existingRelease = await github.getRelease(owner, repo, releaseTag);

      // 6b. An existing tag (a resumed publish, or one made by hand) must
      // already point at this commit.
      if (targetSha) {
        const tagSha = await github.getCommitSha(owner, repo, releaseTag).catch(() => null);
        if (tagSha) {
          const tagCheck = checkReleaseTagMatchesHead(releaseTag, tagSha, targetSha);
          if (tagCheck.status === 'blocked') {
            console.error(chalk.red('\n✗ ' + tagCheck.reason));
            console.error(chalk.gray('  ' + tagCheck.hint));
            process.exit(1);
          }
        }
      }

      // 6c. README ships inside the package, with relative links pinned to
      // this release tag so they work on asyar.org and in the launcher.
      const packagedReadme = readPackagedReadme(
        cwd,
        {
          owner,
          repo,
          ref: releaseTag,
          subpath: useMonorepoLayout ? gitRepo?.subdir || undefined : undefined,
        },
        useMonorepoLayout ? gitRepo?.repoRoot : undefined,
      );

      // 7. Package
      const pkgSpinner = ora('Packaging extension...').start();
      let { zipPath, checksum, sizeBytes } = packageExtension(
        cwd,
        manifest.id,
        manifest.version,
        manifest.type === 'theme',
        packagedReadme,
      );
      pkgSpinner.succeed(`Extension packaged (${(sizeBytes / 1024).toFixed(1)} kB)`);

      if (opts.dryRun) {
        console.log(chalk.yellow('\n[Dry Run] Would publish:'));
        console.log(chalk.gray(`  Repo:     ${repoUrl}`));
        console.log(chalk.gray(`  Tag:      ${releaseTag}`));
        console.log(chalk.gray(`  Checksum: ${checksum}`));
        console.log(chalk.gray(`  Zip:      ${zipPath}`));
        console.log(chalk.yellow('\nDry run complete — nothing was published.'));
        return;
      }

      let downloadUrl: string;
      let releaseHtmlUrl: string;

      try {
        if (existingRelease) {
          // Find existing zip asset
          const existingAsset = existingRelease.assets?.find((a: any) => a.name.endsWith('.zip'));

          if (existingAsset) {
            // Release and asset both exist — fully completed in previous run
            console.log(
              chalk.yellow(
                `⚠ Release ${releaseTag} already exists — resuming from store submission`,
              ),
            );
            downloadUrl = existingAsset.browser_download_url;
            releaseHtmlUrl = existingRelease.html_url;

            // Compute checksum from the ACTUAL uploaded file (not the fresh local build)
            const resumeSpinner = ora('Verifying existing asset checksum...').start();
            const assetResponse = await fetch(existingAsset.browser_download_url);
            const assetBuffer = Buffer.from(await assetResponse.arrayBuffer());
            checksum = computeChecksum(assetBuffer);
            resumeSpinner.succeed('Existing asset checksum verified');
          } else {
            // Release exists but asset missing — upload asset only
            const uploadSpinner = ora('Uploading missing asset to existing release...').start();
            const zipBuffer = fs.readFileSync(zipPath);
            const asset = await github.uploadReleaseAsset(
              existingRelease.upload_url,
              zipBuffer,
              `${manifest.id}-${manifest.version}.zip`,
            );
            uploadSpinner.succeed('Asset uploaded to existing release');
            downloadUrl = asset.browser_download_url;
            releaseHtmlUrl = existingRelease.html_url;
          }
        } else {
          // Fresh publish — create release and upload asset
          const releaseBody =
            manifest.type === 'theme'
              ? [
                  manifest.description,
                  '',
                  '## Theme',
                  'Install in Asyar via Settings → Appearance → Custom Themes.',
                  '',
                  '_Published via Asyar CLI_',
                ].join('\n')
              : [
                  manifest.description,
                  '',
                  '## Commands',
                  ...manifest.commands.map((c) => `- **${c.name}**: ${c.description}`),
                  '',
                  '_Published via Asyar CLI_',
                ].join('\n');

          const releaseSpinner = ora('Creating GitHub Release...').start();
          const release = await github.createRelease(owner, repo, {
            tag: releaseTag,
            name: `${manifest.name} ${releaseTag}`,
            body: releaseBody,
            targetCommitish: targetSha,
          });
          releaseSpinner.succeed(`GitHub Release created: ${releaseTag}`);

          const uploadSpinner = ora('Uploading package...').start();
          const zipBuffer = fs.readFileSync(zipPath);
          const asset = await github.uploadReleaseAsset(
            release.upload_url,
            zipBuffer,
            `${manifest.id}-${manifest.version}.zip`,
          );
          uploadSpinner.succeed('Package uploaded');
          downloadUrl = asset.browser_download_url;
          releaseHtmlUrl = release.html_url;
        }
      } finally {
        fs.rmSync(zipPath, { force: true });
      }

      // 10. Notify Asyar Store
      const storeSpinner = ora('Submitting to Asyar Store...').start();
      let store = new StoreClient(storeToken);

      let submission: SubmitResult;
      try {
        submission = await store.submitExtension({
          repoUrl,
          extensionId: manifest.id,
          version: manifest.version,
          releaseTag,
          downloadUrl,
          checksum,
        });
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          storeSpinner.warn('Store session expired — re-authenticating...');
          await logout();
          const { storeToken: freshToken } = await login();

          storeSpinner.start('Retrying store submission...');
          store = new StoreClient(freshToken);
          submission = await store.submitExtension({
            repoUrl,
            extensionId: manifest.id,
            version: manifest.version,
            releaseTag,
            downloadUrl,
            checksum,
          });
        } else {
          storeSpinner.fail('Store submission failed');
          throw err;
        }
      }

      storeSpinner.succeed('Store submission complete');

      // Handle each result state
      if (submission.status === 'already_pending') {
        console.log(chalk.yellow('\n⚠ Already submitted and pending review'));
        if (submission.trackingUrl) {
          console.log(chalk.gray(`  Track: ${submission.trackingUrl}`));
        }
        console.log(chalk.gray('  No action needed — your extension is in the review queue.'));
        process.exit(0);
      }

      if (submission.status === 'already_approved') {
        console.log(chalk.yellow('\n⚠ This version is already approved in the store'));
        console.log(chalk.gray('  Bump the version in manifest.json to publish an update.'));
        process.exit(0);
      }

      // Fresh submission — show full success output
      console.log(chalk.green('\n✓ Published successfully!\n'));
      console.log(`  ${chalk.bold('Extension:')}  ${manifest.name} v${manifest.version}`);
      console.log(`  ${chalk.bold('GitHub:')}     ${releaseHtmlUrl}`);
      console.log(`  ${chalk.bold('Status:')}     Pending review`);
      console.log(`  ${chalk.bold('Track:')}      ${submission.trackingUrl}`);
      console.log(chalk.gray('\nYour extension will appear in the store once approved.'));
    });
}

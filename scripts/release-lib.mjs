import semver from 'semver';

export const VERSION_KEYWORDS = ['patch', 'minor', 'major', 'beta'];

// Windows MSI/WiX requires any pre-release identifier to be numeric-only.
const EXPLICIT_VERSION_RE = /^\d+\.\d+\.\d+(-[0-9]+(\.[0-9]+)*)?$/;

export function computeNextVersion(currentVersion, input) {
  if (VERSION_KEYWORDS.includes(input)) {
    if (input === 'beta') {
      const isNumericRelease = EXPLICIT_VERSION_RE.test(currentVersion);
      return currentVersion.includes('-') && isNumericRelease
        ? semver.inc(currentVersion, 'prerelease')
        : semver.inc(currentVersion, 'prepatch');
    }
    return semver.inc(currentVersion, input);
  }
  if (!EXPLICIT_VERSION_RE.test(input)) {
    throw new Error(
      `Invalid version: "${input}". Windows compatibility requires any ` +
        `pre-release suffix to be numeric-only (use "0.1.0-1", not "0.1.0-beta").`,
    );
  }
  return input;
}

import { execSync } from 'node:child_process';
import { stdin as defaultInput, stdout as defaultOutput } from 'node:process';
import { createInterface } from 'node:readline/promises';

export function makeExec({ dryRun = false, log = console.log } = {}) {
  return {
    dryRun,
    run(cmd, cwd) {
      if (dryRun) {
        log(`[dry-run] ${cmd}`);
        return;
      }
      execSync(cmd, { cwd, stdio: 'inherit' });
    },
    runQuiet(cmd, cwd) {
      if (dryRun) {
        log(`[dry-run] ${cmd}`);
        return;
      }
      try {
        execSync(cmd, { cwd, stdio: 'pipe' });
      } catch {
        /* best-effort */
      }
    },
    capture(cmd, cwd) {
      return execSync(cmd, { cwd, stdio: 'pipe' }).toString().trim();
    },
  };
}

export function assertCleanTree(exec, cwd) {
  if (exec.capture('git status --porcelain', cwd)) {
    throw new Error('Working tree is not clean. Commit or stash changes before releasing.');
  }
}

function parseRemoteVersionTags(output, prefix) {
  const versions = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const ref = trimmed.split(/\s+/)[1];
    if (!ref || !ref.startsWith(`refs/tags/${prefix}`) || ref.endsWith('^{}')) continue;
    const tagName = ref.slice('refs/tags/'.length);
    const version = tagName.slice(prefix.length);
    if (semver.valid(version)) {
      versions.push({ tagName, version });
    }
  }
  return versions;
}

function getTagPrefix(tag) {
  if (tag.startsWith('sdk-v')) return 'sdk-v';
  if (tag.startsWith('v')) return 'v';
  return '';
}

export function resolveBaseVersion(exec, { localVersion, tagPrefix, cwd, log = console.log }) {
  let output = '';
  try {
    output = exec.capture(`git ls-remote --tags origin "refs/tags/${tagPrefix}*"`, cwd);
  } catch {
    return localVersion;
  }
  const remoteVersions = parseRemoteVersionTags(output, tagPrefix);
  if (remoteVersions.length === 0) return localVersion;

  remoteVersions.sort((a, b) => semver.rcompare(a.version, b.version));
  const highest = remoteVersions[0];
  if (semver.valid(localVersion) && semver.gt(highest.version, localVersion)) {
    log(
      `ℹ️  Remote tag ${highest.tagName} is ahead of local package.json (${localVersion}); using ${highest.version} as base version.`,
    );
    return highest.version;
  }
  return localVersion;
}

export function assertTagNotOnRemote(exec, tag, cwd) {
  const prefix = getTagPrefix(tag);
  if (!prefix) {
    const existing = exec.capture(`git ls-remote --tags origin refs/tags/${tag}`, cwd);
    if (existing) {
      throw new Error(
        `Tag ${tag} already exists on the remote. This version was already released. ` +
          `Bump to a higher version, or delete the tag to re-release.`,
      );
    }
    return;
  }

  const output = exec.capture(`git ls-remote --tags origin "refs/tags/${prefix}*"`, cwd);
  const remoteTags = parseRemoteVersionTags(output, prefix);

  if (remoteTags.some((t) => t.tagName === tag)) {
    throw new Error(
      `Tag ${tag} already exists on the remote. This version was already released. ` +
        `Bump to a higher version, or delete the tag to re-release.`,
    );
  }

  const targetVersion = tag.slice(prefix.length);
  if (semver.valid(targetVersion) && remoteTags.length > 0) {
    remoteTags.sort((a, b) => semver.rcompare(a.version, b.version));
    const highest = remoteTags[0];
    if (semver.gt(highest.version, targetVersion)) {
      throw new Error(
        `Version ${targetVersion} (${tag}) is lower than existing remote tag ${highest.tagName}. ` +
          `Never tag a pre-release or lower version after a higher release is already published; ` +
          `bump to a higher version (e.g. ${semver.inc(highest.version, 'prepatch')} for a beta ` +
          `or ${semver.inc(highest.version, 'patch')} for a stable release).`,
      );
    }
  }
}

/**
 * Prompts the user with a yes/no question using readline.
 *
 * @param {string} question - The prompt question to display.
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream }} [options] - Stream overrides.
 * @returns {Promise<boolean>} True if user confirmed ('y' or 'yes'), false otherwise.
 * @throws {Error} If confirmation input is closed before receiving an answer.
 */
export async function defaultPrompt(
  question,
  { input = defaultInput, output = defaultOutput } = {},
) {
  if (input.readableEnded || input.destroyed) {
    throw new Error('Confirmation input closed. Re-run with --yes (-y) to proceed.');
  }
  const rl = createInterface({ input, output });
  let settled = false;
  try {
    const closed = new Promise((_, reject) => {
      rl.once('close', () => {
        if (!settled) {
          reject(new Error('Confirmation input closed. Re-run with --yes (-y) to proceed.'));
        }
      });
    });
    const answer = await Promise.race([rl.question(question), closed]);
    settled = true;
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    settled = true;
    rl.close();
  }
}

/**
 * Asserts readiness for graduating to a stable release.
 *
 * Inspects Git history for prior beta tags and warns if un-tested commits exist
 * on main/HEAD or if no prior beta was cut for this release cycle.
 *
 * @param {ReturnType<typeof makeExec>} exec - The exec helper instance.
 * @param {object} options - Configuration options.
 * @param {string} options.cwd - The directory to execute git commands in.
 * @param {string} options.targetVersion - The version being released.
 * @param {boolean} [options.yes=false] - If true, bypass interactive confirmation prompts.
 * @param {((q: string) => Promise<boolean>)|null} [options.prompt=null] - Custom prompter override.
 * @param {(msg: string) => void} [options.log=console.log] - Logging function.
 * @returns {Promise<void>}
 * @throws {Error} If the release is aborted by user or git inspection fails.
 */
export async function assertStableBetaReadiness(
  exec,
  { cwd, targetVersion, yes = false, prompt = null, log = console.log } = {},
) {
  // Only stable releases (without pre-release hyphen) need beta readiness verification.
  if (targetVersion.includes('-')) {
    return;
  }

  const ask = prompt ?? defaultPrompt;

  const tagOutput = exec.capture(`git tag -l "v${targetVersion}-*" --sort=-v:refname`, cwd);
  const tags = tagOutput
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);

  if (tags.length === 0) {
    log(`\n⚠️  Notice: No prior beta (v${targetVersion}-*) was found for this version.`);
    log(`   You are releasing ${targetVersion} directly to Stable without prior beta testing.\n`);

    if (exec.dryRun) {
      log(
        `[dry-run] Would prompt: "Continue releasing ${targetVersion} directly to Stable? [y/N]"`,
      );
      return;
    }

    if (yes) {
      log(`✓ Proceeding directly to Stable (--yes passed).`);
      return;
    }

    const confirmed = await ask(`Continue releasing ${targetVersion} directly to Stable? [y/N] `);
    if (!confirmed) {
      throw new Error('Release aborted by user.');
    }
    return;
  }

  const latestBetaTag = tags[0];
  const baseBranch = 'main';
  let logTarget = `${latestBetaTag}..HEAD`;
  try {
    exec.capture(`git rev-parse --verify ${baseBranch}`, cwd);
    logTarget = `${latestBetaTag}..HEAD ${latestBetaTag}..${baseBranch}`;
  } catch {
    /* baseBranch ref does not exist locally; check HEAD only */
  }

  const logOutput = exec.capture(`git log ${logTarget} --oneline`, cwd);
  const commits = logOutput
    .split('\n')
    .map((c) => c.trim())
    .filter(Boolean);

  if (commits.length === 0) {
    log(`✓ Last beta was ${latestBetaTag}. No new commits on main.`);
    return;
  }

  const count = commits.length;
  const commitSummary = count === 1 ? '1 commit was' : `${count} commits were`;
  log(`\n⚠️  Warning: ${commitSummary} merged to main since the last beta (${latestBetaTag}):`);
  const displayCommits = commits.slice(0, 10);
  for (const c of displayCommits) {
    log(`   - ${c}`);
  }
  if (commits.length > 10) {
    log(`   ... and ${commits.length - 10} more commits`);
  }
  log('');

  if (exec.dryRun) {
    log(
      `[dry-run] Would prompt: "Do you want to include these in Stable ${targetVersion} directly? [y/N]"`,
    );
    return;
  }

  if (yes) {
    log(`✓ Proceeding with ${count} un-tested commit(s) in Stable (--yes passed).`);
    return;
  }

  const confirmed = await ask(
    `Do you want to include these in Stable ${targetVersion} directly? [y/N] `,
  );
  if (!confirmed) {
    throw new Error('Release aborted by user.');
  }
}

export function releaseViaPr(exec, { cwd, tag, branch, files, commitMessage, prTitle, prBody }) {
  exec.runQuiet(`git branch -D ${branch}`, cwd);
  exec.runQuiet(`git tag -d ${tag}`, cwd);
  exec.run(`git checkout -b ${branch}`, cwd);
  exec.run(`git add ${files.join(' ')}`, cwd);
  exec.run(`git commit -m ${JSON.stringify(commitMessage)}`, cwd);
  exec.run(`git tag ${tag}`, cwd);
  exec.run(`git push origin ${branch} ${tag}`, cwd);
  let prUrl = '';
  if (!exec.dryRun) {
    try {
      prUrl = exec.capture(
        `gh pr create --base main --head ${branch} ` +
          `--title ${JSON.stringify(prTitle)} --body ${JSON.stringify(prBody)}`,
        cwd,
      );
    } catch {
      /* gh missing or PR exists; maintainer opens it manually */
    }
  }
  exec.runQuiet('git checkout main', cwd);
  return prUrl;
}

export function syncLockfile(exec, monorepoRoot) {
  exec.run('pnpm install', monorepoRoot);
}

import { Command } from '@tauri-apps/plugin-shell';
import { openPath } from '@tauri-apps/plugin-opener';
import {
  buildInstallCommand,
  buildRunScriptCommand,
  formatShellCommand,
} from 'asyar-sdk/packageManager';
import { logService } from '../../services/log/logService';
import {
  writeTextFileAbsolute,
  mkdirAbsolute,
  checkPathExists,
  registerDevExtension,
} from '../../lib/ipc/commands';
import { resolveLauncherPackageManager } from './packageManagerResolver';

async function writeTextFile(path: string, content: string) {
  await writeTextFileAbsolute(path, content);
}

async function mkdir(path: string) {
  await mkdirAbsolute(path);
}

async function exists(path: string): Promise<boolean> {
  return checkPathExists(path);
}

const isWindows =
  typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('win');
const npmCommand = isWindows ? 'npm-cmd' : 'npm';
const codeCommand = isWindows ? 'code-cmd' : 'code';

/**
 * Resolve the SDK version to use in scaffolded extensions.
 * Tries npm registry first (always gets the latest published version),
 * falls back to a safe default if offline.
 */
async function getLatestSdkVersion(): Promise<string> {
  try {
    const cmd = Command.create(npmCommand, ['view', 'asyar-sdk', 'version']);
    const output = await cmd.execute();
    if (output.code === 0 && output.stdout.trim()) {
      return `^${output.stdout.trim()}`;
    }
  } catch {}
  return '^4.27.0'; // Offline fallback
}

/**
 * Whether the published SDK exposes the `./vite` build helper. The scaffold
 * pins the npm version, which can lag the workspace; importing a missing
 * subpath would break the first install of every new extension.
 */
async function sdkExposesViteHelper(): Promise<boolean> {
  try {
    const cmd = Command.create(npmCommand, ['view', 'asyar-sdk', 'exports', '--json']);
    const output = await cmd.execute();
    if (output.code === 0) return './vite' in JSON.parse(output.stdout);
  } catch {}
  return false;
}

// ── Shared templates (all non-theme types) ──────────────────────────────────
import packageJsonTmpl from './template/package.json.tmpl?raw';
import viteConfigTmpl from './template/vite.config.ts.tmpl?raw';
import viteConfigLegacyTmpl from './template/vite.config.legacy.ts.tmpl?raw';
import tsconfigTmpl from './template/tsconfig.json.tmpl?raw';
import readmeTmpl from './template/README.md.tmpl?raw';
import agentsMdTmpl from './template/AGENTS.md.tmpl?raw';
import viewHtmlTmpl from './template/view.html.tmpl?raw';
import workerHtmlTmpl from './template/worker.html.tmpl?raw';

// ── View type (mode=view only) ──────────────────────────────────────────────
import manifestViewTmpl from './template/manifest.json.tmpl?raw';
import viewTsTmpl from './template/src/view.ts.tmpl?raw';
import defaultViewTmpl from './template/src/DefaultView.svelte.tmpl?raw';

// ── Result type (searchable + view for detail) ──────────────────────────────
import manifestResultTmpl from './template/manifest.json.result.tmpl?raw';
import viewTsResultTmpl from './template/src/view.ts.result.tmpl?raw';
import workerTsResultTmpl from './template/src/worker.ts.result.tmpl?raw';
import detailViewTmpl from './template/src/DetailView.svelte.result.tmpl?raw';

// ── Logic type (mode=background only) ───────────────────────────────────────
import manifestLogicTmpl from './template/manifest.json.logic.tmpl?raw';
import workerTsLogicTmpl from './template/src/worker.ts.logic.tmpl?raw';

// ── Theme type ──────────────────────────────────────────────────────────────
import manifestThemeTmpl from './template/manifest.json.theme.tmpl?raw';
import themeJsonTmpl from './template/theme.json.tmpl?raw';
import readmeThemeTmpl from './template/README.md.theme.tmpl?raw';

export type ExtensionType = 'view' | 'result' | 'logic' | 'theme';

export interface ScaffoldOptions {
  name: string;
  id: string;
  description: string;
  location: string;
  extensionType: ExtensionType;
  onProgress: (status: string) => void;
}

export async function generateExtension(options: ScaffoldOptions): Promise<void> {
  const { name, id, description, location, extensionType, onProgress } = options;

  onProgress('Preparing file system...');

  if (!(await exists(location))) {
    await mkdir(location);
  }

  // ── Theme path: no JS, no build, no SDK dependency ────────────────────────
  if (extensionType === 'theme') {
    onProgress('Writing theme files...');
    const populateBasic = (tmpl: string) =>
      tmpl
        .replaceAll('{{EXTENSION_NAME}}', name)
        .replaceAll('{{EXTENSION_ID}}', id)
        .replaceAll('{{EXTENSION_DESC}}', description);

    await writeTextFile(`${location}/manifest.json`, populateBasic(manifestThemeTmpl));
    await writeTextFile(`${location}/theme.json`, themeJsonTmpl);
    await writeTextFile(`${location}/.gitignore`, '*.zip\n');
    await writeTextFile(`${location}/README.md`, populateBasic(readmeThemeTmpl));

    onProgress('Opening IDE...');
    try {
      const codeCmd = Command.create(codeCommand, ['.'], { cwd: location });
      await codeCmd.execute();
    } catch {
      try {
        await openPath(location);
      } catch (fallbackError) {
        logService.debug(`Could not open folder automatically: ${fallbackError}`);
      }
    }
    onProgress('Done!');
    return;
  }

  onProgress('Resolving latest SDK version...');
  const sdkVersion = await getLatestSdkVersion();
  const useViteHelper = await sdkExposesViteHelper();
  const viteConfig = useViteHelper ? viteConfigTmpl : viteConfigLegacyTmpl;

  const populate = (tmpl: string) =>
    tmpl
      .replaceAll('{{EXTENSION_NAME}}', name)
      .replaceAll('{{EXTENSION_ID}}', id)
      .replaceAll('{{EXTENSION_DESC}}', description)
      .replaceAll('{{SDK_VERSION}}', sdkVersion);

  onProgress('Writing scaffold files...');

  // ── Shared root files (all non-theme types) ───────────────────────────────
  await writeTextFile(`${location}/package.json`, populate(packageJsonTmpl));
  await writeTextFile(`${location}/vite.config.ts`, populate(viteConfig));
  await writeTextFile(`${location}/tsconfig.json`, populate(tsconfigTmpl));
  await writeTextFile(`${location}/.gitignore`, 'node_modules\ndist\n.env\n*.zip\n');
  await writeTextFile(`${location}/README.md`, populate(readmeTmpl));
  if (!(await exists(`${location}/AGENTS.md`))) {
    await writeTextFile(`${location}/AGENTS.md`, populate(agentsMdTmpl));
  }

  // ── src/ directory ────────────────────────────────────────────────────────
  if (!(await exists(`${location}/src`))) {
    await mkdir(`${location}/src`);
  }

  // ── Type-specific files ───────────────────────────────────────────────────
  if (extensionType === 'view') {
    // view-only: src/view.ts + DefaultView.svelte (view.html is synthesized by modern SDK)
    await writeTextFile(`${location}/manifest.json`, populate(manifestViewTmpl));
    if (!useViteHelper) {
      await writeTextFile(`${location}/view.html`, populate(viewHtmlTmpl));
    }
    await writeTextFile(`${location}/src/view.ts`, populate(viewTsTmpl));
    await writeTextFile(`${location}/src/DefaultView.svelte`, populate(defaultViewTmpl));
  } else if (extensionType === 'result') {
    // result: dual-entry — worker owns search(), view mounts DetailView
    await writeTextFile(`${location}/manifest.json`, populate(manifestResultTmpl));
    if (!useViteHelper) {
      await writeTextFile(`${location}/view.html`, populate(viewHtmlTmpl));
      await writeTextFile(`${location}/worker.html`, populate(workerHtmlTmpl));
    }
    await writeTextFile(`${location}/src/view.ts`, populate(viewTsResultTmpl));
    await writeTextFile(`${location}/src/worker.ts`, populate(workerTsResultTmpl));
    await writeTextFile(`${location}/src/DetailView.svelte`, populate(detailViewTmpl));
  } else if (extensionType === 'logic') {
    // logic: worker-only (no view). Background command + optional search().
    await writeTextFile(`${location}/manifest.json`, populate(manifestLogicTmpl));
    if (!useViteHelper) {
      await writeTextFile(`${location}/worker.html`, populate(workerHtmlTmpl));
    }
    await writeTextFile(`${location}/src/worker.ts`, populate(workerTsLogicTmpl));
  }

  // ── Install & build ───────────────────────────────────────────────────────
  const resolvedPm = (await resolveLauncherPackageManager(location, isWindows)) ?? {
    pm: 'pnpm' as const,
    source: 'path' as const,
    executable: 'pnpm',
  };
  const installShellCmd = formatShellCommand(buildInstallCommand(resolvedPm), isWindows);
  const buildShellCmd = formatShellCommand(buildRunScriptCommand(resolvedPm, 'build'), isWindows);

  const runShell = async (shellCmd: string, label: string): Promise<number | null> => {
    const cmd = isWindows
      ? Command.create('cmd-exe', ['/c', shellCmd], { cwd: location })
      : Command.create('sh', ['-l', '-c', shellCmd], { cwd: location });
    cmd.on('error', (error) => logService.error(`${label} error: "${error}"`));
    cmd.stdout.on('data', (line) => logService.debug(`${label}: "${line}"`));
    cmd.stderr.on('data', (line) => logService.error(`${label} err: "${line}"`));
    const output = await cmd.execute();
    return output.code;
  };

  onProgress(`Running '${installShellCmd}'... (this may take a minute)`);

  try {
    const installCode = await runShell(installShellCmd, `${resolvedPm.pm} install`);
    if (installCode !== 0) {
      throw new Error(`${installShellCmd} failed with code ${installCode}`);
    }

    onProgress('Building extension...');

    const buildCode = await runShell(buildShellCmd, `${resolvedPm.pm} build`);
    if (buildCode !== 0) {
      throw new Error(`${buildShellCmd} failed with code ${buildCode}`);
    }
  } catch (error) {
    logService.error(`Failed to run commands automatically: ${error}`);
    onProgress(
      `Note: Could not build automatically. Please run '${installShellCmd} && ${buildShellCmd}' in the extension directory.`,
    );
  }

  // ── Register dev extension ────────────────────────────────────────────────
  onProgress('Registering development extension...');
  const registered = await registerDevExtension(id, location);
  if (!registered) {
    onProgress("Note: Failed to register for auto-loading. You may need to run 'asyar link'.");
  }

  // ── Open IDE ──────────────────────────────────────────────────────────────
  onProgress('Opening IDE...');
  try {
    const codeCmd = Command.create(codeCommand, ['.'], { cwd: location });
    await codeCmd.execute();
  } catch {
    try {
      await openPath(location);
    } catch (fallbackError) {
      logService.debug(`Could not open folder automatically: ${fallbackError}`);
    }
  }

  onProgress('Done!');
}

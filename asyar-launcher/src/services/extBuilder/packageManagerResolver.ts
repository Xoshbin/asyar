import { Command } from '@tauri-apps/plugin-shell';
import {
  resolvePackageManager,
  type PackageManagerId,
  type ResolvedPackageManager,
} from 'asyar-sdk/packageManager';
import { checkPathExists } from '../../lib/ipc/commands';
import { resolveRuntime } from '../../lib/ipc/runtimeCommands';

function detectWindows(): boolean {
  return typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('win');
}

async function isCommandOnPath(pm: PackageManagerId, isWindows: boolean): Promise<boolean> {
  try {
    const cmd = isWindows
      ? Command.create('cmd-exe', ['/c', `where ${pm}`])
      : Command.create('sh', ['-l', '-c', `command -v ${pm}`]);
    const out = await cmd.execute();
    return out.code === 0;
  } catch {
    return false;
  }
}

/**
 * Resolves the package manager for an extension directory in the launcher:
 * 1. Existing lockfile in `extensionDir`
 * 2. Installed tool on PATH (`pnpm`, `bun`, `npm`, `yarn`)
 * 3. Asyar's managed `bun` runtime via `RuntimeManager`
 */
export async function resolveLauncherPackageManager(
  extensionDir?: string,
  isWindows: boolean = detectWindows(),
): Promise<ResolvedPackageManager | null> {
  let managedBunPath: string | null = null;
  try {
    managedBunPath = await resolveRuntime('bun');
  } catch {
    managedBunPath = null;
  }

  return resolvePackageManager({
    hasLockfile: async (filename: string) => {
      if (!extensionDir) return false;
      try {
        return await checkPathExists(`${extensionDir}/${filename}`);
      } catch {
        return false;
      }
    },
    hasCommand: (pm: PackageManagerId) => isCommandOnPath(pm, isWindows),
    managedBunPath,
  });
}

/**
 * Pure, environment-agnostic package manager & JS runtime specification.
 *
 * Zero Node.js, DOM, or Tauri imports so the exact same rules can be shared by:
 * - `asyar-sdk` CLI (Node / Bun)
 * - `asyar-launcher` (Tauri webview + RuntimeManager)
 * - `asyar-ext-builder` (Bun sidecar)
 */

export type PackageManagerId = 'pnpm' | 'bun' | 'npm' | 'yarn';

export type PackageManagerSource = 'env' | 'lockfile' | 'path' | 'managed';

export interface ResolvedPackageManager {
  pm: PackageManagerId;
  source: PackageManagerSource;
  /** Binary name (`pnpm`, `bun`, `npm`, `yarn`) or full path to managed `bun`. */
  executable: string;
}

export interface CommandSpec {
  program: string;
  args: string[];
}

export interface SyncPackageManagerProbe {
  envOverride?: string | null;
  hasLockfile: (filename: string) => boolean;
  hasCommand: (pm: PackageManagerId) => boolean;
  managedBunPath?: string | null;
}

export interface AsyncPackageManagerProbe {
  envOverride?: string | null;
  hasLockfile: (filename: string) => boolean | Promise<boolean>;
  hasCommand: (pm: PackageManagerId) => boolean | Promise<boolean>;
  managedBunPath?: string | null;
}

/** Default PATH detection order when neither ASYAR_PM nor a lockfile is present. */
export const PACKAGE_MANAGERS: readonly PackageManagerId[] = ['pnpm', 'bun', 'npm', 'yarn'];

/** Lockfile -> package manager mapping, checked in priority order. */
export const LOCKFILE_TO_PM: ReadonlyArray<{ lockfile: string; pm: PackageManagerId }> = [
  { lockfile: 'bun.lock', pm: 'bun' },
  { lockfile: 'bun.lockb', pm: 'bun' },
  { lockfile: 'pnpm-lock.yaml', pm: 'pnpm' },
  { lockfile: 'yarn.lock', pm: 'yarn' },
  { lockfile: 'package-lock.json', pm: 'npm' },
];

export function normalizePackageManagerId(raw: string | null | undefined): PackageManagerId | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'pnpm' ||
    normalized === 'bun' ||
    normalized === 'npm' ||
    normalized === 'yarn'
  ) {
    return normalized;
  }
  return null;
}

function resolveExecutable(
  pm: PackageManagerId,
  hasCmd: boolean,
  managedBunPath?: string | null,
): string | null {
  if (hasCmd) return pm;
  if (pm === 'bun' && managedBunPath && managedBunPath.trim()) {
    return managedBunPath.trim();
  }
  return null;
}

export function resolvePackageManagerSync(
  probe: SyncPackageManagerProbe,
): ResolvedPackageManager | null {
  const override = normalizePackageManagerId(probe.envOverride);
  if (override) {
    const exe =
      resolveExecutable(override, probe.hasCommand(override), probe.managedBunPath) ?? override;
    return { pm: override, source: 'env', executable: exe };
  }

  for (const entry of LOCKFILE_TO_PM) {
    if (probe.hasLockfile(entry.lockfile)) {
      const exe = resolveExecutable(entry.pm, probe.hasCommand(entry.pm), probe.managedBunPath);
      if (exe) {
        return { pm: entry.pm, source: 'lockfile', executable: exe };
      }
    }
  }

  for (const pm of PACKAGE_MANAGERS) {
    if (probe.hasCommand(pm)) {
      return { pm, source: 'path', executable: pm };
    }
  }

  if (probe.managedBunPath && probe.managedBunPath.trim()) {
    return { pm: 'bun', source: 'managed', executable: probe.managedBunPath.trim() };
  }

  return null;
}

export async function resolvePackageManager(
  probe: AsyncPackageManagerProbe,
): Promise<ResolvedPackageManager | null> {
  const override = normalizePackageManagerId(probe.envOverride);
  if (override) {
    const hasCmd = await probe.hasCommand(override);
    const exe = resolveExecutable(override, hasCmd, probe.managedBunPath) ?? override;
    return { pm: override, source: 'env', executable: exe };
  }

  for (const entry of LOCKFILE_TO_PM) {
    if (await probe.hasLockfile(entry.lockfile)) {
      const hasCmd = await probe.hasCommand(entry.pm);
      const exe = resolveExecutable(entry.pm, hasCmd, probe.managedBunPath);
      if (exe) {
        return { pm: entry.pm, source: 'lockfile', executable: exe };
      }
    }
  }

  for (const pm of PACKAGE_MANAGERS) {
    if (await probe.hasCommand(pm)) {
      return { pm, source: 'path', executable: pm };
    }
  }

  if (probe.managedBunPath && probe.managedBunPath.trim()) {
    return { pm: 'bun', source: 'managed', executable: probe.managedBunPath.trim() };
  }

  return null;
}

export interface InstallOptions {
  ignoreScripts?: boolean;
  frozenLockfile?: boolean;
}

export function buildInstallCommand(
  resolved: Pick<ResolvedPackageManager, 'pm' | 'executable'>,
  opts: InstallOptions = {},
): CommandSpec {
  const args: string[] = [];
  if (opts.frozenLockfile && resolved.pm === 'npm') {
    args.push('ci');
  } else {
    args.push('install');
    if (opts.frozenLockfile) {
      args.push('--frozen-lockfile');
    }
  }
  if (opts.ignoreScripts) {
    args.push('--ignore-scripts');
  }
  return { program: resolved.executable, args };
}

export function buildRunScriptCommand(
  resolved: Pick<ResolvedPackageManager, 'pm' | 'executable'>,
  script: string,
): CommandSpec {
  return { program: resolved.executable, args: ['run', script] };
}

export function buildExecCommand(
  resolved: Pick<ResolvedPackageManager, 'pm' | 'executable'>,
  bin: string,
  args: string[] = [],
): CommandSpec {
  switch (resolved.pm) {
    case 'pnpm':
      return { program: resolved.executable, args: ['exec', bin, ...args] };
    case 'bun':
      return { program: resolved.executable, args: ['x', bin, ...args] };
    case 'npm':
      return { program: 'npx', args: [bin, ...args] };
    case 'yarn':
      return { program: resolved.executable, args: [bin, ...args] };
  }
}

export function buildViteCommand(
  viteEntryPath: string,
  viteArgs: string[],
  runtime: { isBun: boolean; execPath: string },
): CommandSpec {
  if (runtime.isBun) {
    return { program: runtime.execPath, args: ['--bun', viteEntryPath, ...viteArgs] };
  }
  return { program: runtime.execPath, args: [viteEntryPath, ...viteArgs] };
}

function escapeWindowsToken(token: string): string {
  let result = '';
  let backslashes = 0;

  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '\\') {
      backslashes += 1;
      continue;
    }
    if (ch === '"') {
      result += '\\'.repeat(backslashes * 2 + 1) + '"';
    } else {
      result += '\\'.repeat(backslashes) + ch;
    }
    backslashes = 0;
  }

  // Double trailing backslashes so they do not escape the closing quote.
  return result + '\\'.repeat(backslashes * 2);
}

function quoteToken(token: string, isWindows: boolean): string {
  if (/^[A-Za-z0-9_./:=+-\\]+$/.test(token) && !token.includes(' ')) {
    return token;
  }
  if (isWindows) {
    return `"${escapeWindowsToken(token)}"`;
  }
  return `'${token.replace(/'/g, `'\\''`)}'`;
}

export function formatShellCommand(spec: CommandSpec, isWindows: boolean): string {
  return [spec.program, ...spec.args].map((t) => quoteToken(t, isWindows)).join(' ');
}

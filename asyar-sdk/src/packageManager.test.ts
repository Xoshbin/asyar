import { describe, it, expect } from 'vitest';
import {
  PACKAGE_MANAGERS,
  LOCKFILE_TO_PM,
  normalizePackageManagerId,
  resolvePackageManagerSync,
  resolvePackageManager,
  buildInstallCommand,
  buildRunScriptCommand,
  buildExecCommand,
  formatShellCommand,
  type PackageManagerId,
} from './packageManager';

describe('packageManager spec', () => {
  it('supports bun, pnpm, npm, and yarn', () => {
    expect(PACKAGE_MANAGERS).toEqual(['pnpm', 'bun', 'npm', 'yarn']);
    expect(LOCKFILE_TO_PM.map((e) => e.pm)).toContain('bun');
    expect(LOCKFILE_TO_PM.map((e) => e.pm)).toContain('pnpm');
    expect(LOCKFILE_TO_PM.map((e) => e.pm)).toContain('yarn');
    expect(LOCKFILE_TO_PM.map((e) => e.pm)).toContain('npm');
  });

  it('normalizes valid package manager names and rejects invalid ones', () => {
    expect(normalizePackageManagerId('BUN')).toBe('bun');
    expect(normalizePackageManagerId(' pnpm ')).toBe('pnpm');
    expect(normalizePackageManagerId('npm')).toBe('npm');
    expect(normalizePackageManagerId('yarn')).toBe('yarn');
    expect(normalizePackageManagerId('deno')).toBeNull();
    expect(normalizePackageManagerId('')).toBeNull();
    expect(normalizePackageManagerId(undefined)).toBeNull();
  });

  describe('priority order (sync & async)', () => {
    it('1. prefers ASYAR_PM envOverride over lockfile and PATH', async () => {
      const probe = {
        envOverride: 'yarn',
        hasLockfile: (f: string) => f === 'pnpm-lock.yaml',
        hasCommand: (pm: PackageManagerId) => pm === 'pnpm' || pm === 'yarn',
      };
      expect(resolvePackageManagerSync(probe)).toEqual({
        pm: 'yarn',
        source: 'env',
        executable: 'yarn',
      });
      expect(await resolvePackageManager(probe)).toEqual({
        pm: 'yarn',
        source: 'env',
        executable: 'yarn',
      });
    });

    it('2. prefers lockfile over PATH order', async () => {
      const probe = {
        hasLockfile: (f: string) => f === 'bun.lock',
        hasCommand: (pm: PackageManagerId) => pm === 'pnpm' || pm === 'bun',
      };
      expect(resolvePackageManagerSync(probe)).toEqual({
        pm: 'bun',
        source: 'lockfile',
        executable: 'bun',
      });
      expect(await resolvePackageManager(probe)).toEqual({
        pm: 'bun',
        source: 'lockfile',
        executable: 'bun',
      });
    });

    it('3. falls back to PATH order when no override or lockfile exists', async () => {
      const probe = {
        hasLockfile: () => false,
        hasCommand: (pm: PackageManagerId) => pm === 'npm' || pm === 'yarn',
      };
      expect(resolvePackageManagerSync(probe)).toEqual({
        pm: 'npm',
        source: 'path',
        executable: 'npm',
      });
      expect(await resolvePackageManager(probe)).toEqual({
        pm: 'npm',
        source: 'path',
        executable: 'npm',
      });
    });

    it('4. falls back to managed bun path when nothing is on PATH', async () => {
      const probe = {
        hasLockfile: () => false,
        hasCommand: () => false,
        managedBunPath: '/Users/test/.local/share/asyar/runtimes/bun/1.2.0/bun',
      };
      expect(resolvePackageManagerSync(probe)).toEqual({
        pm: 'bun',
        source: 'managed',
        executable: '/Users/test/.local/share/asyar/runtimes/bun/1.2.0/bun',
      });
      expect(await resolvePackageManager(probe)).toEqual({
        pm: 'bun',
        source: 'managed',
        executable: '/Users/test/.local/share/asyar/runtimes/bun/1.2.0/bun',
      });
    });

    it('returns null when nothing is available', async () => {
      const probe = {
        hasLockfile: () => false,
        hasCommand: () => false,
      };
      expect(resolvePackageManagerSync(probe)).toBeNull();
      expect(await resolvePackageManager(probe)).toBeNull();
    });
  });

  describe('command builders', () => {
    it('builds install commands uniformly', () => {
      expect(buildInstallCommand({ pm: 'pnpm', executable: 'pnpm' })).toEqual({
        program: 'pnpm',
        args: ['install'],
      });
      expect(
        buildInstallCommand({ pm: 'bun', executable: 'bun' }, { ignoreScripts: true }),
      ).toEqual({
        program: 'bun',
        args: ['install', '--ignore-scripts'],
      });
      expect(
        buildInstallCommand({ pm: 'npm', executable: 'npm' }, { frozenLockfile: true }),
      ).toEqual({
        program: 'npm',
        args: ['ci'],
      });
      expect(
        buildInstallCommand({ pm: 'yarn', executable: 'yarn' }, { frozenLockfile: true }),
      ).toEqual({
        program: 'yarn',
        args: ['install', '--frozen-lockfile'],
      });
    });

    it('builds runScript commands', () => {
      expect(buildRunScriptCommand({ pm: 'pnpm', executable: 'pnpm' }, 'build')).toEqual({
        program: 'pnpm',
        args: ['run', 'build'],
      });
      expect(buildRunScriptCommand({ pm: 'bun', executable: 'bun' }, 'build')).toEqual({
        program: 'bun',
        args: ['run', 'build'],
      });
      expect(buildRunScriptCommand({ pm: 'yarn', executable: 'yarn' }, 'build')).toEqual({
        program: 'yarn',
        args: ['run', 'build'],
      });
    });

    it('builds exec commands for each package manager', () => {
      expect(buildExecCommand({ pm: 'pnpm', executable: 'pnpm' }, 'asyar', ['publish'])).toEqual({
        program: 'pnpm',
        args: ['exec', 'asyar', 'publish'],
      });
      expect(buildExecCommand({ pm: 'bun', executable: 'bun' }, 'asyar', ['publish'])).toEqual({
        program: 'bun',
        args: ['x', 'asyar', 'publish'],
      });
      expect(buildExecCommand({ pm: 'npm', executable: 'npm' }, 'asyar', ['publish'])).toEqual({
        program: 'npx',
        args: ['asyar', 'publish'],
      });
      expect(buildExecCommand({ pm: 'yarn', executable: 'yarn' }, 'asyar', ['publish'])).toEqual({
        program: 'yarn',
        args: ['asyar', 'publish'],
      });
    });

    it('quotes paths with spaces in formatShellCommand', () => {
      expect(
        formatShellCommand(
          { program: '/Applications/Asyar/bun', args: ['x', 'asyar', 'publish'] },
          false,
        ),
      ).toBe('/Applications/Asyar/bun x asyar publish');
      expect(
        formatShellCommand(
          { program: '/Users/my user/bun', args: ['x', 'asyar', 'publish'] },
          false,
        ),
      ).toBe("'/Users/my user/bun' x asyar publish");
      expect(
        formatShellCommand(
          { program: 'C:\\Program Files\\bun.exe', args: ['x', 'asyar', 'publish'] },
          true,
        ),
      ).toBe('"C:\\Program Files\\bun.exe" x asyar publish');
      expect(
        formatShellCommand({ program: 'C:\\Program Files\\dir\\', args: ['a\\"b'] }, true),
      ).toBe('"C:\\Program Files\\dir\\\\" "a\\\\\\"b"');
      // Guard against polynomial backtracking on long backslash runs.
      const manyBackslashes = ' ' + '\\'.repeat(32_000) + 'x';
      expect(formatShellCommand({ program: manyBackslashes, args: [] }, true)).toBe(
        `"${manyBackslashes}"`,
      );
    });
  });
});

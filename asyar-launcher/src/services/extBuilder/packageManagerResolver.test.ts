/** @vitest-environment node */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockExecute = vi.hoisted(() => vi.fn());
const mockCheckPathExists = vi.hoisted(() => vi.fn());
const mockResolveRuntime = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/plugin-shell', () => ({
  Command: {
    create: (_program: string, args: string[]) => ({
      execute: () => mockExecute(args),
    }),
  },
}));

vi.mock('../../lib/ipc/commands', () => ({
  checkPathExists: mockCheckPathExists,
}));

vi.mock('../../lib/ipc/runtimeCommands', () => ({
  resolveRuntime: mockResolveRuntime,
}));

import { resolveLauncherPackageManager } from './packageManagerResolver';

describe('resolveLauncherPackageManager', () => {
  beforeEach(() => {
    mockExecute.mockReset();
    mockCheckPathExists.mockReset().mockResolvedValue(false);
    mockResolveRuntime.mockReset().mockResolvedValue(null);
  });

  it('picks lockfile package manager when available on PATH', async () => {
    mockCheckPathExists.mockImplementation(async (p: string) => p.endsWith('/bun.lock'));
    mockExecute.mockImplementation(async (args: string[]) => ({
      code: args.join(' ').includes('bun') ? 0 : 1,
    }));

    const res = await resolveLauncherPackageManager('/ext/dir', false);
    expect(res).toEqual({ pm: 'bun', source: 'lockfile', executable: 'bun' });
  });

  it('falls back to PATH order when no lockfile exists', async () => {
    mockExecute.mockImplementation(async (args: string[]) => ({
      code: args.join(' ').endsWith(' npm') ? 0 : 1,
    }));

    const res = await resolveLauncherPackageManager('/ext/dir', false);
    expect(res).toEqual({ pm: 'npm', source: 'path', executable: 'npm' });
  });

  it('falls back to managed bun runtime when nothing is on PATH', async () => {
    mockExecute.mockResolvedValue({ code: 1 });
    mockResolveRuntime.mockResolvedValue('/Users/test/.asyar/runtimes/bun/bun');

    const res = await resolveLauncherPackageManager('/ext/dir', false);
    expect(res).toEqual({
      pm: 'bun',
      source: 'managed',
      executable: '/Users/test/.asyar/runtimes/bun/bun',
    });
  });
});

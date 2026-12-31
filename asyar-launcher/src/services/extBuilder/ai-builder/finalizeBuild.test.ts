import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('./secretGuard', () => ({ scanForSecret: vi.fn() }));
const { checkPathExists, writeTextFileAbsolute } = vi.hoisted(() => ({
  checkPathExists: vi.fn().mockResolvedValue(false),
  writeTextFileAbsolute: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../lib/ipc/commands', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/commands')>();
  return {
    ...actual,
    checkPathExists,
    writeTextFileAbsolute,
  };
});

const reloadExtensions = vi.fn();
vi.mock('asyar-sdk/contracts', () => ({
  ExtensionManagerProxy: class {
    reloadExtensions = reloadExtensions;
  },
}));

// Consent is exercised in permissionConsentService.test.ts; here it would
// only drag the real logService (and its Tauri log invoke) into a node env.
const { ensureConsent } = vi.hoisted(() => ({
  ensureConsent: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../../services/extension/permissionConsentService.svelte', () => ({
  permissionConsentService: { ensureConsent },
}));

import { finalizeBuild } from './finalizeBuild';
import { invoke } from '@tauri-apps/api/core';
import { scanForSecret } from './secretGuard';
import { buildJobStore } from './buildJobStore.svelte';

describe('finalizeBuild', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildJobStore.reset();
  });

  it('registers the extension then reloads when there is no build secret', async () => {
    buildJobStore.buildSecret = null;

    const result = await finalizeBuild('/home/me/AsyarExtensions/com.x', 'com.x');

    expect(result).toEqual({ leaked: false });
    expect(scanForSecret).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('register_dev_extension', {
      extensionId: 'com.x',
      path: '/home/me/AsyarExtensions/com.x',
    });
    expect(reloadExtensions).toHaveBeenCalledOnce();
    expect(ensureConsent).toHaveBeenCalledWith('com.x', 'com.x', 'install');
  });

  it('scans for the secret and still registers when the build is clean', async () => {
    buildJobStore.buildSecret = 'secret-ABC-123';
    vi.mocked(scanForSecret).mockResolvedValueOnce({ leaked: false });

    const result = await finalizeBuild('/ext', 'com.x');

    expect(scanForSecret).toHaveBeenCalledWith('/ext', 'secret-ABC-123');
    expect(result).toEqual({ leaked: false });
    expect(invoke).toHaveBeenCalledWith('register_dev_extension', {
      extensionId: 'com.x',
      path: '/ext',
    });
    expect(reloadExtensions).toHaveBeenCalledOnce();
  });

  it('writes AGENTS.md when absent and leaves an existing one untouched', async () => {
    buildJobStore.buildSecret = null;
    checkPathExists.mockResolvedValueOnce(false);

    await finalizeBuild('/home/me/AsyarExtensions/com.x', 'com.x');
    expect(checkPathExists).toHaveBeenCalledWith('/home/me/AsyarExtensions/com.x/AGENTS.md');
    expect(writeTextFileAbsolute).toHaveBeenCalledWith(
      '/home/me/AsyarExtensions/com.x/AGENTS.md',
      expect.stringContaining('com.x'),
    );
    const writtenContent = writeTextFileAbsolute.mock.calls[0][1] as string;
    expect(writtenContent).not.toContain('{{');

    writeTextFileAbsolute.mockClear();
    checkPathExists.mockResolvedValueOnce(true);
    await finalizeBuild('/home/me/AsyarExtensions/com.x', 'com.x');
    expect(writeTextFileAbsolute).not.toHaveBeenCalled();
  });

  it('completes reload and consent even when writing AGENTS.md fails', async () => {
    buildJobStore.buildSecret = null;
    checkPathExists.mockResolvedValueOnce(false);
    writeTextFileAbsolute.mockRejectedValueOnce(new Error('disk full'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await finalizeBuild('/home/me/AsyarExtensions/com.x', 'com.x');

    expect(result).toEqual({ leaked: false });
    expect(invoke).toHaveBeenCalledWith('register_dev_extension', {
      extensionId: 'com.x',
      path: '/home/me/AsyarExtensions/com.x',
    });
    expect(reloadExtensions).toHaveBeenCalledOnce();
    expect(ensureConsent).toHaveBeenCalledWith('com.x', 'com.x', 'install');
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });

  it('fails closed — does not register or reload when the secret leaked', async () => {
    buildJobStore.buildSecret = 'secret-ABC-123';
    vi.mocked(scanForSecret).mockResolvedValueOnce({ leaked: true, path: '/ext/src/config.ts' });

    const result = await finalizeBuild('/ext', 'com.x');

    expect(result).toEqual({ leaked: true, path: '/ext/src/config.ts' });
    expect(invoke).not.toHaveBeenCalled();
    expect(writeTextFileAbsolute).not.toHaveBeenCalled();
    expect(reloadExtensions).not.toHaveBeenCalled();
    expect(ensureConsent).not.toHaveBeenCalled();
  });
});

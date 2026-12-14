import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RaycastImportServiceProxy } from './RaycastImportServiceProxy';
import type {
  RaycastImportBundle,
  RaycastImportSelection,
  RaycastImportSummary,
  RaycastParseOutcome,
} from '../contracts/raycastImport';

describe('RaycastImportServiceProxy', () => {
  let proxy: RaycastImportServiceProxy;
  let invokeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    proxy = new RaycastImportServiceProxy();
    invokeSpy = vi.spyOn(proxy as unknown as { invoke: (...args: unknown[]) => unknown }, 'invoke');
  });

  it('pickExportFile invokes raycastImport:pickExportFile with dialog timeout', async () => {
    invokeSpy.mockResolvedValue('/tmp/export.rayconfig');

    const res = await proxy.pickExportFile();

    expect(res).toBe('/tmp/export.rayconfig');
    expect(invokeSpy).toHaveBeenCalledWith(
      'raycastImport:pickExportFile',
      undefined,
      5 * 60 * 1000,
    );
  });

  it('parse invokes raycastImport:parse with path and optional password', async () => {
    const outcome: RaycastParseOutcome = { status: 'passwordRequired' };
    invokeSpy.mockResolvedValue(outcome);

    const res = await proxy.parse('/tmp/export.rayconfig', 'secret');

    expect(res).toEqual(outcome);
    expect(invokeSpy).toHaveBeenCalledWith('raycastImport:parse', {
      path: '/tmp/export.rayconfig',
      password: 'secret',
    });
  });

  it('apply invokes raycastImport:apply with bundle and selection', async () => {
    const bundle: RaycastImportBundle = {
      source: 'rayconfigX',
      snippets: [],
      portals: [],
      shortcuts: [],
      aliases: [],
      skipped: { hotkeys: 0, aliases: 0 },
    };
    const selection: RaycastImportSelection = {
      snippets: true,
      portals: true,
      shortcuts: false,
      aliases: true,
    };
    const summary: RaycastImportSummary = {
      snippets: { added: 0, skipped: 0 },
      portals: { added: 0, skipped: 0 },
      shortcuts: { added: 0, skipped: 0 },
      aliases: { added: 0, skipped: 0 },
    };
    invokeSpy.mockResolvedValue(summary);

    const res = await proxy.apply(bundle, selection);

    expect(res).toEqual(summary);
    expect(invokeSpy).toHaveBeenCalledWith(
      'raycastImport:apply',
      { bundle, selection },
      2 * 60 * 1000,
    );
  });
});

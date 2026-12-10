import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../lib/ipc/commands', () => ({
  portalPickPath: vi.fn(),
  raycastImportParse: vi.fn(),
  setFocusLock: vi.fn(async () => {}),
}));

vi.mock('./importApplier', () => ({
  applyBundle: vi.fn(),
}));

import { raycastImportService, clearPickedRaycastExportPathsForTest } from './raycastImportService';
import { portalPickPath, raycastImportParse } from '../../lib/ipc/commands';

describe('raycastImportService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearPickedRaycastExportPathsForTest();
  });

  it('rejects parse() for paths not returned by pickExportFile()', async () => {
    await expect(raycastImportService.parse('/etc/passwd')).rejects.toThrow(
      'Raycast export file must be selected via pickExportFile()',
    );
    expect(raycastImportParse).not.toHaveBeenCalled();
  });

  it('allows parse() for a path returned by pickExportFile()', async () => {
    vi.mocked(portalPickPath).mockResolvedValue('/tmp/export.rayconfig');
    vi.mocked(raycastImportParse).mockResolvedValue({ status: 'passwordRequired' });

    const picked = await raycastImportService.pickExportFile();
    expect(picked).toBe('/tmp/export.rayconfig');

    const outcome = await raycastImportService.parse('/tmp/export.rayconfig', 'pw');
    expect(outcome).toEqual({ status: 'passwordRequired' });
    expect(raycastImportParse).toHaveBeenCalledWith('/tmp/export.rayconfig', 'pw');
  });
});

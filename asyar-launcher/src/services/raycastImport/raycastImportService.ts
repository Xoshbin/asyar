import type {
  IRaycastImportService,
  RaycastImportBundle,
  RaycastImportSelection,
  RaycastImportSummary,
  RaycastParseOutcome,
} from 'asyar-sdk/contracts';
import { portalPickPath, raycastImportParse, setFocusLock } from '../../lib/ipc/commands';
import { applyBundle } from './importApplier';

export const raycastImportService: IRaycastImportService = {
  async pickExportFile(): Promise<string | null> {
    // The native file dialog steals window focus; without a lock the
    // launcher's hide-on-blur closes it right under the dialog.
    await setFocusLock(true);
    try {
      const selected = await portalPickPath('raycast');
      return typeof selected === 'string' && selected.trim() ? selected : null;
    } finally {
      await setFocusLock(false);
    }
  },

  async parse(path: string, password?: string): Promise<RaycastParseOutcome> {
    return raycastImportParse(path, password);
  },

  async apply(
    bundle: RaycastImportBundle,
    selection: RaycastImportSelection,
  ): Promise<RaycastImportSummary> {
    return applyBundle(bundle, selection);
  },
};

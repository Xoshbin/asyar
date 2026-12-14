import { BaseServiceProxy } from './BaseServiceProxy';
import type {
  IRaycastImportService,
  RaycastImportBundle,
  RaycastImportSelection,
  RaycastImportSummary,
  RaycastParseOutcome,
} from '../contracts/raycastImport';

/** SDK-side proxy for the host Raycast import service. */
export class RaycastImportServiceProxy extends BaseServiceProxy implements IRaycastImportService {
  private static readonly DIALOG_TIMEOUT_MS = 5 * 60 * 1000;
  private static readonly IMPORT_TIMEOUT_MS = 2 * 60 * 1000;

  async pickExportFile(): Promise<string | null> {
    return this.invoke<string | null>(
      'raycastImport:pickExportFile',
      undefined,
      RaycastImportServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }

  async parse(path: string, password?: string): Promise<RaycastParseOutcome> {
    return this.invoke<RaycastParseOutcome>('raycastImport:parse', { path, password });
  }

  async apply(
    bundle: RaycastImportBundle,
    selection: RaycastImportSelection,
  ): Promise<RaycastImportSummary> {
    return this.invoke<RaycastImportSummary>(
      'raycastImport:apply',
      { bundle, selection },
      RaycastImportServiceProxy.IMPORT_TIMEOUT_MS,
    );
  }
}

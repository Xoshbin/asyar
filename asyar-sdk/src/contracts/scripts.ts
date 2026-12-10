import type { CommandArgument } from '../types/CommandType';

/**
 * Execution mode declared by `# @asyar.mode <value>` in a script header.
 */
export type ScriptMode = 'silent' | 'compact' | 'fullOutput' | 'inline';

export interface ParsedScriptHeader {
  title: string | null;
  icon: string | null;
  arguments: CommandArgument[];
  requireAnyOf?: string[];
  mode: ScriptMode;
  refreshTimeSeconds: number | null;
  refreshTimeClamped: boolean;
}

export interface ScannedScript {
  absolutePath: string;
  directoryPath: string;
  fileName: string;
  displayName: string;
  dynamicId: string;
  header: ParsedScriptHeader;
  executable: boolean;
}

export type ScriptScanIssueReason =
  | 'directoryUnreadable'
  | 'metadataUnreadable'
  | 'pathUnavailable'
  | 'notExecutable'
  | 'contentUnreadable'
  | 'invalidHeader';

export type ScriptScanIssueFix = 'makeExecutable';

export interface ScriptScanIssue {
  absolutePath: string;
  directoryPath: string;
  fileName: string;
  reason: ScriptScanIssueReason;
  message: string;
  fix: ScriptScanIssueFix | null;
}

export interface ScriptScanReport {
  scripts: ScannedScript[];
  issues: ScriptScanIssue[];
}

/**
 * Host scripts service for reading, scanning, managing directories, and running
 * watched user scripts.
 */
export interface IScriptsService {
  /** Return the current scanned scripts and scan issues. Requires `scripts:read`. */
  getAll(): Promise<ScriptScanReport>;
  /** List all watched script directories. Requires `scripts:read`. */
  listDirectories(): Promise<string[]>;
  /** Subscribe to host `scripts:changed` updates. Returns disposer. Requires `scripts:read`. */
  onChanged(callback: () => void): () => void;
  /** Open the native folder picker and return the selected path, or `null`. Requires `scripts:manage`. */
  pickDirectory(): Promise<string | null>;
  /** Add a directory to the watched script directories and rescan. Requires `scripts:manage`. */
  addDirectory(path: string): Promise<void>;
  /** Remove a directory from the watched script directories and rescan. Requires `scripts:manage`. */
  removeDirectory(path: string): Promise<void>;
  /** Rescan all watched script directories and return the updated report. Requires `scripts:manage`. */
  rescan(): Promise<ScriptScanReport>;
  /** Mark a script inside a watched directory as executable and rescan. Requires `scripts:manage`. */
  makeExecutable(path: string): Promise<void>;
  /** Run a scanned script by its `dynamicId`. Requires `scripts:manage`. */
  run(dynamicId: string, args?: Record<string, unknown>): Promise<void>;
}

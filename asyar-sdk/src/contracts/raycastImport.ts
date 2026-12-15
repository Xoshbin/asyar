export type RaycastSourceFormat =
  'rayconfigX' | 'rayconfigClassic' | 'snippetsJson' | 'quicklinksJson';

export interface RaycastImportSnippet {
  name: string;
  keyword?: string;
  expansion: string;
  pinned: boolean;
  createdAt?: number;
}

export interface RaycastImportPortal {
  raycastId?: string;
  name: string;
  url: string;
  icon: string;
  openWith?: string;
  tags?: string[];
}

export type RaycastShortcutTarget =
  | {
      kind: 'app';
      path: string;
      objectId?: string;
      itemName?: string;
      itemIcon?: string;
    }
  | { kind: 'portal'; raycastQuicklinkId: string };

export interface RaycastImportShortcut {
  target: RaycastShortcutTarget;
  shortcut: string;
}

export interface RaycastImportAlias {
  target: RaycastShortcutTarget;
  alias: string;
}

export interface RaycastSkippedCounts {
  hotkeys: number;
  aliases: number;
}

export interface RaycastImportBundle {
  source: RaycastSourceFormat;
  snippets: RaycastImportSnippet[];
  portals: RaycastImportPortal[];
  shortcuts: RaycastImportShortcut[];
  aliases: RaycastImportAlias[];
  skipped: RaycastSkippedCounts;
}

export type RaycastParseOutcome =
  | { status: 'ok'; bundle: RaycastImportBundle }
  | { status: 'passwordRequired' }
  | { status: 'wrongPassword' };

export interface RaycastImportSelection {
  snippets: boolean;
  portals: boolean;
  shortcuts: boolean;
  aliases: boolean;
}

export interface RaycastCategorySummary {
  added: number;
  skipped: number;
}

export interface RaycastImportSummary {
  snippets: RaycastCategorySummary;
  portals: RaycastCategorySummary;
  shortcuts: RaycastCategorySummary;
  aliases: RaycastCategorySummary;
}

/**
 * Host service for decrypting, parsing, and applying Raycast export files
 * (`.rayconfig`, snippets JSON, quicklinks JSON) into Asyar.
 */
export interface IRaycastImportService {
  /** Open the native file picker filtered to Raycast export files. Returns null if canceled. */
  pickExportFile(): Promise<string | null>;

  /** Parse (and optionally decrypt) a Raycast export file on disk. */
  parse(path: string, password?: string): Promise<RaycastParseOutcome>;

  /** Apply the selected categories from a parsed bundle into Asyar. */
  apply(
    bundle: RaycastImportBundle,
    selection: RaycastImportSelection,
  ): Promise<RaycastImportSummary>;
}

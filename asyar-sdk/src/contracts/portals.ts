export interface PortalRecord {
  id: string;
  name: string;
  url: string;
  icon: string;
  openWith?: string;
  tags?: string[];
  pinned?: boolean;
  hiddenInRootSearch?: boolean;
  createdAt: number;
  updatedAt?: number;
  openCount?: number;
}

export interface PortalCreateInput {
  id?: string;
  name: string;
  url: string;
  icon?: string;
  openWith?: string;
  tags?: string[];
  pinned?: boolean;
  hiddenInRootSearch?: boolean;
  createdAt?: number;
}

export type PortalUpdateChanges = Partial<Omit<PortalRecord, 'id' | 'createdAt'>>;

export interface PortalImportItem {
  name: string;
  url: string;
  icon?: string;
  openWith?: string;
  tags?: string[];
}

export interface PortalImportResult {
  added: PortalRecord[];
  skipped: number;
}

export interface PortalImportDialogResult {
  addedCount: number;
  skipped: number;
  cancelled: boolean;
}

export interface PortalOpenOptions {
  args?: Record<string, unknown>;
  openWith?: string;
}

export interface IPortalsService {
  /** Fetch all saved portals. Requires `portals:read`. */
  getAll(): Promise<PortalRecord[]>;

  /** Fetch a single portal by ID, or `null` if not found. Requires `portals:read`. */
  getById(id: string): Promise<PortalRecord | null>;

  /** Subscribe to host portal store changes. Returns disposer. Requires `portals:read`. */
  onChanged(callback: () => void): () => void;

  /** Create a new portal and sync to the search index. Requires `portals:manage`. */
  create(input: PortalCreateInput): Promise<PortalRecord>;

  /** Update an existing portal and sync to the search index. Requires `portals:manage`. */
  update(id: string, changes: PortalUpdateChanges): Promise<PortalRecord | null>;

  /** Delete a portal, its shortcuts, and its search index entry. Requires `portals:manage`. */
  remove(id: string): Promise<void>;

  /** Toggle pinned state on a portal. Requires `portals:manage`. */
  togglePin(id: string): Promise<void>;

  /** Toggle whether a portal is hidden in root search and sync the index. Requires `portals:manage`. */
  toggleHiddenInRootSearch(id: string): Promise<void>;

  /** Import portals from structured items (deduplicates by name+url). Requires `portals:manage`. */
  importPortals(items: PortalImportItem[]): Promise<PortalImportResult>;

  /** Open the native JSON file picker and import Quicklinks/Portals. Requires `portals:manage`. */
  importFromJsonDialog(): Promise<PortalImportDialogResult>;

  /** Open a portal by ID with optional placeholder args and openWith override. Requires `portals:manage`. */
  open(id: string, opts?: PortalOpenOptions): Promise<void>;

  /** Execute a dynamic portal command by ID with optional placeholder args. Requires `portals:manage`. */
  execute(id: string, args?: Record<string, unknown>): Promise<void>;

  /** Fetch a favicon URL/data URI for an HTTP(S) portal URL. Requires `portals:manage`. */
  fetchFavicon(url: string): Promise<string | null>;

  /** Open the native file/JSON picker for portal creation or import. Requires `portals:manage`. */
  pickPath(kind: 'file' | 'json'): Promise<string | null>;
}

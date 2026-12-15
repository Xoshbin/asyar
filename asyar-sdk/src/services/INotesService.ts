/**
 * Read/write/manage access to the user's Notes.
 * - `notes:read`: search, list, get, getAll, searchFull, backlinks, onChanged
 * - `notes:write`: create, append (additive only)
 * - `notes:manage`: upsert, update, remove, togglePin, exportMarkdown, sticky*
 */

export interface NoteSearchHit {
  id: string;
  title: string;
  /** A short excerpt of the note body, not the full content — call `get(id)` for that. */
  snippet: string;
}

export interface NoteDetail {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  updatedAt: number;
}

export interface StoredNoteRecord {
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
}

export interface NoteSearchResult {
  items: StoredNoteRecord[];
  indexState: 'ready' | 'indexing';
}

export interface NoteUpdateChanges {
  title?: string;
  body?: string;
  pinned?: boolean;
}

export interface INotesService {
  /** Full-text search over note titles and bodies. */
  search(query: string, limit?: number): Promise<NoteSearchHit[]>;

  /** The user's most recent notes (pinned first, then newest-edited first), no query. */
  list(limit?: number): Promise<NoteSearchHit[]>;

  /** Fetch one note's full content by id or exact (case-insensitive) title. Null if not found. */
  get(idOrTitle: string): Promise<NoteDetail | null>;

  /** Create a new note. `body` defaults to empty. */
  create(title: string, body?: string): Promise<{ id: string; title: string }>;

  /** Append a line of text to an existing note, found by id or exact (case-insensitive) title. */
  append(idOrTitle: string, text: string): Promise<{ id: string; title: string }>;

  /** Fetch all notes (pinned first, newest-edited first). Requires `notes:read`. */
  getAll(): Promise<StoredNoteRecord[]>;

  /** Full-text search returning full note records and FTS index readiness. Requires `notes:read`. */
  searchFull(query: string, limit?: number): Promise<NoteSearchResult>;

  /** Find notes that contain a `[[wikilink]]` to the given note id or title. Requires `notes:read`. */
  backlinks(idOrTitle: string): Promise<StoredNoteRecord[]>;

  /** Subscribe to host `notes:changed` events (e.g. edits from sticky windows). Returns disposer. Requires `notes:read`. */
  onChanged(callback: () => void): () => void;

  /** Insert or replace a note record. Requires `notes:manage`. */
  upsert(note: StoredNoteRecord): Promise<void>;

  /** Update a note's title, body, and/or pinned flag. Requires `notes:manage`. */
  update(id: string, changes: NoteUpdateChanges, updatedAt?: number): Promise<void>;

  /** Delete a note by id. Requires `notes:manage`. */
  remove(id: string): Promise<void>;

  /** Toggle a note's pinned state and return the new pinned boolean. Requires `notes:manage`. */
  togglePin(id: string): Promise<boolean>;

  /** Export a note as a `.md` file (prompts for location) and return the saved path or null. Requires `notes:manage`. */
  exportMarkdown(id: string): Promise<string | null>;

  /** Pin a note to the desktop — opens or focuses its sticky window. Requires `notes:manage`. */
  stickyOpen(noteId: string): Promise<void>;

  /** Unpin a note from the desktop — closes its sticky window. Requires `notes:manage`. */
  stickyClose(noteId: string): Promise<void>;

  /** Create a new empty note and stick it to the desktop. Returns its id. Requires `notes:manage`. */
  stickyNew(): Promise<string>;

  /** Check whether a note currently has an open sticky window. Requires `notes:manage`. */
  stickyIsStuck(noteId: string): Promise<boolean>;
}

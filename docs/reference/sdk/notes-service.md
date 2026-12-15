### 8.37 `NotesService` — Search, read, create, append, and manage the user's Notes

**Runs in:** both worker and view.

**Permission required:** `notes:read` for `search()`/`list()`/`get()`/`getAll()`/`searchFull()`/`backlinks()`/`onChanged()`, `notes:write` for `create()`/`append()`, and `notes:manage` for `upsert()`/`update()`/`remove()`/`togglePin()`/`exportMarkdown()`/`sticky*()`.

Lets an extension plug into Asyar's shared Notes SQLite store instead of building its own storage — a web-clipper extension can save an article as a real note the user sees and edits in their own Notes view, not a hidden extension-private copy.

Most extensions should only request `notes:read` and `notes:write` (additive-only `create`/`append`, so an extension cannot overwrite or delete notes it doesn't own). `notes:manage` is reserved for full Notes manager extensions (such as `org.asyar.notes`).

```typescript
interface NoteSearchHit {
  id: string;
  title: string;
  snippet: string; // short excerpt, not the full body
}

interface NoteDetail {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  updatedAt: number;
}

interface StoredNoteRecord {
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
}

interface NoteSearchResult {
  items: StoredNoteRecord[];
  indexState: 'ready' | 'indexing';
}

interface NoteUpdateChanges {
  title?: string;
  body?: string;
  pinned?: boolean;
}

interface INotesService {
  search(query: string, limit?: number): Promise<NoteSearchHit[]>;
  list(limit?: number): Promise<NoteSearchHit[]>;
  get(idOrTitle: string): Promise<NoteDetail | null>;
  create(title: string, body?: string): Promise<{ id: string; title: string }>;
  append(idOrTitle: string, text: string): Promise<{ id: string; title: string }>;
  getAll(): Promise<StoredNoteRecord[]>;
  searchFull(query: string, limit?: number): Promise<NoteSearchResult>;
  backlinks(idOrTitle: string): Promise<StoredNoteRecord[]>;
  onChanged(callback: () => void): () => void;
  upsert(note: StoredNoteRecord): Promise<void>;
  update(id: string, changes: NoteUpdateChanges, updatedAt?: number): Promise<void>;
  remove(id: string): Promise<void>;
  togglePin(id: string): Promise<boolean>;
  exportMarkdown(id: string): Promise<string | null>;
  stickyOpen(noteId: string): Promise<void>;
  stickyClose(noteId: string): Promise<void>;
  stickyNew(): Promise<string>;
  stickyIsStuck(noteId: string): Promise<boolean>;
}
```

**Usage:**

```typescript
const notes = context.getService<INotesService>('notes');

// Full-text search over title + body
const hits = await notes.search('roadmap', 5);

// Browse recent notes (pinned first, then newest-edited) with no query
const recent = await notes.list(10);

// Fetch full content — by id (from search/list) or by exact title
const note = await notes.get(hits[0]?.id ?? 'Daily Log');

// Create a new note
const created = await notes.create('Article: Example', 'Clipped from example.com...');

// Append to an existing note, found by id or title
await notes.append('Daily Log', `${new Date().toLocaleTimeString()}: did a thing`);
```

**`get`/`append` accept an id or a title:** both look up by exact id first, then fall back to a case-insensitive exact title match. This matters because the user's own chat messages and your own extension's context usually name a note by title, not id — you don't need to `search`/`list` first just to resolve an id you already effectively know.

**How it works under the hood:** notes are stored encrypted at rest and full-text indexed the same way as every other note, regardless of whether they were created by the user or by an extension — there is no separate "extension notes" storage. `search()` is backed by the same Rust FTS5 index the built-in Notes UI uses.

---

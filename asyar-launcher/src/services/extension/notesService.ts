import {
  noteSearchForService,
  noteGetAllForService,
  noteFindForService,
  noteUpsert,
  noteUpdate,
  noteRemove,
  noteTogglePin,
  noteBacklinks,
  noteExportMarkdown,
  stickyOpen,
  stickyClose,
  stickyNew,
  stickyIsStuck,
  type StoredNote,
} from '../../lib/ipc/commands';
import { appListen } from '../../lib/ipc/bridgeEvents';
import { postToExtension } from './extensionDelivery';
import type {
  NoteSearchHit,
  NoteDetail,
  StoredNoteRecord,
  NoteSearchResult,
  NoteUpdateChanges,
} from 'asyar-sdk/contracts';
import type { UnlistenFn } from '@tauri-apps/api/event';

/** Display-only preview truncation (same category as formatting a date). */
function snippetOf(body: string, maxChars = 160): string {
  const trimmed = body.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars)}…`;
}

function toHit(note: StoredNote): NoteSearchHit {
  return { id: note.id, title: note.title, snippet: snippetOf(note.body) };
}

type NotesListenerRole = 'worker' | 'view';

interface NotesChangedSub {
  extensionId: string;
  role: NotesListenerRole;
}

const changedSubscribers = new Map<string, NotesChangedSub>();
let unlistenNotesChanged: UnlistenFn | null = null;
let listenPromise: Promise<void> | null = null;

async function ensureNotesChangedListener(): Promise<void> {
  if (unlistenNotesChanged || listenPromise) {
    await listenPromise;
    return;
  }
  listenPromise = appListen('notes:changed', () => {
    for (const sub of changedSubscribers.values()) {
      postToExtension(sub.extensionId, sub.role, {
        type: 'asyar:event:notes:changed',
        payload: {},
      });
    }
  }).then((unlisten) => {
    if (changedSubscribers.size === 0) {
      unlisten();
    } else {
      unlistenNotesChanged = unlisten;
    }
    listenPromise = null;
  });
  await listenPromise;
}

// Host dispatch for extension `context.notes.*` (gated in Rust). Reads and writes
// go directly to the platform storage/Rust commands (ordering, lookup, SQLite
// persistence, encryption, and FTS indexing are Rust's job). Rust automatically
// emits `notes:changed` to synchronize any active Notes or sticky-note views.
// No extensionId param on standard methods → `notes` is NOT in INJECTS_EXTENSION_ID;
// `subscribeChanged` receives `(extensionId, role)` from ExtensionIpcRouter.
export const notesService = {
  async search(query: string, limit?: number): Promise<NoteSearchHit[]> {
    const result = await noteSearchForService(query, limit ?? 10);
    return result.items.map(toHit);
  },

  async list(limit?: number): Promise<NoteSearchHit[]> {
    const all = await noteGetAllForService();
    return all.slice(0, limit ?? 20).map(toHit);
  },

  async get(idOrTitle: string): Promise<NoteDetail | null> {
    const note = await noteFindForService(idOrTitle);
    if (!note) return null;
    return {
      id: note.id,
      title: note.title,
      body: note.body,
      pinned: note.pinned,
      updatedAt: note.updatedAt,
    };
  },

  async create(title: string, body?: string): Promise<{ id: string; title: string }> {
    const now = Date.now();
    const note: StoredNote = {
      id: crypto.randomUUID(),
      title,
      body: body ?? '',
      createdAt: now,
      updatedAt: now,
      pinned: false,
    };
    await noteUpsert(note);
    return { id: note.id, title: note.title };
  },

  async append(idOrTitle: string, text: string): Promise<{ id: string; title: string }> {
    const note = await noteFindForService(idOrTitle);
    if (!note) throw new Error(`No note matching "${idOrTitle}"`);
    const newBody = note.body.trim() ? `${note.body}\n${text}` : text;
    await noteUpdate(note.id, { body: newBody }, Date.now());
    return { id: note.id, title: note.title };
  },

  async getAll(): Promise<StoredNoteRecord[]> {
    return noteGetAllForService();
  },

  async searchFull(query: string, limit?: number): Promise<NoteSearchResult> {
    return noteSearchForService(query, limit ?? 100);
  },

  async backlinks(idOrTitle: string): Promise<StoredNoteRecord[]> {
    return noteBacklinks(idOrTitle);
  },

  async subscribeChanged(subscriberId: string, role: NotesListenerRole = 'view'): Promise<string> {
    // Deduplicate by (extensionId, role) so a torn-down/reloaded context
    // cannot accumulate duplicate delivery targets.
    for (const [id, existing] of changedSubscribers) {
      if (existing.extensionId === subscriberId && existing.role === role) {
        changedSubscribers.delete(id);
      }
    }
    const subscriptionId = crypto.randomUUID();
    changedSubscribers.set(subscriptionId, { extensionId: subscriberId, role });
    await ensureNotesChangedListener();
    return subscriptionId;
  },

  async unsubscribeChanged(subscriptionId: string): Promise<void> {
    changedSubscribers.delete(subscriptionId);
    if (changedSubscribers.size === 0 && unlistenNotesChanged) {
      unlistenNotesChanged();
      unlistenNotesChanged = null;
    }
  },

  async upsert(note: StoredNoteRecord): Promise<void> {
    await noteUpsert(note);
  },

  async update(id: string, changes: NoteUpdateChanges, updatedAt?: number): Promise<void> {
    await noteUpdate(id, changes, updatedAt ?? Date.now());
  },

  async remove(id: string): Promise<void> {
    await noteRemove(id);
  },

  async togglePin(id: string): Promise<boolean> {
    return noteTogglePin(id);
  },

  async exportMarkdown(id: string): Promise<string | null> {
    return noteExportMarkdown(id);
  },

  async stickyOpen(noteId: string): Promise<void> {
    await stickyOpen(noteId);
  },

  async stickyClose(noteId: string): Promise<void> {
    await stickyClose(noteId);
  },

  async stickyNew(): Promise<string> {
    return stickyNew();
  },

  async stickyIsStuck(noteId: string): Promise<boolean> {
    return stickyIsStuck(noteId);
  },
};

import type {
  INotesService,
  NoteSearchHit,
  NoteDetail,
  StoredNoteRecord,
  NoteSearchResult,
  NoteUpdateChanges,
} from './INotesService';
import { BaseServiceProxy } from './BaseServiceProxy';

/**
 * SDK proxy for the Notes service. See `INotesService` for the permission
 * model (`notes:read`, `notes:write`, `notes:manage`).
 */
export class NotesServiceProxy extends BaseServiceProxy implements INotesService {
  private static readonly EXPORT_DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

  private changedCallbacks = new Set<() => void>();
  private changedSubPromise: Promise<string> | null = null;
  private changedListenerInstalled = false;

  private ensureChangedListener(): void {
    if (this.changedListenerInstalled) return;
    this.changedListenerInstalled = true;
    this.broker.on('asyar:event:notes:changed', () => {
      for (const cb of this.changedCallbacks) {
        try {
          cb();
        } catch {
          // One bad callback must not prevent the rest from firing.
        }
      }
    });
  }

  async search(query: string, limit?: number): Promise<NoteSearchHit[]> {
    return this.broker.invoke<NoteSearchHit[]>('notes:search', { query, limit });
  }

  async list(limit?: number): Promise<NoteSearchHit[]> {
    return this.broker.invoke<NoteSearchHit[]>('notes:list', { limit });
  }

  async get(idOrTitle: string): Promise<NoteDetail | null> {
    return this.broker.invoke<NoteDetail | null>('notes:get', { idOrTitle });
  }

  async create(title: string, body?: string): Promise<{ id: string; title: string }> {
    return this.broker.invoke<{ id: string; title: string }>('notes:create', { title, body });
  }

  async append(idOrTitle: string, text: string): Promise<{ id: string; title: string }> {
    return this.broker.invoke<{ id: string; title: string }>('notes:append', { idOrTitle, text });
  }

  async getAll(): Promise<StoredNoteRecord[]> {
    return this.broker.invoke<StoredNoteRecord[]>('notes:getAll');
  }

  async searchFull(query: string, limit?: number): Promise<NoteSearchResult> {
    return this.broker.invoke<NoteSearchResult>('notes:searchFull', { query, limit });
  }

  async backlinks(idOrTitle: string): Promise<StoredNoteRecord[]> {
    return this.broker.invoke<StoredNoteRecord[]>('notes:backlinks', { idOrTitle });
  }

  onChanged(callback: () => void): () => void {
    this.ensureChangedListener();
    if (this.changedCallbacks.size === 0 && !this.changedSubPromise) {
      const subPromise = this.broker.invoke<string>('notes:subscribeChanged').catch(() => {
        if (this.changedSubPromise === subPromise) {
          this.changedSubPromise = null;
        }
        return '';
      });
      this.changedSubPromise = subPromise;
    }
    const wrapped = () => callback();
    this.changedCallbacks.add(wrapped);

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      this.changedCallbacks.delete(wrapped);
      if (this.changedCallbacks.size === 0) {
        const p = this.changedSubPromise;
        this.changedSubPromise = null;
        p?.then((subscriptionId) => {
          if (!subscriptionId) return;
          return this.broker.invoke<void>('notes:unsubscribeChanged', { subscriptionId });
        }).catch(() => {
          // Subscribe failed; nothing to unsubscribe.
        });
      }
    };
  }

  async upsert(note: StoredNoteRecord): Promise<void> {
    // Unwrap reactive proxies (e.g. Svelte 5 $state) before postMessage structuredClone.
    const plain: StoredNoteRecord = {
      id: note.id,
      title: note.title,
      body: note.body,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      pinned: Boolean(note.pinned),
    };
    return this.broker.invoke<void>('notes:upsert', { note: plain });
  }

  async update(id: string, changes: NoteUpdateChanges, updatedAt?: number): Promise<void> {
    const plain: NoteUpdateChanges = {};
    if (changes.title !== undefined) plain.title = changes.title;
    if (changes.body !== undefined) plain.body = changes.body;
    if (changes.pinned !== undefined) plain.pinned = Boolean(changes.pinned);
    return this.broker.invoke<void>('notes:update', { id, changes: plain, updatedAt });
  }

  async remove(id: string): Promise<void> {
    return this.broker.invoke<void>('notes:remove', { id });
  }

  async togglePin(id: string): Promise<boolean> {
    return this.broker.invoke<boolean>('notes:togglePin', { id });
  }

  async exportMarkdown(id: string): Promise<string | null> {
    return this.broker.invoke<string | null>(
      'notes:exportMarkdown',
      { id },
      undefined,
      NotesServiceProxy.EXPORT_DIALOG_TIMEOUT_MS,
    );
  }

  async stickyOpen(noteId: string): Promise<void> {
    return this.broker.invoke<void>('notes:stickyOpen', { noteId });
  }

  async stickyClose(noteId: string): Promise<void> {
    return this.broker.invoke<void>('notes:stickyClose', { noteId });
  }

  async stickyNew(): Promise<string> {
    return this.broker.invoke<string>('notes:stickyNew');
  }

  async stickyIsStuck(noteId: string): Promise<boolean> {
    return this.broker.invoke<boolean>('notes:stickyIsStuck', { noteId });
  }
}

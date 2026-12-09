import { BaseServiceProxy } from './BaseServiceProxy';
import type {
  IPortalsService,
  PortalCreateInput,
  PortalImportDialogResult,
  PortalImportItem,
  PortalImportResult,
  PortalOpenOptions,
  PortalRecord,
  PortalUpdateChanges,
} from '../contracts/portals';

/** SDK-side proxy for the host portals service. */
export class PortalsServiceProxy extends BaseServiceProxy implements IPortalsService {
  private static readonly DIALOG_TIMEOUT_MS = 5 * 60 * 1000;
  private changedCallbacks = new Set<() => void>();
  private changedListenerAttached = false;
  private changedSubPromise: Promise<string> | null = null;

  private ensureChangedListener(): void {
    if (this.changedListenerAttached) return;
    this.changedListenerAttached = true;
    this.broker.on('asyar:event:portals:changed', () => {
      for (const cb of [...this.changedCallbacks]) {
        try {
          cb();
        } catch (err) {
          console.error('[PortalsServiceProxy] onChanged callback error:', err);
        }
      }
    });
  }

  async getAll(): Promise<PortalRecord[]> {
    return this.invoke<PortalRecord[]>('portals:getAll');
  }

  async getById(id: string): Promise<PortalRecord | null> {
    return this.invoke<PortalRecord | null>('portals:getById', { id });
  }

  onChanged(callback: () => void): () => void {
    this.ensureChangedListener();
    if (!this.changedSubPromise) {
      const subPromise = this.invoke<string>('portals:subscribeChanged').catch(() => {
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
          return this.invoke<void>('portals:unsubscribeChanged', { subscriptionId });
        }).catch(() => {});
      }
    };
  }

  async create(input: PortalCreateInput): Promise<PortalRecord> {
    return this.invoke<PortalRecord>('portals:create', { input });
  }

  async update(id: string, changes: PortalUpdateChanges): Promise<PortalRecord | null> {
    return this.invoke<PortalRecord | null>('portals:update', { id, changes });
  }

  async remove(id: string): Promise<void> {
    await this.invoke('portals:remove', { id });
  }

  async togglePin(id: string): Promise<void> {
    await this.invoke('portals:togglePin', { id });
  }

  async toggleHiddenInRootSearch(id: string): Promise<void> {
    await this.invoke('portals:toggleHiddenInRootSearch', { id });
  }

  async importPortals(items: PortalImportItem[]): Promise<PortalImportResult> {
    return this.invoke<PortalImportResult>('portals:importPortals', { items });
  }

  async importFromJsonDialog(): Promise<PortalImportDialogResult> {
    return this.invoke<PortalImportDialogResult>(
      'portals:importFromJsonDialog',
      undefined,
      PortalsServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }

  async open(id: string, opts?: PortalOpenOptions): Promise<void> {
    await this.invoke('portals:open', { id, opts: opts ?? {} });
  }

  async execute(id: string, args?: Record<string, unknown>): Promise<void> {
    await this.invoke('portals:execute', { id, args: args ?? {} });
  }

  async fetchFavicon(url: string): Promise<string | null> {
    return this.invoke<string | null>('portals:fetchFavicon', { url });
  }

  async pickPath(kind: 'file' | 'json'): Promise<string | null> {
    return this.invoke<string | null>(
      'portals:pickPath',
      { kind },
      PortalsServiceProxy.DIALOG_TIMEOUT_MS,
    );
  }
}

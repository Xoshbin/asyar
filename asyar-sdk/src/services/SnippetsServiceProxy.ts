import { BaseServiceProxy } from './BaseServiceProxy';
import {
  isValidShortcode,
  type ISnippetsService,
  type ShortcodeMap,
  type SnippetChanges,
  type SnippetCreateInput,
  type SnippetExpansionStatus,
  type SnippetRecord,
} from '../contracts/snippets';

/** SDK-side proxy for the host snippets service. */
export class SnippetsServiceProxy extends BaseServiceProxy implements ISnippetsService {
  private changedCallbacks = new Set<() => void>();
  private changedListenerAttached = false;
  private changedSubPromise: Promise<string> | null = null;

  private ensureChangedListener(): void {
    if (this.changedListenerAttached) return;
    this.changedListenerAttached = true;
    this.broker.on('asyar:event:snippets:changed', () => {
      for (const cb of [...this.changedCallbacks]) {
        try {
          cb();
        } catch (err) {
          console.error('[SnippetsServiceProxy] onChanged callback error:', err);
        }
      }
    });
  }

  async registerShortcodes(map: ShortcodeMap): Promise<void> {
    for (const [key, value] of Object.entries(map)) {
      if (!isValidShortcode(key)) {
        throw new Error(
          `[asyar-sdk/snippets:contract] invalid shortcode key "${key}" — ` +
            `must match /^:[a-z0-9_+-]{1,32}:$/`,
        );
      }
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(
          `[asyar-sdk/snippets:contract] expansion for "${key}" must be a non-empty string`,
        );
      }
    }
    await this.invoke('snippets:registerShortcodes', { map });
  }

  async unregisterShortcodes(): Promise<void> {
    await this.invoke('snippets:unregisterShortcodes', {});
  }

  async openCreateForm(opts?: { expansion?: string }): Promise<void> {
    await this.invoke('snippets:openCreateForm', { opts: opts ?? {} });
  }

  async getAll(): Promise<SnippetRecord[]> {
    return this.invoke<SnippetRecord[]>('snippets:getAll');
  }

  async getStatus(): Promise<SnippetExpansionStatus> {
    return this.invoke<SnippetExpansionStatus>('snippets:getStatus');
  }

  async consumeCreatePrefill(): Promise<string | null> {
    return this.invoke<string | null>('snippets:consumeCreatePrefill');
  }

  onChanged(callback: () => void): () => void {
    this.ensureChangedListener();
    if (this.changedCallbacks.size === 0 && !this.changedSubPromise) {
      const subPromise = this.invoke<string>('snippets:subscribeChanged').catch(() => {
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
          return this.invoke<void>('snippets:unsubscribeChanged', { subscriptionId });
        }).catch(() => {});
      }
    };
  }

  async create(input: SnippetCreateInput): Promise<SnippetRecord> {
    return this.invoke<SnippetRecord>('snippets:create', { input });
  }

  async update(id: string, changes: SnippetChanges): Promise<SnippetRecord | null> {
    return this.invoke<SnippetRecord | null>('snippets:update', { id, changes });
  }

  async remove(id: string): Promise<void> {
    await this.invoke('snippets:remove', { id });
  }

  async togglePin(id: string): Promise<void> {
    await this.invoke('snippets:togglePin', { id });
  }

  async togglePrivate(id: string): Promise<void> {
    await this.invoke('snippets:togglePrivate', { id });
  }

  async clearAll(): Promise<void> {
    await this.invoke('snippets:clearAll');
  }

  async paste(expansion: string): Promise<void> {
    await this.invoke('snippets:paste', { expansion });
  }

  async setExpansionEnabled(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    return this.invoke<{ ok: boolean; error?: string }>('snippets:setExpansionEnabled', {
      enabled,
    });
  }

  async openAccessibilityPreferences(): Promise<void> {
    await this.invoke('snippets:openAccessibilityPreferences');
  }
}

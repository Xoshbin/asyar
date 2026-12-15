import * as commands from '../../lib/ipc/commands';
import { logService } from '../log/logService';
import { postToExtension } from './extensionDelivery';
import { snippetStore, type Snippet } from '../snippets/snippetStore.svelte';
import {
  enabledPersistence,
  processSnippetExpansion,
  snippetService,
} from '../snippets/snippetService';
import type {
  SnippetChanges,
  SnippetCreateInput,
  SnippetExpansionStatus,
  SnippetRecord,
} from 'asyar-sdk/contracts';

type SnippetsListenerRole = 'worker' | 'view';

interface SnippetsChangedSub {
  extensionId: string;
  role: SnippetsListenerRole;
}

const changedSubscribers = new Map<string, SnippetsChangedSub>();
let unlistenStoreChanged: (() => void) | null = null;
let pendingCreatePrefill: string | null = null;

function ensureStoreChangedListener(): void {
  if (unlistenStoreChanged) return;
  unlistenStoreChanged = snippetStore.subscribe(() => {
    const delivered = new Set<string>();
    for (const sub of changedSubscribers.values()) {
      const targetKey = `${sub.extensionId}\0${sub.role}`;
      if (delivered.has(targetKey)) continue;
      delivered.add(targetKey);
      postToExtension(sub.extensionId, sub.role, {
        type: 'asyar:event:snippets:changed',
        payload: {},
      });
    }
  });
}

function toRecord(snippet: Snippet): SnippetRecord {
  return {
    id: snippet.id,
    keyword: snippet.keyword,
    expansion: snippet.expansion,
    name: snippet.name,
    createdAt: snippet.createdAt,
    pinned: snippet.pinned,
    isPrivate: snippet.isPrivate,
    redactedKinds: snippet.redactedKinds ? [...snippet.redactedKinds] : undefined,
  };
}

async function syncKeywordsBestEffort(): Promise<void> {
  try {
    await snippetService.syncToRust();
  } catch (err) {
    logService.warn(`[snippetsService] syncToRust failed: ${err}`);
  }
}

export const snippetsService = {
  setCreatePrefill(expansion: string | null): void {
    pendingCreatePrefill = expansion;
  },

  async consumeCreatePrefill(): Promise<string | null> {
    const value = pendingCreatePrefill;
    pendingCreatePrefill = null;
    return value;
  },

  async getAll(): Promise<SnippetRecord[]> {
    return snippetStore.getAll().map(toRecord);
  },

  async getStatus(): Promise<SnippetExpansionStatus> {
    const [permissionGranted, expansionEnabled] = await Promise.all([
      commands.checkSnippetPermission().catch(() => false),
      enabledPersistence.load(true).catch(() => true),
    ]);
    return { permissionGranted, expansionEnabled };
  },

  async subscribeChanged(
    subscriberId: string,
    role: SnippetsListenerRole = 'view',
  ): Promise<string> {
    const subscriptionId = crypto.randomUUID();
    changedSubscribers.set(subscriptionId, { extensionId: subscriberId, role });
    ensureStoreChangedListener();
    return subscriptionId;
  },

  async unsubscribeChanged(subscriptionId: string): Promise<void> {
    changedSubscribers.delete(subscriptionId);
    if (changedSubscribers.size === 0 && unlistenStoreChanged) {
      unlistenStoreChanged();
      unlistenStoreChanged = null;
    }
  },

  async create(input: SnippetCreateInput): Promise<SnippetRecord> {
    if (input.id && snippetStore.getAll().some((s) => s.id === input.id)) {
      throw new Error(`Snippet with id "${input.id}" already exists`);
    }
    const { expansion, redactedKinds } = await processSnippetExpansion(input.expansion);
    const snippet: Snippet = {
      id: input.id || crypto.randomUUID(),
      name: input.name,
      keyword: input.keyword,
      expansion,
      createdAt: input.createdAt ?? Date.now(),
      pinned: input.pinned ?? false,
      isPrivate: input.isPrivate ?? false,
      redactedKinds,
    };
    snippetStore.add(snippet);
    await syncKeywordsBestEffort();
    return toRecord(snippet);
  },

  async update(id: string, changes: SnippetChanges): Promise<SnippetRecord | null> {
    const existing = snippetStore.getAll().find((s) => s.id === id);
    if (!existing) return null;

    const nextChanges: Partial<Snippet> = {};
    if (changes.name !== undefined) nextChanges.name = changes.name;
    if (changes.keyword !== undefined) nextChanges.keyword = changes.keyword;
    if (changes.pinned !== undefined) nextChanges.pinned = changes.pinned;
    if (changes.isPrivate !== undefined) nextChanges.isPrivate = changes.isPrivate;
    if (changes.redactedKinds !== undefined) nextChanges.redactedKinds = changes.redactedKinds;
    if (changes.expansion !== undefined) {
      const { expansion, redactedKinds } = await processSnippetExpansion(changes.expansion);
      nextChanges.expansion = expansion;
      nextChanges.redactedKinds = redactedKinds;
    }

    snippetStore.update(id, nextChanges);
    await syncKeywordsBestEffort();
    const updated = snippetStore.getAll().find((s) => s.id === id);
    return updated ? toRecord(updated) : null;
  },

  async remove(id: string): Promise<void> {
    snippetStore.remove(id);
    await syncKeywordsBestEffort();
  },

  async togglePin(id: string): Promise<void> {
    snippetStore.togglePin(id);
    await syncKeywordsBestEffort();
  },

  async togglePrivate(id: string): Promise<void> {
    snippetStore.togglePrivate(id);
    await syncKeywordsBestEffort();
  },

  async clearAll(): Promise<void> {
    snippetStore.clearAll();
    await syncKeywordsBestEffort();
  },

  async paste(expansion: string): Promise<void> {
    await snippetService.pasteSnippet(expansion);
  },

  async setExpansionEnabled(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    await enabledPersistence.save(enabled);
    return snippetService.setEnabled(enabled);
  },

  async openAccessibilityPreferences(): Promise<void> {
    await snippetService.openAccessibilityPreferences();
  },
};

import * as commands from '../../lib/ipc/commands';
import { postToExtension } from './extensionDelivery';
import { portalStore, type Portal } from '../portals/portalStore.svelte';
import {
  deletePortal,
  dispatchPortalCommand,
  openPortal,
  syncAllPortalsToIndex,
} from '../portals/portalLifecycle';
import { importPortalsFromJsonDialog } from '../portals/importPortalsJson';
import type {
  PortalCreateInput,
  PortalImportDialogResult,
  PortalImportItem,
  PortalImportResult,
  PortalOpenOptions,
  PortalRecord,
  PortalUpdateChanges,
} from 'asyar-sdk/contracts';

type PortalsListenerRole = 'worker' | 'view';

interface PortalsChangedSub {
  extensionId: string;
  role: PortalsListenerRole;
}

const changedSubscribers = new Map<string, PortalsChangedSub>();
let unlistenStoreChanged: (() => void) | null = null;

function ensureStoreChangedListener(): void {
  if (unlistenStoreChanged) return;
  unlistenStoreChanged = portalStore.subscribe(() => {
    const delivered = new Set<string>();
    for (const sub of changedSubscribers.values()) {
      const targetKey = `${sub.extensionId}\0${sub.role}`;
      if (delivered.has(targetKey)) continue;
      delivered.add(targetKey);
      postToExtension(sub.extensionId, sub.role, {
        type: 'asyar:event:portals:changed',
        payload: {},
      });
    }
  });
}

function toRecord(portal: Portal): PortalRecord {
  return {
    id: portal.id,
    name: portal.name,
    url: portal.url,
    icon: portal.icon,
    openWith: portal.openWith,
    tags: portal.tags ? [...portal.tags] : undefined,
    pinned: portal.pinned,
    hiddenInRootSearch: portal.hiddenInRootSearch,
    createdAt: portal.createdAt,
    updatedAt: portal.updatedAt,
    openCount: portal.openCount,
  };
}

export const portalsService = {
  async getAll(): Promise<PortalRecord[]> {
    return portalStore.getAll().map(toRecord);
  },

  async getById(id: string): Promise<PortalRecord | null> {
    const found = portalStore.getById(id);
    return found ? toRecord(found) : null;
  },

  async subscribeChanged(
    subscriberId: string,
    role: PortalsListenerRole = 'view',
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

  async create(input: PortalCreateInput): Promise<PortalRecord> {
    const id = input.id !== undefined ? input.id : crypto.randomUUID();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error(`Invalid portal id "${id}"`);
    }
    if (portalStore.getById(id)) {
      throw new Error(`Portal with id "${id}" already exists`);
    }
    const name = input.name?.trim();
    const url = input.url?.trim();
    if (!name) {
      throw new Error('Portal name must not be empty');
    }
    if (!url) {
      throw new Error('Portal URL must not be empty');
    }
    const tags = input.tags?.map((tag) => tag.trim()).filter(Boolean);
    const portal: Portal = {
      id,
      name,
      url,
      icon: input.icon?.trim() || 'icon:link',
      openWith: input.openWith?.trim() || undefined,
      tags: tags && tags.length > 0 ? tags : undefined,
      pinned: input.pinned,
      hiddenInRootSearch: input.hiddenInRootSearch,
      createdAt: input.createdAt ?? Date.now(),
    };
    portalStore.add(portal);
    await syncAllPortalsToIndex();
    return toRecord(portal);
  },

  async update(id: string, changes: PortalUpdateChanges): Promise<PortalRecord | null> {
    const existing = portalStore.getById(id);
    if (!existing) return null;

    const nextChanges: Partial<Portal> = {};
    if (changes.name !== undefined) {
      const trimmedName = changes.name.trim();
      if (!trimmedName) {
        throw new Error('Portal name must not be empty');
      }
      nextChanges.name = trimmedName;
    }
    if (changes.url !== undefined) {
      const trimmedUrl = changes.url.trim();
      if (!trimmedUrl) {
        throw new Error('Portal URL must not be empty');
      }
      nextChanges.url = trimmedUrl;
    }
    if (changes.icon !== undefined) nextChanges.icon = changes.icon.trim() || 'icon:link';
    if (changes.openWith !== undefined) {
      nextChanges.openWith = changes.openWith?.trim() || undefined;
    }
    if (changes.tags !== undefined) {
      const tags = changes.tags.map((tag) => tag.trim()).filter(Boolean);
      nextChanges.tags = tags.length > 0 ? tags : undefined;
    }
    if (changes.pinned !== undefined) nextChanges.pinned = changes.pinned;
    if (changes.hiddenInRootSearch !== undefined) {
      nextChanges.hiddenInRootSearch = changes.hiddenInRootSearch;
    }
    if (changes.updatedAt !== undefined) nextChanges.updatedAt = changes.updatedAt;
    if (changes.openCount !== undefined) nextChanges.openCount = changes.openCount;

    portalStore.update(id, nextChanges);
    await syncAllPortalsToIndex();
    const updated = portalStore.getById(id);
    return updated ? toRecord(updated) : null;
  },

  async remove(id: string): Promise<void> {
    await deletePortal(id);
  },

  async togglePin(id: string): Promise<void> {
    portalStore.togglePin(id);
  },

  async toggleHiddenInRootSearch(id: string): Promise<void> {
    portalStore.toggleHiddenInRootSearch(id);
    await syncAllPortalsToIndex();
  },

  async importPortals(items: PortalImportItem[]): Promise<PortalImportResult> {
    const { added, skipped } = portalStore.importPortals(items);
    if (added.length > 0) {
      await syncAllPortalsToIndex();
    }
    return {
      added: added.map(toRecord),
      skipped,
    };
  },

  async importFromJsonDialog(): Promise<PortalImportDialogResult> {
    return importPortalsFromJsonDialog();
  },

  async open(id: string, opts?: PortalOpenOptions): Promise<void> {
    const portal = portalStore.getById(id);
    if (!portal) {
      throw new Error(`Portal "${id}" not found`);
    }
    await openPortal(portal, opts?.args, opts?.openWith);
  },

  async execute(id: string, args?: Record<string, unknown>): Promise<void> {
    await dispatchPortalCommand(id, args);
  },

  async fetchFavicon(url: string): Promise<string | null> {
    return commands.fetchPortalFavicon(url);
  },

  async pickPath(kind: 'file' | 'json'): Promise<string | null> {
    await commands.setFocusLock(true);
    try {
      const selected = await commands.portalPickPath(kind);
      return typeof selected === 'string' && selected.trim() ? selected : null;
    } finally {
      await commands.setFocusLock(false);
    }
  },
};

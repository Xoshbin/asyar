import { snippetStore } from '../snippets/snippetStore.svelte';
import { snippetService } from '../snippets/snippetService';
import { portalStore, type Portal } from '../portals/portalStore.svelte';
import { portalObjectId, syncAllPortalsToIndex } from '../portals/portalLifecycle';
import { shortcutService } from '../../built-in-features/shortcuts/shortcutService';
import { aliasService } from '../../built-in-features/aliases/aliasService';
import { aliasStore } from '../../built-in-features/aliases/aliasStore.svelte';
import { logService } from '../log/logService';
import type {
  RaycastImportBundle,
  RaycastImportSelection,
  RaycastImportSummary,
  RaycastShortcutTarget,
} from 'asyar-sdk/contracts';

interface ResolvedTarget {
  objectId: string;
  itemName: string;
  itemType: 'application' | 'command';
  itemPath?: string;
  itemIcon?: string;
}

/**
 * Both hotkeys and aliases address the same two Raycast target kinds (an
 * app, or an imported quicklink/portal) — resolve once, reuse for either.
 * Returns `null` when the target has no live Asyar counterpart: an app
 * hotkey/alias whose app wasn't found in Asyar's index (Rust already tried
 * and left objectId unset), or a portal hotkey/alias whose quicklink didn't
 * make it into this import (deselected, or filtered out upstream).
 */
function resolveTarget(
  target: RaycastShortcutTarget,
  portalByRaycastId: Map<string, Portal>,
): ResolvedTarget | null {
  if (target.kind === 'app') {
    if (!target.objectId || !target.itemName) return null;
    return {
      objectId: target.objectId,
      itemName: target.itemName,
      itemType: 'application',
      itemPath: target.path,
      itemIcon: target.itemIcon,
    };
  }
  const portal = portalByRaycastId.get(target.raycastQuicklinkId);
  if (!portal) return null;
  return {
    objectId: portalObjectId(portal.id),
    itemName: portal.name,
    itemType: 'command',
    itemIcon: portal.icon,
  };
}

function validateBundleBeforeApply(
  bundle: RaycastImportBundle,
  selection: RaycastImportSelection,
): void {
  if (selection.snippets) {
    for (const [i, snippet] of bundle.snippets.entries()) {
      if (typeof snippet.name !== 'string' || snippet.name.trim().length === 0) {
        throw new Error(`Invalid snippet at index ${i}: name must be a non-empty string`);
      }
      if (typeof snippet.expansion !== 'string') {
        throw new Error(`Invalid snippet at index ${i}: expansion must be a string`);
      }
    }
  }
  if (selection.portals) {
    for (const [i, portal] of bundle.portals.entries()) {
      if (typeof portal.name !== 'string' || portal.name.trim().length === 0) {
        throw new Error(`Invalid portal at index ${i}: name must be a non-empty string`);
      }
      if (typeof portal.url !== 'string' || portal.url.trim().length === 0) {
        throw new Error(`Invalid portal at index ${i}: url must be a non-empty string`);
      }
    }
  }
}

/**
 * Write a parsed Raycast bundle into Asyar through the same paths manual
 * creation uses (snippet upsert -> encryption + secret detection, portal
 * store + search index, shortcutService -> conflict check + OS hotkey).
 *
 * Duplicate rules mirror Raycast's own importers: a snippet is a duplicate
 * when name and content match; a portal when name and URL match. Shortcut
 * conflicts (hotkey already bound) are skipped, never overwritten.
 */
export async function applyBundle(
  bundle: RaycastImportBundle,
  selection: RaycastImportSelection,
): Promise<RaycastImportSummary> {
  validateBundleBeforeApply(bundle, selection);

  const summary: RaycastImportSummary = {
    snippets: { added: 0, skipped: 0 },
    portals: { added: 0, skipped: 0 },
    shortcuts: { added: 0, skipped: 0 },
    aliases: { added: 0, skipped: 0 },
  };

  if (selection.snippets) {
    const existing = new Set(snippetStore.getAll().map((s) => `${s.name} ${s.expansion}`));
    for (const snippet of bundle.snippets) {
      if (existing.has(`${snippet.name} ${snippet.expansion}`)) {
        summary.snippets.skipped++;
        continue;
      }
      snippetStore.add({
        id: crypto.randomUUID(),
        name: snippet.name,
        keyword: snippet.keyword,
        expansion: snippet.expansion,
        pinned: snippet.pinned,
        createdAt: snippet.createdAt ?? Date.now(),
      });
      summary.snippets.added++;
    }
    if (summary.snippets.added > 0) {
      try {
        await snippetService.syncToRust();
      } catch (e) {
        logService.warn(`Raycast import: snippet keyword sync failed: ${e}`);
      }
    }
  }

  // Raycast quicklink id -> Asyar portal, for hotkey binding below. Covers
  // both freshly imported portals and pre-existing duplicates.
  const portalByRaycastId = new Map<string, Portal>();

  if (selection.portals) {
    const existing = portalStore.getAll();
    const existingKeys = new Map(existing.map((p) => [`${p.name} ${p.url}`, p]));
    for (const portal of bundle.portals) {
      const duplicate = existingKeys.get(`${portal.name} ${portal.url}`);
      if (duplicate) {
        summary.portals.skipped++;
        if (portal.raycastId) portalByRaycastId.set(portal.raycastId, duplicate);
        continue;
      }
      const created: Portal = {
        id: crypto.randomUUID(),
        name: portal.name,
        url: portal.url,
        icon: portal.icon,
        openWith: portal.openWith,
        tags: portal.tags,
        createdAt: Date.now(),
      };
      portalStore.add(created);
      if (portal.raycastId) portalByRaycastId.set(portal.raycastId, created);
      summary.portals.added++;
    }
    if (summary.portals.added > 0) {
      await syncAllPortalsToIndex();
    }
  }

  if (selection.shortcuts) {
    for (const item of bundle.shortcuts) {
      const resolved = resolveTarget(item.target, portalByRaycastId);
      if (!resolved) {
        summary.shortcuts.skipped++;
        continue;
      }

      const result = await shortcutService.register(
        resolved.objectId,
        resolved.itemName,
        resolved.itemType,
        item.shortcut,
        resolved.itemPath,
        resolved.itemIcon,
      );
      if (result.ok) {
        summary.shortcuts.added++;
      } else {
        summary.shortcuts.skipped++;
        logService.info(
          `Raycast import: shortcut ${item.shortcut} for ${resolved.itemName} skipped (conflict with ${result.conflict?.itemName ?? 'unknown'})`,
        );
      }
    }
  }

  if (selection.aliases) {
    for (const item of bundle.aliases) {
      const resolved = resolveTarget(item.target, portalByRaycastId);
      if (!resolved) {
        summary.aliases.skipped++;
        continue;
      }

      const conflict = await aliasService.findConflict(item.alias, resolved.objectId);
      if (conflict) {
        summary.aliases.skipped++;
        logService.info(
          `Raycast import: alias '${item.alias}' for ${resolved.itemName} skipped (conflict with ${conflict.itemName})`,
        );
        continue;
      }

      try {
        const created = await aliasService.register(
          resolved.objectId,
          item.alias,
          resolved.itemName,
          resolved.itemType,
        );
        aliasStore.addOptimistic(created);
        summary.aliases.added++;
      } catch (e) {
        summary.aliases.skipped++;
        logService.warn(`Raycast import: alias '${item.alias}' registration failed: ${e}`);
      }
    }
  }

  return summary;
}

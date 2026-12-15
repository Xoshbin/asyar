import { tick } from 'svelte';
import { shortcutStore, type ItemShortcut } from './shortcutStore.svelte';
import { applicationService } from '../../services/application/applicationsService';
import { applicationService as appLifecycleService } from '../../services/application/applicationService';
import extensionManager from '../../services/extension/extensionManager.svelte';
import { parseShortcut, normalizeShortcut, VALID_KEYS, initValidKeys } from './shortcutFormatter';
import { settingsService } from '../../services/settings/settingsService.svelte';
import {
  contextActivationId,
  contextModeService,
} from '../../services/context/contextModeService.svelte';
import { viewManager } from '../../services/extension/viewManager.svelte';
import { searchStores } from '../../services/search/stores/search.svelte';
import { portalStore } from '../../services/portals/portalStore.svelte';
import { openPortal, portalObjectId } from '../../services/portals/portalLifecycle';
import { extractPortalArguments } from '../../services/portals/portalPlaceholders';
import { commandArgumentsService } from '../../services/search/commandArguments';
import { logService } from '../../services/log/logService';
import { t } from '../../services/i18n';
import { commandService } from '../../services/extension/commandService.svelte';
import { showWindow, registerItemShortcut, unregisterItemShortcut } from '../../lib/ipc/commands';

class ShortcutService {
  #uninstallUnsubscribe: (() => void) | null = null;

  async init(): Promise<void> {
    await initValidKeys();

    // An app uninstalled through Asyar must not keep holding its hotkey:
    // the chord would stay "taken" by an app that no longer exists.
    this.#uninstallUnsubscribe ??= appLifecycleService.onUninstalled((path) => {
      this.unregisterApplicationByPath(path).catch((err) => {
        logService.warn(`Failed to clear shortcuts for uninstalled app '${path}': ${err}`);
      });
    });

    const shortcuts = shortcutStore.shortcuts;
    await Promise.all(
      shortcuts.map(async (s) => {
        const [modifier, key] = parseShortcut(s.shortcut);
        // registerItemShortcut rejects on failure (e.g. two restored items bound
        // to one chord). One bad shortcut must never abort app startup: init()
        // failing flips the app to "not initialized" and freezes launcher search.
        try {
          const ok = await registerItemShortcut(s.objectId, modifier, key);
          if (!ok) {
            logService.warn(`Failed to re-register shortcut ${s.shortcut} for ${s.itemName}`);
          }
        } catch (err) {
          logService.warn(`Failed to re-register shortcut ${s.shortcut} for ${s.itemName}: ${err}`);
        }
      }),
    );
  }

  async register(
    objectId: string,
    itemName: string,
    itemType: 'application' | 'command',
    shortcut: string,
    itemPath?: string,
    itemIcon?: string,
  ): Promise<{ ok: boolean; conflict?: { objectId: string; itemName: string } }> {
    const conflict = await this.isConflict(shortcut, objectId);
    if (conflict) {
      return { ok: false, conflict };
    }

    const [modifier, key] = parseShortcut(shortcut);

    // Reassigning preserves the original icon when the caller doesn't pass one.
    const existing = shortcutStore.getByObjectId(objectId);
    if (existing) {
      await this.unregister(objectId);
    }
    const resolvedIcon = itemIcon ?? existing?.itemIcon;

    let registered: boolean;
    try {
      registered = await registerItemShortcut(objectId, modifier, key);
    } catch (err) {
      if (existing) await this.#restoreQuietly(existing);
      throw err;
    }
    if (!registered) {
      if (existing) await this.#restoreQuietly(existing);
      logService.error(`Failed to register shortcut for ${objectId}`);
      return {
        ok: false,
        conflict: { objectId: 'error', itemName: 'Failed to register shortcut' },
      };
    }
    shortcutStore.add({
      id: crypto.randomUUID(),
      objectId,
      itemName,
      itemType,
      itemPath,
      itemIcon: resolvedIcon,
      shortcut,
      createdAt: Date.now(),
    });
    return { ok: true };
  }

  async unregister(objectId: string): Promise<void> {
    const existing = shortcutStore.getByObjectId(objectId);
    if (!existing) return;

    const [modifier, key] = parseShortcut(existing.shortcut);
    const ok = await unregisterItemShortcut(modifier, key);
    if (ok) {
      shortcutStore.remove(objectId);
    } else {
      logService.error(`Failed to unregister shortcut for ${objectId}`);
    }
  }

  /**
   * Drops every application shortcut bound to the app at `path`. The app is
   * gone, so a binding the OS refuses to unregister (e.g. a malformed chord
   * that arrived via sync) is still removed from the store.
   */
  async unregisterApplicationByPath(path: string): Promise<void> {
    const stale = shortcutStore
      .getAll()
      .filter((s) => s.itemType === 'application' && s.itemPath === path);
    await Promise.all(
      stale.map(async (s) => {
        try {
          await this.unregister(s.objectId);
        } catch (err) {
          logService.warn(`Failed to unregister ${s.shortcut} for ${s.itemName}: ${err}`);
        }
        if (shortcutStore.getByObjectId(s.objectId)) shortcutStore.remove(s.objectId);
      }),
    );
  }

  /**
   * Frees `shortcut` from whichever item holds it (other than
   * `excludeObjectId`) so it can be reassigned. The launcher toggle is never
   * released here — it is changed from General settings.
   *
   * Returns the binding that was removed (or null if nothing held the chord)
   * so a failed reassignment can hand it back via `restoreShortcut`.
   */
  async releaseShortcut(shortcut: string, excludeObjectId?: string): Promise<ItemShortcut | null> {
    const holder = await this.isConflict(shortcut, excludeObjectId);
    if (!holder) return null;
    if (holder.objectId === 'launcher') {
      throw new Error(
        t('components.shortcut_recorder.already_assigned', { name: holder.itemName }),
      );
    }
    const released = shortcutStore.getByObjectId(holder.objectId) ?? null;
    try {
      await this.unregister(holder.objectId);
    } catch {
      // Reported below as a release failure.
    }
    if (shortcutStore.getByObjectId(holder.objectId)) {
      throw new Error(t('components.shortcut_recorder.release_failed', { name: holder.itemName }));
    }
    return released;
  }

  /**
   * Re-binds a shortcut previously removed by `releaseShortcut`. Skipped when
   * the binding was superseded in the meantime (the item got a new shortcut,
   * e.g. via sync, or another item took the chord), so a rollback never
   * overwrites a newer choice.
   */
  async restoreShortcut(item: ItemShortcut): Promise<void> {
    const superseded = async () =>
      shortcutStore.getByObjectId(item.objectId) !== undefined ||
      (await this.isConflict(item.shortcut, item.objectId)) !== null;
    if (await superseded()) return;
    const [modifier, key] = parseShortcut(item.shortcut);
    await registerItemShortcut(item.objectId, modifier, key);
    if (await superseded()) {
      // Lost a race while registering. If the newer entry is this same item on
      // this same chord (e.g. synced in), our native binding is exactly what
      // it needs: keep it and the newer metadata. Otherwise drop it.
      const current = shortcutStore.getByObjectId(item.objectId);
      const sameChord =
        current !== undefined &&
        normalizeShortcut(current.shortcut) === normalizeShortcut(item.shortcut);
      if (!sameChord) await unregisterItemShortcut(modifier, key).catch(() => {});
      return;
    }
    shortcutStore.add(item);
  }

  async #restoreQuietly(item: ItemShortcut): Promise<void> {
    try {
      await this.restoreShortcut(item);
    } catch (err) {
      logService.warn(`Failed to restore ${item.shortcut} for ${item.itemName}: ${err}`);
    }
  }

  getShortcutForItem(objectId: string): ItemShortcut | undefined {
    return shortcutStore.getByObjectId(objectId);
  }

  getAllShortcuts(): ItemShortcut[] {
    return shortcutStore.getAll();
  }

  async isConflict(
    shortcut: string,
    excludeObjectId?: string,
  ): Promise<{ objectId: string; itemName: string } | null> {
    const normalized = normalizeShortcut(shortcut);
    const all = shortcutStore.getAll();
    const existing = all.find(
      (s) => normalizeShortcut(s.shortcut) === normalized && s.objectId !== excludeObjectId,
    );
    if (existing) {
      return { objectId: existing.objectId, itemName: existing.itemName };
    }

    try {
      if (excludeObjectId !== 'launcher') {
        const persisted = settingsService.getSettings().shortcut;
        const launcherRaw = persisted.modifier
          ? `${persisted.modifier}+${persisted.key}`
          : persisted.key;
        const launcherShortcut = normalizeShortcut(launcherRaw);
        if (normalized === launcherShortcut) {
          return { objectId: 'launcher', itemName: 'Launcher Toggle' };
        }
      }
    } catch (e) {
      // ignore
    }

    return null;
  }

  async handleFiredShortcut(objectId: string): Promise<void> {
    const shortcutInfo = shortcutStore.getByObjectId(objectId);
    if (!shortcutInfo) {
      logService.warn(`Received shortcut for unknown objectId: ${objectId}`);
      return;
    }

    if (shortcutInfo.itemType === 'application') {
      try {
        await applicationService.open({
          objectId: shortcutInfo.objectId,
          name: shortcutInfo.itemName,
          path: shortcutInfo.itemPath || '',
          type: 'application',
          score: 1,
          tier: 6, // untiered: opened directly from a shortcut binding, not search results
        });
      } catch (e) {
        logService.error(`Failed to open app: ${e}`);
      }
    } else if (shortcutInfo.itemType === 'command') {
      // Fresh entry point: drop any lingering chip/query.
      if (contextModeService.isActive()) contextModeService.deactivate();
      searchStores.query = '';

      if (shortcutInfo.objectId.startsWith('cmd_portals_')) {
        const portalId = shortcutInfo.objectId.replace(/^cmd_portals_(?:dyn_)?/, '');
        // Self-heal shortcuts orphaned by a portal deletion that predates the
        // teardown in deletePortal (or synced in from another device): firing
        // a binding whose portal is gone tears the binding down.
        const portal = portalStore.getById(portalId);
        if (!portal) {
          logService.warn(`Shortcut fired for deleted portal ${portalId} — unregistering`);
          await this.unregister(shortcutInfo.objectId);
          return;
        }

        const args = extractPortalArguments(portal.url);
        if (args.length === 0) {
          try {
            await openPortal(portal);
          } catch (e) {
            logService.error(`Failed to execute portal shortcut: ${e}`);
          }
          return;
        }

        // Portals with argument placeholders enter inline argument mode in root search.
        while (viewManager.getNavigationStackSize() > 0) {
          viewManager.goBack();
        }
        await tick();
        await commandArgumentsService.enter(portalObjectId(portalId));
        await showWindow();
      } else {
        try {
          // Route through handleCommandAction (the same dispatcher the launcher
          // Enter key uses) so dynamic commands — silent agents, scripts,
          // Apple Shortcuts — resolve through their built-in dispatchers
          // instead of failing in the static-only commandService.commands map.
          // Replacement semantics so escape returns to main, not to whatever
          // stack the user had built before.
          const result = await viewManager.withReplacementSemantics(() =>
            extensionManager.handleCommandAction(shortcutInfo.objectId),
          );
          await tick();
          // Headless dispatchers (silent agents, background scripts) hide
          // the window inside handleCommandAction and report `type: 'no-view'`
          // back. Re-showing would pop the launcher open after a silent
          // in-place text replace — defeating the headless intent.
          if (result?.type !== 'no-view') {
            await showWindow();
          }
        } catch (e) {
          logService.error(`Failed to execute command: ${e}`);
        }
      }
    }
  }
}

export const shortcutService = new ShortcutService();

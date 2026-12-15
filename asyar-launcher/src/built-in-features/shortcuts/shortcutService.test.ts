import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetValidShortcutKeys = vi.hoisted(() => vi.fn().mockResolvedValue(['A', 'B', 'Space']));
const mockRegisterItemShortcut = vi.hoisted(() => vi.fn().mockResolvedValue(true));
const mockUnregisterItemShortcut = vi.hoisted(() => vi.fn().mockResolvedValue(true));
const mockStoreGetAll = vi.hoisted(() => vi.fn().mockReturnValue([]));
const mockStoreGetByObjectId = vi.hoisted(() => vi.fn().mockReturnValue(undefined));
const mockStoreAdd = vi.hoisted(() => vi.fn());
const mockStoreRemove = vi.hoisted(() => vi.fn());
const mockAppOpen = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockExecuteCommand = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockHandleCommandAction = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockGetSettings = vi.hoisted(() =>
  vi.fn().mockReturnValue({
    shortcut: { modifier: 'Alt', key: 'Space' },
  }),
);
const mockContextSet = vi.hoisted(() => vi.fn());
const mockContextIsActive = vi.hoisted(() => vi.fn().mockReturnValue(false));
const mockContextDeactivate = vi.hoisted(() => vi.fn());
const mockViewManagerGetStackSize = vi.hoisted(() => vi.fn().mockReturnValue(0));
const mockViewManagerGoBack = vi.hoisted(() => vi.fn());
const mockWithReplacementSemantics = vi.hoisted(() =>
  vi.fn().mockImplementation(async (fn: () => Promise<unknown>) => fn()),
);
const mockShowWindow = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockSearchStores = vi.hoisted(() => ({ query: '' }));
const mockPortalGetById = vi.hoisted(() => vi.fn());
const mockOpenPortal = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockArgEnter = vi.hoisted(() => vi.fn().mockResolvedValue(true));

const mockGetProviderForCommand = vi.hoisted(() => vi.fn());

vi.mock('./shortcutStore.svelte', () => ({
  shortcutStore: {
    getAll: mockStoreGetAll,
    getByObjectId: mockStoreGetByObjectId,
    add: mockStoreAdd,
    remove: mockStoreRemove,
    get shortcuts() {
      return mockStoreGetAll();
    },
  },
}));

vi.mock('../../services/application/applicationsService', () => ({
  applicationService: { open: mockAppOpen },
}));

const mockOnUninstalled = vi.hoisted(() => vi.fn().mockReturnValue(() => {}));
vi.mock('../../services/application/applicationService', () => ({
  applicationService: { onUninstalled: mockOnUninstalled },
}));

vi.mock('../../services/extension/commandService.svelte', () => ({
  commandService: { executeCommand: mockExecuteCommand },
}));

vi.mock('../../services/extension/extensionManager.svelte', () => ({
  __esModule: true,
  default: { handleCommandAction: mockHandleCommandAction },
}));

vi.mock('../../services/portals/portalLifecycle', () => ({
  openPortal: mockOpenPortal,
  portalObjectId: (id: string) => `cmd_portals_dyn_${id}`,
}));

vi.mock('../../services/search/commandArguments', () => ({
  commandArgumentsService: { enter: mockArgEnter },
}));

vi.mock('../../services/settings/settingsService.svelte', () => ({
  settingsService: { getSettings: mockGetSettings },
}));

vi.mock('../../services/context/contextModeService.svelte', () => ({
  contextActivationId: { set: mockContextSet },
  contextModeService: {
    isActive: mockContextIsActive,
    deactivate: mockContextDeactivate,
    getProviderForCommand: mockGetProviderForCommand,
  },
}));

vi.mock('../../services/extension/viewManager.svelte', () => ({
  viewManager: {
    getNavigationStackSize: mockViewManagerGetStackSize,
    goBack: mockViewManagerGoBack,
    withReplacementSemantics: mockWithReplacementSemantics,
  },
}));

vi.mock('../../services/search/stores/search.svelte', () => ({
  searchStores: mockSearchStores,
}));

vi.mock('../../services/portals/portalStore.svelte', () => ({
  portalStore: { getById: mockPortalGetById },
}));

vi.mock('../../services/log/logService', () => ({
  logService: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../lib/ipc/commands', () => ({
  showWindow: mockShowWindow,
  getValidShortcutKeys: mockGetValidShortcutKeys,
  registerItemShortcut: mockRegisterItemShortcut,
  unregisterItemShortcut: mockUnregisterItemShortcut,
}));

import { shortcutService } from './shortcutService';
import { VALID_KEYS } from './shortcutFormatter';

function makeShortcut(overrides: object = {}) {
  return {
    id: 'id-1',
    objectId: 'obj-1',
    itemName: 'Test App',
    itemType: 'application' as const,
    shortcut: 'Alt+A',
    createdAt: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  VALID_KEYS.clear();
  mockStoreGetAll.mockReturnValue([]);
  mockStoreGetByObjectId.mockReturnValue(undefined);
  mockGetSettings.mockReturnValue({ shortcut: { modifier: 'Alt', key: 'Space' } });
  mockContextIsActive.mockReturnValue(false);
  mockViewManagerGetStackSize.mockReturnValue(0);
  mockSearchStores.query = '';
  mockGetValidShortcutKeys.mockResolvedValue(['A', 'B', 'Space']);
  mockRegisterItemShortcut.mockResolvedValue(true);
  mockUnregisterItemShortcut.mockResolvedValue(true);
  mockPortalGetById.mockImplementation((id: string) => ({
    id,
    name: 'Portal',
    url: 'https://x.com/{query}',
    icon: '🌐',
    createdAt: 0,
  }));
});

// ── init ──────────────────────────────────────────────────────────────────────

describe('init', () => {
  it('does nothing when the store is empty', async () => {
    await shortcutService.init();
    expect(mockGetValidShortcutKeys).toHaveBeenCalledTimes(1);
    expect(mockRegisterItemShortcut).not.toHaveBeenCalled();
  });

  it('re-registers each shortcut from the store', async () => {
    mockStoreGetAll.mockReturnValue([
      makeShortcut({ shortcut: 'Alt+A', objectId: 'a' }),
      makeShortcut({ shortcut: 'Control+B', objectId: 'b' }),
    ]);
    await shortcutService.init();
    expect(mockGetValidShortcutKeys).toHaveBeenCalledTimes(1);
    expect(mockRegisterItemShortcut).toHaveBeenCalledWith('a', 'Alt', 'A');
    expect(mockRegisterItemShortcut).toHaveBeenCalledWith('b', 'Control', 'B');
  });

  it('continues even when a registration fails', async () => {
    mockStoreGetAll.mockReturnValue([
      makeShortcut({ shortcut: 'Alt+A', objectId: 'a' }),
      makeShortcut({ shortcut: 'Alt+B', objectId: 'b' }),
    ]);
    mockRegisterItemShortcut.mockResolvedValueOnce(false); // Alt+A fails
    await expect(shortcutService.init()).resolves.not.toThrow();
    expect(mockRegisterItemShortcut).toHaveBeenCalledTimes(2);
  });

  // `registerItemShortcut` is built on invokeSafeVoid, which REJECTS on failure
  // (it never resolves false). A restored profile can carry several items bound
  // to one chord; the second registration rejects with "already in use". That
  // must not abort app startup — it used to, which flipped the app to
  // "not initialized" and froze launcher search on its initial list.
  it('does not throw when a registration rejects (duplicate chord)', async () => {
    mockStoreGetAll.mockReturnValue([
      makeShortcut({ shortcut: 'Alt+A', objectId: 'a' }),
      makeShortcut({ shortcut: 'Alt+A', objectId: 'a-dup' }),
      makeShortcut({ shortcut: 'Alt+B', objectId: 'b' }),
    ]);
    mockRegisterItemShortcut.mockRejectedValueOnce(
      new Error('Shortcut already in use by another item'),
    );
    await expect(shortcutService.init()).resolves.toBeUndefined();
    expect(mockRegisterItemShortcut).toHaveBeenCalledTimes(3);
  });
});

// ── isConflict ────────────────────────────────────────────────────────────────

describe('isConflict', () => {
  it('returns null when no conflict exists', async () => {
    expect(await shortcutService.isConflict('Alt+Z')).toBeNull();
  });

  it('returns the conflicting item when the shortcut is already taken', async () => {
    mockStoreGetAll.mockReturnValue([
      makeShortcut({ shortcut: 'Alt+A', objectId: 'obj-1', itemName: 'App' }),
    ]);
    const result = await shortcutService.isConflict('Alt+A');
    expect(result).toEqual({ objectId: 'obj-1', itemName: 'App' });
  });

  it('excludes the item with the given objectId from conflict checking', async () => {
    mockStoreGetAll.mockReturnValue([makeShortcut({ shortcut: 'Alt+A', objectId: 'obj-1' })]);
    expect(await shortcutService.isConflict('Alt+A', 'obj-1')).toBeNull();
  });

  it('returns a conflict when the shortcut matches the launcher shortcut', async () => {
    const result = await shortcutService.isConflict('Alt+Space');
    expect(result).toEqual({ objectId: 'launcher', itemName: 'Launcher Toggle' });
  });

  it('returns null when launcher shortcut check throws', async () => {
    mockGetSettings.mockImplementationOnce(() => {
      throw new Error('not ready');
    });
    expect(await shortcutService.isConflict('Alt+Space')).toBeNull();
  });
});

// ── getShortcutForItem / getAllShortcuts ───────────────────────────────────────

describe('getShortcutForItem', () => {
  it('delegates to shortcutStore.getByObjectId', () => {
    const s = makeShortcut();
    mockStoreGetByObjectId.mockReturnValue(s);
    expect(shortcutService.getShortcutForItem('obj-1')).toBe(s);
    expect(mockStoreGetByObjectId).toHaveBeenCalledWith('obj-1');
  });

  it('returns undefined when the item has no shortcut', () => {
    expect(shortcutService.getShortcutForItem('unknown')).toBeUndefined();
  });
});

describe('getAllShortcuts', () => {
  it('delegates to shortcutStore.getAll', () => {
    const list = [makeShortcut()];
    mockStoreGetAll.mockReturnValue(list);
    expect(shortcutService.getAllShortcuts()).toBe(list);
  });
});

// ── register ──────────────────────────────────────────────────────────────────

describe('register', () => {
  it('returns a conflict when the shortcut is already taken by another item', async () => {
    mockStoreGetAll.mockReturnValue([
      makeShortcut({ shortcut: 'Alt+A', objectId: 'other', itemName: 'Other' }),
    ]);
    const result = await shortcutService.register('obj-new', 'New App', 'application', 'Alt+A');
    expect(result).toEqual({ ok: false, conflict: { objectId: 'other', itemName: 'Other' } });
    expect(mockRegisterItemShortcut).not.toHaveBeenCalled();
  });

  it('unregisters existing shortcut for same item before registering a new one', async () => {
    const existing = makeShortcut({ shortcut: 'Alt+X', objectId: 'obj-1' });
    mockStoreGetByObjectId.mockReturnValue(existing);
    await shortcutService.register('obj-1', 'App', 'application', 'Alt+Y');
    expect(mockUnregisterItemShortcut).toHaveBeenCalledWith('Alt', 'X');
    expect(mockRegisterItemShortcut).toHaveBeenCalledWith('obj-1', 'Alt', 'Y');
  });

  it('adds the shortcut to the store and returns { ok: true } on success', async () => {
    const result = await shortcutService.register(
      'obj-1',
      'App',
      'application',
      'Alt+A',
      '/path/App.app',
    );
    expect(result).toEqual({ ok: true });
    expect(mockStoreAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        objectId: 'obj-1',
        itemName: 'App',
        itemType: 'application',
        shortcut: 'Alt+A',
        itemPath: '/path/App.app',
      }),
    );
  });

  it('returns { ok: false } when invoke throws', async () => {
    mockRegisterItemShortcut.mockResolvedValueOnce(false);
    const result = await shortcutService.register('obj-1', 'App', 'application', 'Alt+A');
    expect(result.ok).toBe(false);
    expect(mockStoreAdd).not.toHaveBeenCalled();
  });
});

// ── unregister ────────────────────────────────────────────────────────────────

describe('releaseShortcut', () => {
  it('removes the shortcut from the item that holds it', async () => {
    const zen = makeShortcut({ objectId: 'app_zen', itemName: 'Zen', shortcut: 'Alt+B' });
    mockStoreGetAll.mockReturnValue([zen]);
    mockStoreGetByObjectId.mockImplementation((id: string) =>
      mockStoreRemove.mock.calls.length === 0 && id === 'app_zen' ? zen : undefined,
    );
    const released = await shortcutService.releaseShortcut('Alt+B', 'app_librewolf');
    expect(mockUnregisterItemShortcut).toHaveBeenCalledWith('Alt', 'B');
    expect(mockStoreRemove).toHaveBeenCalledWith('app_zen');
    expect(released).toEqual(zen);
  });

  it('restoreShortcut re-registers and re-stores the released binding', async () => {
    const zen = makeShortcut({ objectId: 'app_zen', itemName: 'Zen', shortcut: 'Alt+B' });
    await shortcutService.restoreShortcut(zen);
    expect(mockRegisterItemShortcut).toHaveBeenCalledWith('app_zen', 'Alt', 'B');
    expect(mockStoreAdd).toHaveBeenCalledWith(zen);
  });

  it('restoreShortcut does not overwrite a newer binding for the same item', async () => {
    const old = makeShortcut({ objectId: 'app_zen', shortcut: 'Alt+B' });
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'app_zen', shortcut: 'Alt+A' }),
    );
    await shortcutService.restoreShortcut(old);
    expect(mockRegisterItemShortcut).not.toHaveBeenCalled();
    expect(mockStoreAdd).not.toHaveBeenCalled();
  });

  it.each([
    ['the same chord (keeps the native binding)', 'Alt+B', false],
    ['a different chord (drops the stale binding)', 'Alt+A', true],
  ])(
    'restoreShortcut racing a newer entry for the same item on %s',
    async (_label, newerChord, expectUnregister) => {
      const old = makeShortcut({ objectId: 'app_zen', shortcut: 'Alt+B' });
      const newer = makeShortcut({ objectId: 'app_zen', shortcut: newerChord, itemName: 'Zen 2' });
      let stored: typeof newer | undefined;
      mockStoreGetByObjectId.mockImplementation(() => stored);
      mockRegisterItemShortcut.mockImplementationOnce(async () => {
        stored = newer; // sync lands while the native registration is pending
        return true;
      });
      await shortcutService.restoreShortcut(old);
      expect(mockStoreAdd).not.toHaveBeenCalled();
      if (expectUnregister) {
        expect(mockUnregisterItemShortcut).toHaveBeenCalledWith('Alt', 'B');
      } else {
        expect(mockUnregisterItemShortcut).not.toHaveBeenCalled();
      }
    },
  );

  it('restoreShortcut skips when another item now holds the chord', async () => {
    const old = makeShortcut({ objectId: 'app_zen', shortcut: 'Alt+B' });
    mockStoreGetAll.mockReturnValue([makeShortcut({ objectId: 'app_other', shortcut: 'Alt+B' })]);
    await shortcutService.restoreShortcut(old);
    expect(mockRegisterItemShortcut).not.toHaveBeenCalled();
    expect(mockStoreAdd).not.toHaveBeenCalled();
  });

  it('throws when the holder cannot be unregistered', async () => {
    const zen = makeShortcut({ objectId: 'app_zen', itemName: 'Zen', shortcut: 'Alt+B' });
    mockStoreGetAll.mockReturnValue([zen]);
    mockStoreGetByObjectId.mockReturnValue(zen);
    mockUnregisterItemShortcut.mockRejectedValueOnce(new Error('bad modifier'));
    await expect(shortcutService.releaseShortcut('Alt+B', 'app_librewolf')).rejects.toThrow();
    expect(mockStoreRemove).not.toHaveBeenCalled();
  });

  it('is a no-op when nothing holds the shortcut', async () => {
    await shortcutService.releaseShortcut('Alt+B', 'app_librewolf');
    expect(mockUnregisterItemShortcut).not.toHaveBeenCalled();
  });

  it('refuses to release the launcher toggle', async () => {
    await expect(shortcutService.releaseShortcut('Alt+Space', 'app_x')).rejects.toThrow();
    expect(mockUnregisterItemShortcut).not.toHaveBeenCalled();
  });
});

describe('unregisterApplicationByPath', () => {
  it('drops application shortcuts bound to the uninstalled path only', async () => {
    const zen = makeShortcut({
      objectId: 'app_zen',
      itemPath: '/Applications/Zen.app',
      shortcut: 'Alt+B',
    });
    const other = makeShortcut({
      objectId: 'app_other',
      itemPath: '/Applications/Other.app',
      shortcut: 'Alt+A',
    });
    mockStoreGetAll.mockReturnValue([zen, other]);
    const removed = new Set<string>();
    mockStoreRemove.mockImplementationOnce((id: string) => removed.add(id));
    mockStoreGetByObjectId.mockImplementation((id: string) =>
      removed.has(id) ? undefined : [zen, other].find((s) => s.objectId === id),
    );
    await shortcutService.unregisterApplicationByPath('/Applications/Zen.app');
    expect(mockStoreRemove).toHaveBeenCalledTimes(1);
    expect(mockStoreRemove).toHaveBeenCalledWith('app_zen');
  });

  it('still drops the stored binding when the OS unregister rejects', async () => {
    const zen = makeShortcut({
      objectId: 'app_zen',
      itemPath: '/Applications/Zen.app',
      shortcut: 'Option+K',
    });
    mockStoreGetAll.mockReturnValue([zen]);
    mockStoreGetByObjectId.mockReturnValue(zen);
    mockUnregisterItemShortcut.mockRejectedValueOnce(new Error('invalid modifier'));
    await expect(
      shortcutService.unregisterApplicationByPath('/Applications/Zen.app'),
    ).resolves.toBeUndefined();
    expect(mockStoreRemove).toHaveBeenCalledWith('app_zen');
  });

  it('init subscribes to app uninstalls and cleans up their shortcuts', async () => {
    // Fresh instance: the shared singleton may already be initialised by an earlier test.
    vi.resetModules();
    const { shortcutService: fresh } = await import('./shortcutService');
    await fresh.init();
    expect(mockOnUninstalled).toHaveBeenCalledTimes(1);
    const zen = makeShortcut({ objectId: 'app_zen', itemPath: '/Applications/Zen.app' });
    mockStoreGetAll.mockReturnValue([zen]);
    mockStoreGetByObjectId.mockReturnValue(zen);
    const listener = mockOnUninstalled.mock.calls[0][0] as (path: string) => void;
    listener('/Applications/Zen.app');
    await vi.waitFor(() => expect(mockStoreRemove).toHaveBeenCalledWith('app_zen'));
  });
});

describe('register rollback', () => {
  it("restores the item's previous shortcut when the new one fails to register", async () => {
    const previous = makeShortcut({ objectId: 'obj-1', shortcut: 'Alt+A' });
    let stored: typeof previous | undefined = previous;
    mockStoreGetByObjectId.mockImplementation((id: string) =>
      id === 'obj-1' ? stored : undefined,
    );
    mockStoreRemove.mockImplementation(() => (stored = undefined));
    mockRegisterItemShortcut
      .mockRejectedValueOnce(new Error('OS refused'))
      .mockResolvedValueOnce(true);

    await expect(
      shortcutService.register('obj-1', 'Test App', 'application', 'Alt+B'),
    ).rejects.toThrow('OS refused');

    expect(mockRegisterItemShortcut).toHaveBeenLastCalledWith('obj-1', 'Alt', 'A');
    expect(mockStoreAdd).toHaveBeenCalledWith(previous);
    mockStoreRemove.mockReset();
  });
});

describe('unregister', () => {
  it('does nothing when no shortcut exists for the objectId', async () => {
    await shortcutService.unregister('nonexistent');
    expect(mockUnregisterItemShortcut).not.toHaveBeenCalled();
  });

  it('invokes unregister_item_shortcut with the parsed modifier and key', async () => {
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ shortcut: 'Control+J', objectId: 'obj-1' }),
    );
    await shortcutService.unregister('obj-1');
    expect(mockUnregisterItemShortcut).toHaveBeenCalledWith('Control', 'J');
  });

  it('removes the item from the store on success', async () => {
    mockStoreGetByObjectId.mockReturnValue(makeShortcut({ objectId: 'obj-1' }));
    await shortcutService.unregister('obj-1');
    expect(mockStoreRemove).toHaveBeenCalledWith('obj-1');
  });

  it('does not remove from store when invoke fails', async () => {
    mockStoreGetByObjectId.mockReturnValue(makeShortcut({ objectId: 'obj-1' }));
    mockUnregisterItemShortcut.mockResolvedValueOnce(false);
    await shortcutService.unregister('obj-1');
    expect(mockStoreRemove).not.toHaveBeenCalled();
  });
});

// ── handleFiredShortcut ───────────────────────────────────────────────────────

describe('handleFiredShortcut', () => {
  it('does nothing when the objectId is not in the store', async () => {
    await shortcutService.handleFiredShortcut('unknown');
    expect(mockAppOpen).not.toHaveBeenCalled();
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  it('opens an application when itemType is "application"', async () => {
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({
        objectId: 'obj-1',
        itemName: 'Finder',
        itemType: 'application',
        itemPath: '/App/Finder.app',
      }),
    );
    await shortcutService.handleFiredShortcut('obj-1');
    expect(mockAppOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        objectId: 'obj-1',
        name: 'Finder',
        path: '/App/Finder.app',
      }),
    );
  });

  it('routes commands through extensionManager.handleCommandAction (not commandService.executeCommand)', async () => {
    // Dynamic commands (cmd_agents_dyn_*, cmd_scripts_dyn_*, cmd_apple_shortcuts_*,
    // etc.) live only in the Rust registry — the TS commandService.commands map
    // never sees them. Hotkeys must dispatch through the same handleCommandAction
    // path the launcher's Enter key uses, so dynamic commands resolve correctly.
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_agents_dyn_abc', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_agents_dyn_abc');
    expect(mockHandleCommandAction).toHaveBeenCalledWith('cmd_agents_dyn_abc');
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  it('shows the launcher window for view-opening commands', async () => {
    mockHandleCommandAction.mockResolvedValueOnce({ type: 'view', viewPath: 'foo/Bar' });
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_calc', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_calc');
    expect(mockShowWindow).toHaveBeenCalled();
  });

  it('does NOT show the launcher window when the command returns type:"no-view"', async () => {
    // Silent agents, hotkey-bound scripts, and any other headless dispatcher
    // already hide the window inside handleCommandAction. Re-showing here
    // would pop the launcher into view after a silent in-place text replace —
    // defeating the entire feature.
    mockHandleCommandAction.mockResolvedValueOnce({ type: 'no-view' });
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_agents_dyn_silent', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_agents_dyn_silent');
    expect(mockHandleCommandAction).toHaveBeenCalledWith('cmd_agents_dyn_silent');
    expect(mockShowWindow).not.toHaveBeenCalled();
  });

  it('runs handleCommandAction inside withReplacementSemantics', async () => {
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_calc', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_calc');
    expect(mockWithReplacementSemantics).toHaveBeenCalledTimes(1);
    const execOrder = mockHandleCommandAction.mock.invocationCallOrder[0];
    const wrapOrder = mockWithReplacementSemantics.mock.invocationCallOrder[0];
    expect(wrapOrder).toBeLessThan(execOrder);
  });

  it('does not pre-clear the navigation stack for non-portal commands', async () => {
    // Replacement inside withReplacementSemantics handles the swap;
    // calling goBack up front reintroduces the activeView=null frame.
    mockViewManagerGetStackSize.mockReturnValue(2);
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_calc', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_calc');
    expect(mockViewManagerGoBack).not.toHaveBeenCalled();
  });

  it('clears context and search query before running the command', async () => {
    mockContextIsActive.mockReturnValue(true);
    mockSearchStores.query = 'lingering-typed-query';
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_calc', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_calc');
    expect(mockContextDeactivate).toHaveBeenCalled();
    expect(mockSearchStores.query).toBe('');
  });

  it('activates portal mode and shows window when portal requires user query', async () => {
    mockPortalGetById.mockReturnValue({
      id: 'google',
      name: 'Google',
      url: 'https://google.com/search?q={query}',
    });
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_portals_dyn_google', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_portals_dyn_google');
    expect(mockShowWindow).toHaveBeenCalled();
    expect(mockArgEnter).toHaveBeenCalledWith('cmd_portals_dyn_google');
    expect(mockOpenPortal).not.toHaveBeenCalled();
  });

  it('executes directly without showing window when portal does not require query', async () => {
    const whatsapp = {
      id: 'whatsapp',
      name: 'WhatsApp',
      url: 'https://web.whatsapp.com',
    };
    mockPortalGetById.mockReturnValue(whatsapp);
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_portals_dyn_whatsapp', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_portals_dyn_whatsapp');
    expect(mockOpenPortal).toHaveBeenCalledWith(whatsapp);
    expect(mockShowWindow).not.toHaveBeenCalled();
    expect(mockArgEnter).not.toHaveBeenCalled();
  });

  it('pre-clears the navigation stack for query portal commands', async () => {
    mockPortalGetById.mockReturnValue({
      id: 'google',
      name: 'Google',
      url: 'https://google.com/search?q={query}',
    });
    mockViewManagerGetStackSize
      .mockReturnValueOnce(2)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(0);
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_portals_dyn_google', itemType: 'command' }),
    );
    await shortcutService.handleFiredShortcut('cmd_portals_dyn_google');
    expect(mockViewManagerGoBack).toHaveBeenCalledTimes(2);
    expect(mockWithReplacementSemantics).not.toHaveBeenCalled();
  });

  it('self-heals a shortcut whose portal no longer exists: unregisters it instead of firing', async () => {
    // Regression for issue #433: shortcuts orphaned before the delete-path fix
    // (or synced in from a device that hasn't deleted yet) must not activate
    // a dead portal chip — the binding gets torn down on first fire.
    mockPortalGetById.mockReturnValue(undefined);
    mockStoreGetByObjectId.mockReturnValue(
      makeShortcut({ objectId: 'cmd_portals_gone', itemType: 'command', shortcut: 'Alt+A' }),
    );
    await shortcutService.handleFiredShortcut('cmd_portals_gone');
    expect(mockUnregisterItemShortcut).toHaveBeenCalledWith('Alt', 'A');
    expect(mockStoreRemove).toHaveBeenCalledWith('cmd_portals_gone');
    expect(mockContextSet).not.toHaveBeenCalled();
    expect(mockShowWindow).not.toHaveBeenCalled();
  });
});

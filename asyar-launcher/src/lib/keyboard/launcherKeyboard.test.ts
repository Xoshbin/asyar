import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createKeyboardHandlers, type KeyboardDeps } from './launcherKeyboard';
import { QueryHistory } from '../../services/search/queryHistory.svelte';

// Mocking dependencies
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const mockExtensionManager = vi.hoisted(() => ({
  goBack: vi.fn(),
  forwardKeyToActiveView: vi.fn(),
  handleViewSubmit: vi.fn(),
}));

vi.mock('../../services/extension/extensionManager.svelte', () => {
  return {
    __esModule: true,
    extensionManager: mockExtensionManager,
    default: mockExtensionManager,
  };
});

vi.mock('../../services/extension/viewManager.svelte', () => {
  return {
    viewManager: {
      activeView: null,
      activeViewSearchable: false,
      activeViewPrimaryActionLabel: null,
      getActiveView: vi.fn(() => null),
      getNavigationStackSize: vi.fn(() => 0),
    },
  };
});

// Import the mocked services
import { extensionManager } from '../../services/extension/extensionManager.svelte';
import { viewManager } from '../../services/extension/viewManager.svelte';

vi.mock('../../built-in-features/shortcuts/shortcutStore.svelte', () => {
  return {
    shortcutStore: {
      isCapturing: false,
      shortcuts: [],
    },
  };
});

vi.mock('../../services/extension/extensionIframeManager.svelte', () => {
  return {
    extensionIframeManager: {
      hasInputFocus: false,
    },
  };
});

import { extensionIframeManager } from '../../services/extension/extensionIframeManager.svelte';
import { shortcutStore } from '../../built-in-features/shortcuts/shortcutStore.svelte';
import { preferencesPromptStore } from '../../services/extension/preferencesPromptStore.svelte';

vi.mock('../../services/search/searchBarAccessoryService.svelte', () => {
  return {
    searchBarAccessoryService: {
      active: null as null | {
        extensionId: string;
        commandId: string;
        options: any[];
        value: string;
      },
    },
  };
});

import { searchBarAccessoryService } from '../../services/search/searchBarAccessoryService.svelte';

vi.mock('../../services/search/stores/search.svelte', () => {
  return {
    searchStores: {
      query: '',
      selectedIndex: -1,
      isLoading: false,
    },
  };
});

import { searchStores } from '../../services/search/stores/search.svelte';

vi.mock('../../services/context/contextModeService.svelte', () => {
  return {
    contextModeService: {
      activate: vi.fn(),
      updateQuery: vi.fn(),
      contextHint: null,
    },
  };
});

import { contextModeService } from '../../services/context/contextModeService.svelte';

vi.mock('../../services/settings/settingsService.svelte', () => ({
  settingsService: {
    getSettings: vi.fn(() => ({
      general: {
        startAtLogin: false,
        showDockIcon: true,
        escapeInViewBehavior: 'close-window',
      },
      search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
      shortcut: { modifier: 'Alt', key: 'Space' },
      appearance: { theme: 'system', launchView: 'default', windowWidth: 800, windowHeight: 600 },
      extensions: { enabled: {} },
      calculator: { refreshInterval: 6 },
    })),
  },
}));

import { settingsService } from '../../services/settings/settingsService.svelte';

vi.mock('../../services/extension/extensionDiscovery', () => ({
  isBuiltInFeature: vi.fn(() => false),
}));

import { isBuiltInFeature } from '../../services/extension/extensionDiscovery';

vi.mock('../../services/log/logService', () => ({
  logService: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

import { logService } from '../../services/log/logService';

vi.mock('../../lib/ipc/commands', () => ({
  showSettingsWindow: vi.fn(),
  hideWindow: vi.fn(),
}));

const { quickLookPath, openPath } = vi.hoisted(() => ({
  quickLookPath: vi.fn(),
  openPath: vi.fn(),
}));
vi.mock('../ipc/fileSearchCommands', () => ({ quickLookPath }));
vi.mock('../../services/opener/openerService', () => ({ openerService: { openPath } }));

vi.mock('../../services/search/commandArguments', () => ({
  commandArgumentsService: {
    active: null as null | { commandId: string },
    enter: vi.fn().mockResolvedValue(undefined),
  },
}));

import { showSettingsWindow, hideWindow } from '../../lib/ipc/commands';
import { invoke } from '@tauri-apps/api/core';
import { commandArgumentsService } from '../../services/search/commandArguments';

// Mock the reset helper so tests can assert the delegation without pulling
// in its runtime dependencies (compactSync service, view stack).
vi.mock('../launcher/launcherReset', () => ({
  resetLauncherState: vi.fn(),
}));

import { resetLauncherState } from '../launcher/launcherReset';

// Mock Browser Globals for Node environment
if (typeof global.document === 'undefined') {
  const _doc = {
    _activeElement: null as any,
    get activeElement() {
      return this._activeElement;
    },
    set activeElement(el: any) {
      this._activeElement = el;
    },
    _hasFocus: true,
    hasFocus() {
      return this._hasFocus;
    },
    // isAnyModalOpen(document) delegates to querySelector(':modal'); tests
    // that need to simulate an open modal override this per-case.
    querySelector: (_selector: string) => null,
  };
  (global as any).document = _doc;
}

if (typeof global.KeyboardEvent === 'undefined') {
  (global as any).KeyboardEvent = class KeyboardEvent {
    constructor(
      public type: string,
      public init?: any,
    ) {
      Object.assign(this, init);
    }
    preventDefault = () => {};
    stopPropagation = () => {};
  };
}

if (typeof global.requestAnimationFrame === 'undefined') {
  (global as any).requestAnimationFrame = (callback: any) => setTimeout(callback, 0);
}

// Helper to create a mock KeyboardEvent:
function createKeyEvent(key: string, opts: Partial<KeyboardEvent> = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...opts,
  }) as KeyboardEvent;
  // Spy on preventDefault and stopPropagation
  event.preventDefault = vi.fn();
  event.stopPropagation = vi.fn();
  return event;
}

// Helper to create mock deps:
function createMockDeps(overrides: Partial<KeyboardDeps> = {}): KeyboardDeps {
  const bottomBar = {
    isOpen: vi.fn(() => false),
    closeActionList: vi.fn(),
    toggleActionList: vi.fn(),
  };
  const searchInput = { focus: vi.fn(), value: '' };
  return {
    getSearchInput: vi.fn(() => searchInput as any),
    getLocalSearchValue: vi.fn(() => ''),
    setLocalSearchValue: vi.fn(),
    getContextQuery: vi.fn(() => ''),
    setContextQuery: vi.fn(),
    getContextHint: vi.fn(() => null),
    getActiveContext: vi.fn(() => null),
    getSearchResultsLength: vi.fn(() => 5),
    getBottomBar: vi.fn(() => bottomBar),
    handleEnterKey: vi.fn(async () => {}),
    handleContextDismiss: vi.fn(),
    onBeforeHide: vi.fn(async () => {}),
    ...overrides,
  };
}

describe('launcherKeyboard characterization tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewManager.activeView = null;
    viewManager.activeViewSearchable = false;
    viewManager.activeViewPrimaryActionLabel = null;
    searchStores.selectedIndex = -1;
    extensionIframeManager.hasInputFocus = false;
    shortcutStore.isCapturing = false;
    (document as any).querySelector = () => null;
    (searchBarAccessoryService as any).active = null;
    (commandArgumentsService as any).active = null;
    vi.mocked(settingsService.getSettings).mockReturnValue({
      general: {
        startAtLogin: false,
        showDockIcon: true,
        escapeInViewBehavior: 'close-window',
      },
      search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
      shortcut: { modifier: 'Alt', key: 'Space' },
      appearance: { theme: 'system', launchView: 'default', windowWidth: 800, windowHeight: 600 },
      extensions: { enabled: {} },
      calculator: { refreshInterval: 6 },
    } as any);
    (document as any).activeElement = null;
  });

  it('previews a selected root file on Mod+Y and falls back to opening', async () => {
    quickLookPath.mockResolvedValue(false);
    const deps = createMockDeps({
      getSelectedItem: () => ({
        object_id: 'file_abc',
        title: 'report.txt',
        type: 'file',
        path: '/tmp/report.txt',
        score: 1,
        action: vi.fn(),
      }),
    });
    const event = createKeyEvent('y', { metaKey: true });
    createKeyboardHandlers(deps).handleGlobalKeydown(event);
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledWith(null, '/tmp/report.txt'));
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it('leaves Mod+Y and bare Space alone for non-file root rows', () => {
    const deps = createMockDeps({
      getSelectedItem: () => ({
        object_id: 'app_safari',
        title: 'Safari',
        type: 'application',
        score: 1,
        action: vi.fn(),
      }),
    });
    const handlers = createKeyboardHandlers(deps);
    const modY = createKeyEvent('y', { metaKey: true });
    const space = createKeyEvent(' ');
    handlers.handleGlobalKeydown(modY);
    handlers.handleGlobalKeydown(space);
    expect(modY.preventDefault).not.toHaveBeenCalled();
    expect(space.preventDefault).not.toHaveBeenCalled();
  });

  describe('handleGlobalKeydown', () => {
    it('suppresses events when isCapturingShortcut is true', () => {
      shortcutStore.isCapturing = true;
      const deps = createMockDeps();
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Enter');

      handleGlobalKeydown(event);

      expect(event.stopPropagation).toHaveBeenCalled();
      expect(event.preventDefault).toHaveBeenCalled();
      expect(deps.handleEnterKey).not.toHaveBeenCalled();
    });

    it('ignores global shortcuts when event.isComposing is true', () => {
      const deps = createMockDeps();
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab', { isComposing: true });

      handleGlobalKeydown(event);

      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopPropagation).not.toHaveBeenCalled();
    });

    describe('Cmd/Ctrl+Q Block Quit', () => {
      it('Cmd+Q is blocked', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('q', { metaKey: true });

        handleGlobalKeydown(event);

        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('Ctrl+Q is blocked', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('q', { ctrlKey: true });

        handleGlobalKeydown(event);

        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('plain Q is not blocked', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('q');

        handleGlobalKeydown(event);

        expect(event.stopPropagation).not.toHaveBeenCalled();
      });
    });

    describe('Dialog active guard', () => {
      it('skips launcher navigation/shortcuts when a dialog is active, without swallowing the event', () => {
        // Must NOT call preventDefault/stopPropagation here: this runs in the
        // window capture phase, before the event reaches an open native
        // <dialog>. Swallowing it here would block the dialog's own
        // Escape/Enter handling from ever seeing the event (regressed once,
        // see Modal.svelte's handleKeydown for the fix).
        (document as any).querySelector = (selector: string) =>
          selector === ':modal' ? ({} as Element) : null;
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);

        for (const key of ['ArrowDown', 'Tab', 'a', 'Enter']) {
          const event = createKeyEvent(key);
          handleGlobalKeydown(event);
          expect(event.preventDefault).not.toHaveBeenCalled();
          expect(event.stopPropagation).not.toHaveBeenCalled();
        }
        expect(deps.handleEnterKey).not.toHaveBeenCalled();
      });

      it('does not block keys when no dialog is active', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleGlobalKeydown(event);

        expect(event.stopPropagation).not.toHaveBeenCalled();
      });
    });

    describe('Tab / Context Hint Commit', () => {
      it('Tab commits context hint into full context mode', () => {
        const hint = {
          type: 'prefix',
          provider: {
            id: 'portals',
            type: 'url',
            display: { name: 'Portals', icon: '🔗' },
            triggers: ['portals'],
          },
        } as any;
        const deps = createMockDeps({
          getContextHint: vi.fn(() => hint),
          getActiveContext: vi.fn(() => null),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Tab');

        handleGlobalKeydown(event);

        expect(contextModeService.activate).toHaveBeenCalledWith('portals', '');
        expect(deps.setLocalSearchValue).toHaveBeenCalledWith('');
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Tab with AI hint passes current query to context activation', () => {
        const hint = {
          type: 'ai',
          provider: {
            id: 'agents:default',
            type: 'stream',
            display: { name: 'Agents', icon: '🤖' },
            triggers: [],
          },
        } as any;
        const deps = createMockDeps({
          getContextHint: vi.fn(() => hint),
          getActiveContext: vi.fn(() => null),
          getLocalSearchValue: vi.fn(() => 'what is rust'),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Tab');

        handleGlobalKeydown(event);

        expect(contextModeService.activate).toHaveBeenCalledWith('agents:default', 'what is rust');
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Tab does nothing when no context hint', () => {
        const deps = createMockDeps({
          getContextHint: vi.fn(() => null),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Tab');

        handleGlobalKeydown(event);

        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(contextModeService.activate).not.toHaveBeenCalled();
      });

      it('Tab does nothing when already in context mode', () => {
        const hint = { provider: { id: 'test' } } as any;
        const deps = createMockDeps({
          getContextHint: vi.fn(() => hint),
          getActiveContext: vi.fn(() => ({ provider: { id: 'existing' }, query: '' }) as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Tab');

        handleGlobalKeydown(event);

        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(contextModeService.activate).not.toHaveBeenCalled();
      });
    });

    describe('Backspace / Context Exit', () => {
      it('Backspace exits context mode when context query is empty', () => {
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'google' }, query: '' }) as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleGlobalKeydown(event);

        expect(deps.handleContextDismiss).toHaveBeenCalledWith(false);
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Backspace exits context AND goes back when in view with empty query', () => {
        viewManager.activeView = 'some-ext/SomeView';
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'google' }, query: '' }) as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleGlobalKeydown(event);

        expect(deps.handleContextDismiss).toHaveBeenCalledWith(true);
        expect(extensionManager.goBack).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('dismisses a compact context view synchronously on Backspace', () => {
        vi.mocked(settingsService.getSettings).mockReturnValue({
          appearance: { launchView: 'compact' },
        } as any);
        viewManager.activeView = 'agents/AgentChatView';
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'agents:default' }, query: '' }) as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleGlobalKeydown(event);

        expect(event.preventDefault).toHaveBeenCalled();
        expect(deps.handleContextDismiss).toHaveBeenCalledWith(true);
        expect(extensionManager.goBack).toHaveBeenCalledTimes(1);
      });

      it('Backspace does NOT exit context when query is non-empty', () => {
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'google' }, query: 'hello' }) as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleGlobalKeydown(event);

        expect(deps.handleContextDismiss).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
      });
    });

    describe('Cmd/Ctrl+K Action Panel', () => {
      it('Cmd+K toggles action panel', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('k', { metaKey: true });

        handleGlobalKeydown(event);

        expect(deps.getBottomBar()?.toggleActionList).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('Ctrl+K toggles action panel', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('k', { ctrlKey: true });

        handleGlobalKeydown(event);

        expect(deps.getBottomBar()?.toggleActionList).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('Cmd+K is swallowed in compact idle mode', () => {
        const deps = createMockDeps({
          isCompactIdle: vi.fn(() => true),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('k', { metaKey: true });

        handleGlobalKeydown(event);

        expect(deps.getBottomBar()?.toggleActionList).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });
    });

    describe('Cmd/Ctrl+P Toggle Searchbar Accessory Popover', () => {
      const accessoryActive = {
        extensionId: 'ext',
        commandId: 'cmd',
        options: [{ value: 'a', title: 'A' }],
        value: 'a',
      };

      it('Cmd+P toggles the accessory popover when one is active', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p', { metaKey: true });

        handleGlobalKeydown(event);

        expect(accessoryRef.togglePopover).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('Ctrl+P toggles the accessory popover when one is active', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p', { ctrlKey: true });

        handleGlobalKeydown(event);

        expect(accessoryRef.togglePopover).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Shift+P (uppercase) also toggles the popover', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        // Some platforms emit `key: 'P'` when CapsLock or other modifiers
        // change the casing — handler must lowercase before comparing.
        const event = createKeyEvent('P', { metaKey: true });

        handleGlobalKeydown(event);

        // The shortcut should match `p` regardless of case, but we still
        // require !shiftKey to reserve future ⇧⌘P bindings. With shiftKey
        // false, this should fire.
        expect(accessoryRef.togglePopover).toHaveBeenCalled();
      });

      it('Cmd+P is a no-op when no accessory is active', () => {
        (searchBarAccessoryService as any).active = null;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p', { metaKey: true });

        handleGlobalKeydown(event);

        expect(accessoryRef.togglePopover).not.toHaveBeenCalled();
        // No active accessory → propagate normally; do not preventDefault.
        expect(event.preventDefault).not.toHaveBeenCalled();
      });

      it('Cmd+P does NOT preventDefault when active but accessoryRef is null', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => null),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p', { metaKey: true });

        handleGlobalKeydown(event);

        // Without a ref the shortcut can't do anything visible; let the
        // browser's default ⌘P fall through rather than producing a silent
        // no-op that swallows the user's keystroke.
        expect(event.preventDefault).not.toHaveBeenCalled();
      });

      it('Shift+Cmd+P does NOT trigger (reserved for future shortcut)', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p', { metaKey: true, shiftKey: true });

        handleGlobalKeydown(event);

        expect(accessoryRef.togglePopover).not.toHaveBeenCalled();
      });

      it('Alt+Cmd+P does NOT trigger (reserved for future shortcut)', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p', { metaKey: true, altKey: true });

        handleGlobalKeydown(event);

        expect(accessoryRef.togglePopover).not.toHaveBeenCalled();
      });

      it('plain P is not blocked', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('p');

        handleGlobalKeydown(event);

        expect(accessoryRef.togglePopover).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
      });

      it('Cmd+P twice toggles open then closed', () => {
        (searchBarAccessoryService as any).active = accessoryActive;
        const accessoryRef = { focus: vi.fn(), openPopover: vi.fn(), togglePopover: vi.fn() };
        const deps = createMockDeps({
          getAccessoryRef: vi.fn(() => accessoryRef),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);

        // First press
        const e1 = createKeyEvent('p', { metaKey: true });
        handleGlobalKeydown(e1);
        expect(accessoryRef.togglePopover).toHaveBeenCalledTimes(1);

        // Second press
        const e2 = createKeyEvent('p', { metaKey: true });
        handleGlobalKeydown(e2);
        expect(accessoryRef.togglePopover).toHaveBeenCalledTimes(2);
      });

      it('bails early for navigation keys when an .action-prompt-popover is present in the DOM', () => {
        (document as any).querySelector = (selector: string) =>
          selector === '.action-prompt-popover' ? ({} as Element) : null;
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);

        try {
          const escEvent = createKeyEvent('Escape');
          handleGlobalKeydown(escEvent);
          expect(escEvent.preventDefault).not.toHaveBeenCalled();

          const enterEvent = createKeyEvent('Enter');
          handleGlobalKeydown(enterEvent);
          expect(enterEvent.preventDefault).not.toHaveBeenCalled();
        } finally {
          (document as any).querySelector = () => null;
        }
      });
    });

    describe('Cmd/Ctrl+, Open Settings', () => {
      it('Cmd+, calls showSettingsWindow', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent(',', { metaKey: true });

        handleGlobalKeydown(event);

        expect(showSettingsWindow).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('Ctrl+, calls showSettingsWindow', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent(',', { ctrlKey: true });

        handleGlobalKeydown(event);

        expect(showSettingsWindow).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('plain , does nothing', () => {
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent(',');

        handleGlobalKeydown(event);

        expect(showSettingsWindow).not.toHaveBeenCalled();
      });

      it('Cmd+, does not interfere with context hint Tab', () => {
        const hint = {
          type: 'prefix',
          provider: {
            id: 'portals',
            type: 'url',
            display: { name: 'Portals', icon: '🔗' },
            triggers: ['portals'],
          },
        } as any;
        const deps = createMockDeps({
          getContextHint: vi.fn(() => hint),
          getActiveContext: vi.fn(() => null),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);

        const tabEvent = createKeyEvent('Tab');
        handleGlobalKeydown(tabEvent);
        expect(contextModeService.activate).toHaveBeenCalled();

        const settingsEvent = createKeyEvent(',', { metaKey: true });
        handleGlobalKeydown(settingsEvent);
        expect(showSettingsWindow).toHaveBeenCalled();
      });
    });

    describe('Close Action Panel', () => {
      it('Escape closes action panel from the global handler when focus is outside the popup', () => {
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const deps = createMockDeps({
          getBottomBar: vi.fn(() => bottomBar),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        // Focus is on the main search input (or anywhere outside .action-popup):
        // its `closest('.action-popup')` returns null, so the global handler
        // must close the panel to prevent Esc from falling through to
        // tryHandleEscape and hiding the window.
        (document as any)._activeElement = {
          tagName: 'INPUT',
          closest: vi.fn(() => null),
        };

        handleGlobalKeydown(event);

        expect(bottomBar.closeActionList).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
        // The window must not be hidden while the panel is still open.
        expect(hideWindow).not.toHaveBeenCalled();

        (document as any)._activeElement = null;
      });

      it('Escape does NOT close action panel when focus is inside the popup (popup owns the chain)', () => {
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const deps = createMockDeps({
          getBottomBar: vi.fn(() => bottomBar),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        // Focus is inside the popup: closest('.action-popup') returns the popup.
        // Global handler must step aside so the popup's own Esc listener can
        // run the Raycast-style chain (clear the popup search first).
        const popupEl = { tagName: 'DIV' };
        (document as any)._activeElement = {
          tagName: 'INPUT',
          closest: vi.fn((sel: string) => (sel === '.action-popup' ? popupEl : null)),
        };

        handleGlobalKeydown(event);

        expect(bottomBar.closeActionList).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();

        (document as any)._activeElement = null;
      });

      it('Backspace closes action panel when open', () => {
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const deps = createMockDeps({
          getBottomBar: vi.fn(() => bottomBar),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleGlobalKeydown(event);

        expect(bottomBar.closeActionList).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Backspace does NOT close action panel when its search input has content', () => {
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const searchInput = { focus: vi.fn(), value: '' };
        const deps = createMockDeps({
          getBottomBar: vi.fn(() => bottomBar),
          getSearchInput: vi.fn(() => searchInput as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        // Simulate: a text input (not the main search) is focused with content
        const panelInput = { tagName: 'INPUT', type: 'text', value: 'cli' };
        (document as any)._activeElement = panelInput;

        handleGlobalKeydown(event);

        expect(bottomBar.closeActionList).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();

        // Clean up
        (document as any)._activeElement = null;
      });

      it('Backspace closes action panel when its search input is empty', () => {
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const searchInput = { focus: vi.fn(), value: '' };
        const deps = createMockDeps({
          getBottomBar: vi.fn(() => bottomBar),
          getSearchInput: vi.fn(() => searchInput as any),
        });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        // Simulate: a text input (not the main search) is focused but empty
        const panelInput = { tagName: 'INPUT', type: 'text', value: '' };
        (document as any)._activeElement = panelInput;

        handleGlobalKeydown(event);

        expect(bottomBar.closeActionList).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();

        // Clean up
        (document as any)._activeElement = null;
      });
    });

    describe('Global Escape delegation', () => {
      it('Escape in handleGlobalKeydown pops active view even when textarea inside view is focused', () => {
        viewManager.activeView = 'feedback/DefaultView';
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: { escapeInViewBehavior: 'go-back' },
        } as any);
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        const textarea = { tagName: 'TEXTAREA', blur: vi.fn() };
        (document as any)._activeElement = textarea;

        handleGlobalKeydown(event);

        expect(extensionManager.goBack).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();

        (document as any)._activeElement = null;
      });

      it('Escape in handleGlobalKeydown hides launcher at root', async () => {
        viewManager.activeView = null;
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: { escapeInViewBehavior: 'go-back' },
        } as any);
        const deps = createMockDeps({ getLocalSearchValue: vi.fn(() => '') });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleGlobalKeydown(event);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(hideWindow).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Escape in handleGlobalKeydown skips global escape when focus is on an argument field/dropdown', async () => {
        viewManager.activeView = null;
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: { escapeInViewBehavior: 'go-back' },
        } as any);
        const deps = createMockDeps({ getLocalSearchValue: vi.fn(() => '') });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        const triggerButton = {
          tagName: 'BUTTON',
          closest: vi.fn((sel: string) => (sel.includes('.arg-fields') ? {} : null)),
        };
        (event as any).target = triggerButton;
        (document as any)._activeElement = triggerButton;

        handleGlobalKeydown(event);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(hideWindow).not.toHaveBeenCalled();
        expect(extensionManager.goBack).not.toHaveBeenCalled();

        (document as any)._activeElement = null;
      });
    });

    describe('Route to Active View — action panel interaction', () => {
      it('ArrowDown is forwarded to third-party extension when action panel is closed', () => {
        viewManager.activeView = 'org.asyar.tauri-docs/DocsView';
        vi.mocked(isBuiltInFeature).mockReturnValue(false);
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleGlobalKeydown(event);

        expect(extensionManager.forwardKeyToActiveView).toHaveBeenCalledWith(
          expect.objectContaining({ key: 'ArrowDown' }),
        );
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
      });

      it('ArrowDown is NOT forwarded when action panel is open', () => {
        viewManager.activeView = 'org.asyar.tauri-docs/DocsView';
        vi.mocked(isBuiltInFeature).mockReturnValue(false);
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const deps = createMockDeps({ getBottomBar: vi.fn(() => bottomBar) });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleGlobalKeydown(event);

        expect(extensionManager.forwardKeyToActiveView).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
      });

      it('ArrowUp is NOT forwarded when action panel is open', () => {
        viewManager.activeView = 'org.asyar.tauri-docs/DocsView';
        vi.mocked(isBuiltInFeature).mockReturnValue(false);
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const deps = createMockDeps({ getBottomBar: vi.fn(() => bottomBar) });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowUp');

        handleGlobalKeydown(event);

        expect(extensionManager.forwardKeyToActiveView).not.toHaveBeenCalled();
      });

      it('Enter is NOT forwarded when action panel is open', () => {
        viewManager.activeView = 'org.asyar.tauri-docs/DocsView';
        vi.mocked(isBuiltInFeature).mockReturnValue(false);
        const bottomBar = {
          isOpen: vi.fn(() => true),
          closeActionList: vi.fn(),
          toggleActionList: vi.fn(),
        };
        const deps = createMockDeps({ getBottomBar: vi.fn(() => bottomBar) });
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleGlobalKeydown(event);

        expect(extensionManager.forwardKeyToActiveView).not.toHaveBeenCalled();
      });

      it('stopPropagation is called when forwarding each key type to third-party extensions', () => {
        viewManager.activeView = 'org.asyar.tauri-docs/DocsView';
        vi.mocked(isBuiltInFeature).mockReturnValue(false);
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);

        for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab']) {
          const event = createKeyEvent(key);
          handleGlobalKeydown(event);
          expect(event.stopPropagation).toHaveBeenCalled();
        }
      });

      it('stopPropagation is NOT called for built-in extensions', () => {
        viewManager.activeView = 'calculator/CalculatorView';
        vi.mocked(isBuiltInFeature).mockReturnValue(true);
        const deps = createMockDeps();
        const { handleGlobalKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleGlobalKeydown(event);

        expect(extensionManager.forwardKeyToActiveView).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
      });
    });
  });

  describe('handleGlobalKeydown: action shortcuts', () => {
    it('hands the event to the action shortcut dispatcher', () => {
      const handleActionShortcut = vi.fn(() => true);
      const deps = createMockDeps({ handleActionShortcut });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('n', { metaKey: true });

      handleGlobalKeydown(event);

      expect(handleActionShortcut).toHaveBeenCalledWith(event);
    });

    it('stops routing once an action shortcut consumed the event', () => {
      viewManager.activeView = 'ext/View';
      vi.mocked(isBuiltInFeature).mockReturnValue(false);
      const deps = createMockDeps({
        handleActionShortcut: vi.fn((e: KeyboardEvent) => e.metaKey),
      });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);

      handleGlobalKeydown(createKeyEvent('Enter'));
      expect(extensionManager.forwardKeyToActiveView).toHaveBeenCalled();

      vi.mocked(extensionManager.forwardKeyToActiveView).mockClear();
      handleGlobalKeydown(createKeyEvent('n', { metaKey: true }));
      expect(extensionManager.forwardKeyToActiveView).not.toHaveBeenCalled();
    });

    it('lets the launcher-reserved chords win before any action shortcut', () => {
      const handleActionShortcut = vi.fn(() => true);
      const deps = createMockDeps({ handleActionShortcut });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);

      handleGlobalKeydown(createKeyEvent('k', { metaKey: true }));
      handleGlobalKeydown(createKeyEvent(',', { metaKey: true }));
      handleGlobalKeydown(createKeyEvent('q', { metaKey: true }));

      expect(handleActionShortcut).not.toHaveBeenCalled();
    });

    it('does not dispatch while shortcuts are being captured', () => {
      shortcutStore.isCapturing = true;
      const handleActionShortcut = vi.fn(() => true);
      const { handleGlobalKeydown } = createKeyboardHandlers(
        createMockDeps({ handleActionShortcut }),
      );
      handleGlobalKeydown(createKeyEvent('n', { metaKey: true }));
      expect(handleActionShortcut).not.toHaveBeenCalled();
    });

    it('does not dispatch in compact idle, which has no action panel', () => {
      const handleActionShortcut = vi.fn(() => true);
      const deps = createMockDeps({ handleActionShortcut, isCompactIdle: () => true });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      handleGlobalKeydown(createKeyEvent('n', { metaKey: true }));
      expect(handleActionShortcut).not.toHaveBeenCalled();
    });

    it('keeps working when no dispatcher is wired', () => {
      const { handleGlobalKeydown } = createKeyboardHandlers(createMockDeps());
      expect(() => handleGlobalKeydown(createKeyEvent('n', { metaKey: true }))).not.toThrow();
    });

    it('blocks bare Enter action shortcuts when command arguments, active context, or non-search inputs own Enter', () => {
      const handleActionShortcut = vi.fn(() => true);
      const searchInput = { focus: vi.fn(), value: '' };
      const deps = createMockDeps({
        handleActionShortcut,
        getSearchInput: () => searchInput as any,
      });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);

      // Command argument mode active
      (commandArgumentsService as any).active = { commandId: 'test' };
      handleGlobalKeydown(createKeyEvent('Enter'));
      expect(handleActionShortcut).not.toHaveBeenCalled();
      (commandArgumentsService as any).active = null;

      // Context chip active
      const depsWithCtx = createMockDeps({
        handleActionShortcut,
        getActiveContext: () =>
          ({ provider: { id: 'ai', name: 'AI', icon: '', color: '' }, query: 'hi' }) as any,
      });
      createKeyboardHandlers(depsWithCtx).handleGlobalKeydown(createKeyEvent('Enter'));
      expect(handleActionShortcut).not.toHaveBeenCalled();

      // Iframe input focus
      extensionIframeManager.hasInputFocus = true;
      handleGlobalKeydown(createKeyEvent('Enter'));
      expect(handleActionShortcut).not.toHaveBeenCalled();
      extensionIframeManager.hasInputFocus = false;

      // Non-search textarea/button focused
      (document as any).activeElement = { tagName: 'TEXTAREA' };
      handleGlobalKeydown(createKeyEvent('Enter'));
      expect(handleActionShortcut).not.toHaveBeenCalled();

      (document as any).activeElement = { tagName: 'BUTTON' };
      handleGlobalKeydown(createKeyEvent('Enter'));
      expect(handleActionShortcut).not.toHaveBeenCalled();

      // Main search input focused: allowed!
      (document as any).activeElement = searchInput;
      handleGlobalKeydown(createKeyEvent('Enter'));
      expect(handleActionShortcut).toHaveBeenCalledOnce();
    });
  });

  describe('handleKeydown', () => {
    it('ignores navigation and submission keys when event.isComposing is true', () => {
      searchStores.selectedIndex = 0;
      const deps = createMockDeps({ getSearchResultsLength: vi.fn(() => 5) });
      const { handleKeydown } = createKeyboardHandlers(deps);

      for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
        const event = createKeyEvent(key, { isComposing: true });
        handleKeydown(event);
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(searchStores.selectedIndex).toBe(0);
        expect(deps.handleEnterKey).not.toHaveBeenCalled();
      }
    });

    it('ignores Enter when keyCode is 229 even if isComposing is false', () => {
      const deps = createMockDeps({
        getSearchResultsLength: vi.fn(() => 5),
        handleActionShortcut: vi.fn(() => false),
      });
      const handlers = createKeyboardHandlers(deps);
      const event = createKeyEvent('Enter', { isComposing: false, keyCode: 229 } as any);

      handlers.handleGlobalKeydown(event);
      handlers.handleKeydown(event);

      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(deps.handleEnterKey).not.toHaveBeenCalled();
      expect(deps.handleActionShortcut).not.toHaveBeenCalled();
    });

    it('ignores WebKit Enter keydown immediately following compositionend, then allows subsequent Enter', () => {
      vi.useFakeTimers();
      vi.setSystemTime(1000);
      try {
        const deps = createMockDeps({
          getSearchResultsLength: vi.fn(() => 5),
          handleActionShortcut: vi.fn(() => false),
        });
        const handlers = createKeyboardHandlers(deps);

        handlers.handleCompositionStart();
        handlers.handleCompositionEnd();
        vi.advanceTimersByTime(5);

        const commitEnter = createKeyEvent('Enter', { isComposing: false, keyCode: 13 } as any);
        handlers.handleGlobalKeydown(commitEnter);
        handlers.handleKeydown(commitEnter);

        expect(commitEnter.preventDefault).not.toHaveBeenCalled();
        expect(deps.handleEnterKey).not.toHaveBeenCalled();
        expect(deps.handleActionShortcut).not.toHaveBeenCalled();

        vi.advanceTimersByTime(60);
        const submitEnter = createKeyEvent('Enter', { isComposing: false, keyCode: 13 } as any);
        handlers.handleKeydown(submitEnter);

        expect(deps.handleEnterKey).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    describe('Search Navigation (no active view)', () => {
      it('ArrowDown increments selectedIndex', () => {
        searchStores.selectedIndex = 0;
        const deps = createMockDeps({ getSearchResultsLength: vi.fn(() => 5) });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleKeydown(event);

        expect(searchStores.selectedIndex).toBe(1);
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('ArrowUp at first item wraps to last', () => {
        searchStores.selectedIndex = 0;
        const deps = createMockDeps({ getSearchResultsLength: vi.fn(() => 5) });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowUp');

        handleKeydown(event);

        expect(searchStores.selectedIndex).toBe(4);
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('gives query recall first use of ArrowUp from the first result', () => {
        searchStores.selectedIndex = 0;
        const navigateQueryHistory = vi.fn(() => true);
        const deps = createMockDeps({ navigateQueryHistory });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowUp');

        handleKeydown(event);

        expect(navigateQueryHistory).toHaveBeenCalledWith(-1, 0);
        expect(searchStores.selectedIndex).toBe(0);
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('ArrowDown at last item wraps to first', () => {
        searchStores.selectedIndex = 4;
        const deps = createMockDeps({ getSearchResultsLength: vi.fn(() => 5) });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleKeydown(event);

        expect(searchStores.selectedIndex).toBe(0);
      });

      it('ArrowDown does nothing when no results', () => {
        searchStores.selectedIndex = -1;
        const deps = createMockDeps({ getSearchResultsLength: vi.fn(() => 0) });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleKeydown(event);

        expect(searchStores.selectedIndex).toBe(-1);
      });

      it('Enter calls handleEnterKey when no active context', () => {
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => null),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(deps.handleEnterKey).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Enter submits context query when context active with non-empty query', () => {
        const deps = createMockDeps({
          getActiveContext: vi.fn(
            () => ({ provider: { id: 'google' }, query: 'rust lang' }) as any,
          ),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(contextModeService.activate).toHaveBeenCalledWith('google', 'rust lang');
        expect(deps.handleEnterKey).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Enter with chip active + empty query → does NOT call handleEnterKey or contextModeService.activate', () => {
        searchStores.selectedIndex = -1;
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'portal_1' }, query: '' }) as any),
          getSearchResultsLength: vi.fn(() => 1),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(deps.handleEnterKey).not.toHaveBeenCalled();
        expect(contextModeService.activate).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Enter with chip active + whitespace-only query → treated as empty, no activation', () => {
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'portal_1' }, query: '   ' }) as any),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(contextModeService.activate).not.toHaveBeenCalled();
        expect(deps.handleEnterKey).not.toHaveBeenCalled();
      });
    });

    describe('Compact idle mode', () => {
      it('recalls a cleared query with Up Arrow even after an old result selection', async () => {
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: { escapeInViewBehavior: 'go-back' },
        } as any);
        searchStores.selectedIndex = 2;
        const history = new QueryHistory({
          list: async () => ['22+5'],
          record: async () => true,
          delete: async () => true,
        });
        let query = '22+5';
        const deps = createMockDeps({
          isCompactIdle: () => true,
          getLocalSearchValue: () => query,
          setLocalSearchValue: (value) => {
            query = value;
          },
          recordQueryHistory: (value) => {
            void history.record(value);
          },
          navigateQueryHistory: (direction, selectedIndex) =>
            history.navigate(direction, query, selectedIndex, (value) => {
              query = value;
            }),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);

        handleKeydown(createKeyEvent('Escape'));
        expect(query).toBe('');
        handleKeydown(createKeyEvent('ArrowUp'));
        await vi.waitFor(() => expect(query).toBe('22+5'));
      });

      it('ArrowDown in compact idle calls onCompactExpand', () => {
        const onCompactExpand = vi.fn();
        const deps = createMockDeps({
          isCompactIdle: vi.fn(() => true),
          onCompactExpand,
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleKeydown(event);

        expect(onCompactExpand).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('ArrowUp in compact idle is swallowed without changing selectedIndex', () => {
        searchStores.selectedIndex = -1;
        const deps = createMockDeps({
          isCompactIdle: vi.fn(() => true),
          getSearchResultsLength: vi.fn(() => 5),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowUp');

        handleKeydown(event);

        expect(searchStores.selectedIndex).toBe(-1);
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Enter in compact idle is swallowed without calling handleEnterKey', () => {
        const deps = createMockDeps({
          isCompactIdle: vi.fn(() => true),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(deps.handleEnterKey).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('navigation keys work normally when isCompactIdle returns false', () => {
        searchStores.selectedIndex = 0;
        const deps = createMockDeps({
          isCompactIdle: vi.fn(() => false),
          getSearchResultsLength: vi.fn(() => 5),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('ArrowDown');

        handleKeydown(event);

        expect(searchStores.selectedIndex).toBe(1);
      });
    });

    describe('Escape behavior', () => {
      it('Escape hides launcher when no active view', async () => {
        const deps = createMockDeps();
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(hideWindow).toHaveBeenCalled();
        expect(resetLauncherState).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('records a non-empty root query before clearing it with Escape', () => {
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'go-back',
          },
        } as any);
        const recordQueryHistory = vi.fn();
        const deps = createMockDeps({
          getLocalSearchValue: vi.fn(() => '22+5'),
          recordQueryHistory,
        });
        const { handleKeydown } = createKeyboardHandlers(deps);

        handleKeydown(createKeyEvent('Escape'));

        expect(recordQueryHistory).toHaveBeenCalledWith('22+5');
        expect(deps.setLocalSearchValue).toHaveBeenCalledWith('');
      });

      it('Escape in view with empty search pops the view when escapeInViewBehavior is "go-back"', () => {
        viewManager.activeView = 'ext/View';
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'go-back',
          },
          search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
          shortcut: { modifier: 'Alt', key: 'Space' },
          appearance: {
            theme: 'system',
            launchView: 'default',
            windowWidth: 800,
            windowHeight: 600,
          },
          extensions: { enabled: {} },
          calculator: { refreshInterval: 6 },
        } as any);
        const deps = createMockDeps();
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);

        expect(extensionManager.goBack).toHaveBeenCalled();
        expect(deps.setLocalSearchValue).not.toHaveBeenCalled();
        expect(hideWindow).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Escape in view with non-empty search clears search first when escapeInViewBehavior is "go-back"', () => {
        viewManager.activeView = 'ext/View';
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'go-back',
          },
          search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
          shortcut: { modifier: 'Alt', key: 'Space' },
          appearance: {
            theme: 'system',
            launchView: 'default',
            windowWidth: 800,
            windowHeight: 600,
          },
          extensions: { enabled: {} },
          calculator: { refreshInterval: 6 },
        } as any);
        const deps = createMockDeps({
          getLocalSearchValue: vi.fn(() => 'foo'),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);

        expect(deps.setLocalSearchValue).toHaveBeenCalledWith('');
        expect(extensionManager.goBack).not.toHaveBeenCalled();
        expect(hideWindow).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Escape in view hides immediately and then delegates to resetLauncherState when escapeInViewBehavior is "hide-and-reset"', async () => {
        viewManager.activeView = 'ext/View';
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'hide-and-reset',
          },
          search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
          shortcut: { modifier: 'Alt', key: 'Space' },
          appearance: {
            theme: 'system',
            launchView: 'default',
            windowWidth: 800,
            windowHeight: 600,
          },
          extensions: { enabled: {} },
          calculator: { refreshInterval: 6 },
        } as any);
        const deps = createMockDeps();
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(hideWindow).toHaveBeenCalled();
        expect(resetLauncherState).toHaveBeenCalledTimes(1);
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Escape "hide-and-reset" calls resetLauncherState AFTER hideWindow resolves, not before', async () => {
        viewManager.activeView = 'ext/View';
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'hide-and-reset',
          },
          search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
          shortcut: { modifier: 'Alt', key: 'Space' },
          appearance: {
            theme: 'system',
            launchView: 'default',
            windowWidth: 800,
            windowHeight: 600,
          },
          extensions: { enabled: {} },
          calculator: { refreshInterval: 6 },
        } as any);

        // Make hideWindow resolve after a short delay so we can observe ordering.
        let hideResolved = false;
        vi.mocked(hideWindow).mockImplementationOnce(
          () =>
            new Promise<void>((r) => {
              setTimeout(() => {
                hideResolved = true;
                r();
              }, 10);
            }),
        );

        const deps = createMockDeps();
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);

        // Flush microtasks — resetLauncherState must NOT have run yet because
        // hideWindow hasn't resolved.
        await Promise.resolve();
        await Promise.resolve();
        expect(hideResolved).toBe(false);
        expect(resetLauncherState).not.toHaveBeenCalled();

        // Wait for the hide to resolve and the chained reset to run.
        await new Promise((r) => setTimeout(r, 30));
        expect(hideResolved).toBe(true);
        expect(resetLauncherState).toHaveBeenCalledTimes(1);
      });

      it('Escape "hide-and-reset" at root also delegates to resetLauncherState after hideWindow', async () => {
        viewManager.activeView = null;
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'hide-and-reset',
          },
          search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
          shortcut: { modifier: 'Alt', key: 'Space' },
          appearance: {
            theme: 'system',
            launchView: 'default',
            windowWidth: 800,
            windowHeight: 600,
          },
          extensions: { enabled: {} },
          calculator: { refreshInterval: 6 },
        } as any);
        const deps = createMockDeps();
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(hideWindow).toHaveBeenCalled();
        expect(resetLauncherState).toHaveBeenCalledTimes(1);
      });

      it('legacy close-window pops the view like go-back', async () => {
        viewManager.activeView = 'ext/View';
        vi.mocked(settingsService.getSettings).mockReturnValue({
          general: {
            startAtLogin: false,
            showDockIcon: true,
            escapeInViewBehavior: 'close-window',
          },
          search: { searchApplications: true, searchSystemPreferences: true, fuzzySearch: true },
          shortcut: { modifier: 'Alt', key: 'Space' },
          appearance: {
            theme: 'system',
            launchView: 'default',
            windowWidth: 800,
            windowHeight: 600,
          },
          extensions: { enabled: {} },
          calculator: { refreshInterval: 6 },
        } as any);
        const deps = createMockDeps();
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Escape');

        handleKeydown(event);
        expect(extensionManager.goBack).toHaveBeenCalledTimes(1);
        expect(hideWindow).not.toHaveBeenCalled();
        expect(resetLauncherState).not.toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });
    });

    describe('Backspace/Delete in view', () => {
      it('Backspace with empty input in view goes back', () => {
        viewManager.activeView = 'ext/View';
        const deps = createMockDeps({
          getSearchInput: vi.fn(() => ({ value: '', focus: vi.fn() }) as any),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleKeydown(event);

        expect(extensionManager.goBack).toHaveBeenCalled();
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Backspace with non-empty input in view does NOT go back', () => {
        viewManager.activeView = 'ext/View';
        const deps = createMockDeps({
          getSearchInput: vi.fn(() => ({ value: 'hello', focus: vi.fn() }) as any),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Backspace');

        handleKeydown(event);

        expect(extensionManager.goBack).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
      });
    });

    describe('Enter in active view', () => {
      it('Enter in view with context submits context query', () => {
        viewManager.activeView = 'ext/View';
        const deps = createMockDeps({
          getActiveContext: vi.fn(
            () => ({ provider: { id: 'test' }, query: 'search term' }) as any,
          ),
          getContextQuery: vi.fn(() => 'search term'),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(extensionManager.handleViewSubmit).toHaveBeenCalledWith('search term');
        expect(event.preventDefault).toHaveBeenCalled();
      });

      it('Enter in searchable view submits search value', () => {
        viewManager.activeView = 'ext/View';
        viewManager.activeViewSearchable = true;
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => null),
          getLocalSearchValue: vi.fn(() => 'query'),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(extensionManager.handleViewSubmit).toHaveBeenCalledWith('query');
        expect(deps.setLocalSearchValue).toHaveBeenCalledWith('');
        expect(event.preventDefault).toHaveBeenCalled();
      });

      // Built-in features (clipboard-history, snippets, store) own Enter via a
      // window-level keydown listener bound in viewActivated. They signal this
      // by setting activeViewPrimaryActionLabel ("Paste", "Show Details", etc).
      // The launcher must not preventDefault/stopPropagation in that case —
      // doing so blocks the bubble-phase window listener from ever firing.
      it('Enter in searchable view does NOT submit or stopPropagation when extension owns the primary action', () => {
        viewManager.activeView = 'clipboard-history/DefaultView';
        viewManager.activeViewSearchable = true;
        viewManager.activeViewPrimaryActionLabel = 'Paste';
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => null),
          getLocalSearchValue: vi.fn(() => 'foo'),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(extensionManager.handleViewSubmit).not.toHaveBeenCalled();
        expect(deps.setLocalSearchValue).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
      });

      it('Enter in searchable view with empty local search does NOT consume the event', () => {
        viewManager.activeView = 'clipboard-history/DefaultView';
        viewManager.activeViewSearchable = true;
        viewManager.activeViewPrimaryActionLabel = 'Paste';
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => null),
          getLocalSearchValue: vi.fn(() => ''),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(extensionManager.handleViewSubmit).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
      });

      it('Enter in active context with empty query does NOT consume the event', () => {
        viewManager.activeView = 'ext/View';
        const deps = createMockDeps({
          getActiveContext: vi.fn(() => ({ provider: { id: 'test' }, query: '' }) as any),
          getContextQuery: vi.fn(() => ''),
        });
        const { handleKeydown } = createKeyboardHandlers(deps);
        const event = createKeyEvent('Enter');

        handleKeydown(event);

        expect(extensionManager.handleViewSubmit).not.toHaveBeenCalled();
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(event.stopPropagation).not.toHaveBeenCalled();
      });
    });
  });

  describe('restoreSearchFocus', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('select mode does not steal focus back once a real modal input has claimed it by the time the frame fires', () => {
      // Regression for: opening "Assign Alias" from the action panel closed
      // the popup (scheduling this select-mode restore) before the alias
      // modal had set its own state — the modal's input then grabbed focus
      // via its own microtask, but this deferred restore used to steal it
      // right back on the next animation frame.
      const deps = createMockDeps();
      const searchInput = deps.getSearchInput() as any;
      const { restoreSearchFocus } = createKeyboardHandlers(deps);

      restoreSearchFocus({ select: true });

      // Simulate the alias/shortcut capture modal's own input grabbing focus
      // before the scheduled animation frame runs.
      (document as any)._activeElement = { tagName: 'INPUT', type: 'text' };

      vi.runAllTimers();

      expect(searchInput.focus).not.toHaveBeenCalled();

      (document as any)._activeElement = null;
    });

    it('does not focus search while the launcher window lacks focus', () => {
      const deps = createMockDeps();
      const searchInput = deps.getSearchInput() as any;
      const { restoreSearchFocus } = createKeyboardHandlers(deps);
      (document as any)._hasFocus = false;

      restoreSearchFocus({ select: true });
      restoreSearchFocus();
      vi.runAllTimers();

      expect(searchInput.focus).not.toHaveBeenCalled();
      (document as any)._hasFocus = true;
    });

    it('select mode restores focus to search when nothing else claimed it', () => {
      const deps = createMockDeps();
      const searchInput = deps.getSearchInput() as any;
      const { restoreSearchFocus } = createKeyboardHandlers(deps);

      restoreSearchFocus({ select: true });
      vi.runAllTimers();

      expect(searchInput.focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    it('non-select mode always restores focus, even if a modal input is still focused mid-outro-transition', () => {
      // AliasCapture/ShortcutCapture close via onsave/oncancel using the
      // plain (no-select) restore. Svelte keeps their out-transitioning
      // component (and its focused input, or the shortcut capture's
      // hasInputFocus flag) alive past this call's 80ms delay, so this path
      // must NOT bail out — it's a deliberate final close, not a race with
      // another modal opening.
      const deps = createMockDeps();
      const searchInput = deps.getSearchInput() as any;
      const { restoreSearchFocus } = createKeyboardHandlers(deps);

      restoreSearchFocus();

      (document as any)._activeElement = { tagName: 'INPUT', type: 'text' };

      vi.advanceTimersByTime(80);

      expect(searchInput.focus).toHaveBeenCalledWith({ preventScroll: true });

      (document as any)._activeElement = null;
    });
  });

  describe('maintainSearchFocus: where a stray click leaves the caret', () => {
    const realQuerySelector = document.querySelector;
    afterEach(() => {
      (document as any).querySelector = realQuerySelector;
      (document as any)._activeElement = null;
      vi.useRealTimers();
    });

    function clickOn(deps: KeyboardDeps) {
      const { maintainSearchFocus } = createKeyboardHandlers(deps);
      maintainSearchFocus({ target: { tagName: 'BUTTON', closest: () => null } } as never);
      vi.advanceTimersByTime(20);
    }

    it('falls back to the search query when no argument field is up', () => {
      vi.useFakeTimers();
      const deps = createMockDeps();
      clickOn(deps);
      expect((deps.getSearchInput() as any).focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    // Regression: pressing a result row blurs the chip, and a refused submit
    // leaves the chips standing. Focus went to the query behind them, so the
    // field the user was told to fill in was no longer the one they were in.
    it('hands it back to the field being edited while the chips are up', () => {
      vi.useFakeTimers();
      const deps = createMockDeps();
      const argField = { focus: vi.fn() };
      (document as any).querySelector = (sel: string) =>
        sel === '[data-arg-focus-target]' ? argField : null;

      clickOn(deps);

      expect(argField.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect((deps.getSearchInput() as any).focus).not.toHaveBeenCalled();
    });

    it('does not steal focus when the user has an active text selection', () => {
      vi.useFakeTimers();
      const deps = createMockDeps();
      const prevGetSelection = (document as any).getSelection;
      (document as any).getSelection = () => ({
        isCollapsed: false,
        toString: () => 'selected error',
      });
      try {
        clickOn(deps);
        expect((deps.getSearchInput() as any).focus).not.toHaveBeenCalled();
      } finally {
        (document as any).getSelection = prevGetSelection;
      }
    });
  });

  describe('Tab — AI chip default behavior', () => {
    const aiHint = {
      type: 'ai',
      provider: {
        id: 'agents:default',
        type: 'stream',
        display: { name: 'AI', icon: 'icon:ai-chat' },
        triggers: [],
      },
    } as any;

    it('Tab with empty search value and AI hint calls activate with empty string', () => {
      const deps = createMockDeps({
        getLocalSearchValue: vi.fn(() => ''),
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => null),
      });
      viewManager.activeView = null;
      (commandArgumentsService as any).active = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(contextModeService.activate).toHaveBeenCalledWith('agents:default', '');
      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('Tab with argument mode active does NOT call activate even with AI hint', () => {
      (commandArgumentsService as any).active = { commandId: 'cmd_some_command' };
      const deps = createMockDeps({
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => null),
      });
      viewManager.activeView = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(contextModeService.activate).not.toHaveBeenCalled();
    });

    it('Tab with active view does NOT call activate even with AI hint', () => {
      viewManager.activeView = 'some-ext/SomeView';
      const deps = createMockDeps({
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => null),
      });
      (commandArgumentsService as any).active = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(contextModeService.activate).not.toHaveBeenCalled();
    });

    it('Tab in compact idle asks AI rather than promoting the hidden selection', () => {
      // Regression: the collapsed launcher shows no list, but the top row was
      // still selected underneath — Tab entered its arguments instead.
      const deps = createMockDeps({
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => null),
        getSelectedItem: vi.fn(
          () =>
            ({
              object_id: 'cmd_org.asyar.demo_greet',
              type: 'command',
              hasArguments: true,
            }) as any,
        ),
        isCompactIdle: vi.fn(() => true),
      });
      viewManager.activeView = null;
      (commandArgumentsService as any).active = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(commandArgumentsService.enter).not.toHaveBeenCalled();
      expect(contextModeService.activate).toHaveBeenCalledWith('agents:default', '');
    });

    it('Tab promotes a command whose row declares arguments', () => {
      const deps = createMockDeps({
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => null),
        getSelectedItem: vi.fn(
          () =>
            ({
              object_id: 'cmd_org.asyar.demo_greet',
              type: 'command',
              hasArguments: true,
            }) as any,
        ),
      });
      viewManager.activeView = null;
      (commandArgumentsService as any).active = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(commandArgumentsService.enter).toHaveBeenCalledWith('cmd_org.asyar.demo_greet');
      expect(contextModeService.activate).not.toHaveBeenCalled();
      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('Tab leaves a command with nothing to fill to the AI hint', () => {
      // A dynamic command registered without an argument schema shows no
      // ghost chips. Tab used to be swallowed for it anyway, on the guess
      // that any dynamic-looking id might declare some, which quietly took
      // Ask AI away from the row.
      const deps = createMockDeps({
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => null),
        getSelectedItem: vi.fn(
          () =>
            ({
              object_id: 'cmd_org.asyar.scripts_dyn_abc',
              type: 'command',
              hasArguments: false,
            }) as any,
        ),
      });
      viewManager.activeView = null;
      (commandArgumentsService as any).active = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(commandArgumentsService.enter).not.toHaveBeenCalled();
      expect(contextModeService.activate).toHaveBeenCalledWith('agents:default', '');
    });

    it('Tab with already-committed activeContext does NOT call activate even with AI hint', () => {
      const deps = createMockDeps({
        getContextHint: vi.fn(() => aiHint),
        getActiveContext: vi.fn(() => ({ provider: { id: 'portal-google' }, query: '' }) as any),
      });
      viewManager.activeView = null;
      (commandArgumentsService as any).active = null;
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const event = createKeyEvent('Tab');

      handleGlobalKeydown(event);

      expect(contextModeService.activate).not.toHaveBeenCalled();
    });
  });

  describe('restoreSearchFocus', () => {
    it('focuses and selects input when select option is true', async () => {
      const input = {
        focus: vi.fn(),
        select: vi.fn(),
        value: 'hello',
      } as unknown as HTMLInputElement;
      const deps = createMockDeps({
        getSearchInput: () => input,
      });
      const { restoreSearchFocus } = createKeyboardHandlers(deps);

      restoreSearchFocus({ select: true });

      // requestAnimationFrame fires on next tick
      await new Promise((r) => requestAnimationFrame(r));

      expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(input.select).toHaveBeenCalled();
    });

    it('focuses without select when input value is empty', async () => {
      const input = {
        focus: vi.fn(),
        select: vi.fn(),
        value: '',
      } as unknown as HTMLInputElement;
      const deps = createMockDeps({
        getSearchInput: () => input,
      });
      const { restoreSearchFocus } = createKeyboardHandlers(deps);

      restoreSearchFocus({ select: true });

      await new Promise((r) => requestAnimationFrame(r));

      expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(input.select).not.toHaveBeenCalled();
    });

    it('does not steal modal focus on a disabled-input retry', async () => {
      const input = {
        disabled: true,
        focus: vi.fn(),
        select: vi.fn(),
        value: 'sdk',
      } as unknown as HTMLInputElement;
      const { restoreSearchFocus } = createKeyboardHandlers(
        createMockDeps({ getSearchInput: () => input }),
      );
      restoreSearchFocus({ select: true });
      await new Promise((r) => requestAnimationFrame(r));
      (document as any).activeElement = { tagName: 'INPUT', type: 'text' };
      input.disabled = false;
      await new Promise((r) => requestAnimationFrame(r));
      expect(input.focus).not.toHaveBeenCalled();
      (document as any).activeElement = null;
    });

    it('waits a frame if search input is still disabled when returning from a non-searchable view', async () => {
      const input = {
        disabled: true,
        focus: vi.fn(),
        select: vi.fn(),
        value: 'sdk',
      } as unknown as HTMLInputElement;
      const deps = createMockDeps({
        getSearchInput: () => input,
      });
      const { restoreSearchFocus } = createKeyboardHandlers(deps);

      restoreSearchFocus({ select: true });
      await new Promise((r) => requestAnimationFrame(r));
      expect(input.focus).not.toHaveBeenCalled();

      (input as any).disabled = false;
      await new Promise((r) => requestAnimationFrame(r));
      expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(input.select).toHaveBeenCalled();
    });
  });

  describe('preferencesPromptStore and root focus safety nets', () => {
    afterEach(() => {
      preferencesPromptStore.close();
      extensionIframeManager.hasInputFocus = false;
    });

    it('blocks Tab from activating AI context hint or argument mode while Required Preferences is active', () => {
      preferencesPromptStore.open({
        extensionId: 'org.asyar.sdk-playground',
        commandId: 'required-prefs-demo',
        commandObjectId: 'cmd_org.asyar.sdk-playground_required-prefs-demo',
        missing: [],
      });
      const deps = createMockDeps({
        getContextHint: () => ({
          type: 'ai',
          provider: { id: 'ai', type: 'stream', display: { name: 'AI', icon: '' } } as any,
        }),
        getSelectedItem: () => ({ object_id: 'cmd_x', type: 'command', hasArguments: true }) as any,
      });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);
      const tabEvent = createKeyEvent('Tab');
      handleGlobalKeydown(tabEvent);
      expect(tabEvent.preventDefault).not.toHaveBeenCalled();
    });

    it('clears extensionIframeManager.hasInputFocus on Escape back from view and handles root ArrowDown and Backspace on body', () => {
      viewManager.activeView = 'org.asyar.sdk-playground/DefaultView';
      extensionIframeManager.hasInputFocus = true;
      const input = {
        disabled: false,
        focus: vi.fn(),
        select: vi.fn(),
        value: 'hello',
      } as unknown as HTMLInputElement;
      let query = '';
      const setLocalSearchValue = vi.fn((v: string) => {
        query = v;
      });
      const deps = createMockDeps({
        getSearchInput: () => input,
        getLocalSearchValue: () => query,
        setLocalSearchValue,
        getSearchResultsLength: () => 3,
      });
      const { handleGlobalKeydown } = createKeyboardHandlers(deps);

      handleGlobalKeydown(createKeyEvent('Escape'));
      expect(mockExtensionManager.goBack).toHaveBeenCalled();
      expect(extensionIframeManager.hasInputFocus).toBe(false);

      viewManager.activeView = null;
      query = 'hello';
      (document as any)._activeElement = { tagName: 'BODY' };
      const down = createKeyEvent('ArrowDown');
      handleGlobalKeydown(down);
      expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(down.preventDefault).toHaveBeenCalled();

      const back = createKeyEvent('Backspace');
      handleGlobalKeydown(back);
      expect(setLocalSearchValue).toHaveBeenCalledWith('hell');
      expect(back.preventDefault).toHaveBeenCalled();
      (document as any)._activeElement = null;
    });
  });
});

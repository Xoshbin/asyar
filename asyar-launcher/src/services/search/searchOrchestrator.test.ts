import { describe, it, expect, vi, beforeEach } from 'vitest';
import { searchOrchestrator, invalidateTopItemsCache } from './searchOrchestrator.svelte';
import { isAppInitialized } from '../appInitState';
import extensionManager from '../extension/extensionManager.svelte';
import { viewManager } from '../extension/viewManager.svelte';
import { searchStores } from './stores/search.svelte';
import * as commands from '../../lib/ipc/commands';
import { isBuiltInFeature } from '../extension/extensionDiscovery';
import { actionService } from '../action/actionService.svelte';
import {
  searchBuiltinProviders,
  executeBuiltinSearchResult,
  getBuiltinRowActions,
} from './builtinSearchProviders';

// Mocking dependencies
vi.mock('../appInitState', () => ({
  isAppInitialized: vi.fn(),
  setAppInitialized: vi.fn(),
}));

vi.mock('../extension/viewManager.svelte', () => ({
  viewManager: {
    activeView: null,
    activeViewSearchable: false,
    init: vi.fn(),
    navigateToView: vi.fn(),
    goBack: vi.fn(),
    handleViewSearch: vi.fn(),
    handleViewSubmit: vi.fn(),
    getActiveView: () => null,
    isViewActive: () => false,
  },
}));

vi.mock('../extension/extensionManager.svelte', () => {
  return {
    __esModule: true,
    default: {
      searchAll: vi.fn(),
      navigateToView: vi.fn(),
      isExtensionEnabled: vi.fn(() => true),
    },
  };
});

vi.mock('./stores/search.svelte', () => {
  return {
    searchStores: {
      query: '',
      selectedIndex: -1,
      isLoading: false,
    },
  };
});

vi.mock('../log/logService', () => ({
  logService: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../lib/ipc/commands', () => ({
  mergedSearch: vi.fn(),
}));

vi.mock('../extension/extensionDiscovery', () => ({
  isBuiltInFeature: vi.fn(),
}));

vi.mock('../action/actionService.svelte', () => ({
  actionService: {
    executeExtensionAction: vi.fn().mockReturnValue(true),
  },
}));

vi.mock('./builtinSearchProviders', () => ({
  searchBuiltinProviders: vi.fn(),
  executeBuiltinSearchResult: vi.fn(),
  getBuiltinRowActions: vi.fn(() => []),
}));

describe('searchOrchestrator characterization tests', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    searchOrchestrator.items = [];
    viewManager.activeView = null;
    searchStores.isLoading = false;
    invalidateTopItemsCache();

    // Default mock behaviors
    vi.mocked(isAppInitialized).mockReturnValue(true);
    vi.mocked(extensionManager.searchAll).mockResolvedValue([]);
    vi.mocked(searchBuiltinProviders).mockResolvedValue([]);
    vi.mocked(executeBuiltinSearchResult).mockResolvedValue(true);
    vi.mocked(extensionManager.isExtensionEnabled).mockReturnValue(true);
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: [], aliasMatch: null });
  });

  it('publishes local results before debounced extension fan-out', async () => {
    vi.useFakeTimers();
    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      { extensionId: 'calculator', id: 'local', title: 'Local', score: 1 },
    ]);
    vi.mocked(commands.mergedSearch).mockImplementation(async (_query, rows) => ({
      results: rows.map((row: any) => ({
        objectId: row.objectId,
        name: row.name,
        type: 'command',
        score: row.score,
        tier: 0,
      })),
      aliasMatch: null,
    }));

    const pending = searchOrchestrator.handleSearch('second');
    await Promise.resolve();
    await Promise.resolve();

    expect(searchOrchestrator.items).toEqual([expect.objectContaining({ name: 'Local' })]);
    expect(extensionManager.searchAll).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(extensionManager.searchAll).toHaveBeenCalledWith('second');
    vi.useRealTimers();
  });

  it('returns empty and DOES NOT set loading states when app not initialized', async () => {
    vi.mocked(isAppInitialized).mockReturnValue(false);

    await searchOrchestrator.handleSearch('test');

    expect(searchOrchestrator.items).toEqual([]);
    expect(searchStores.isLoading).toBe(false);
  });

  it('returns empty when activeView is set', async () => {
    viewManager.activeView = 'some-extension/View';

    await searchOrchestrator.handleSearch('test');

    expect(searchOrchestrator.items).toEqual([]);
    expect(searchStores.isLoading).toBe(false);
  });

  it('combines Rust and extension results sorted by score', async () => {
    const rustResults = [
      { objectId: 'app_chrome', name: 'Chrome', type: 'application', score: 0.9 } as any,
      {
        objectId: 'ext_portals_Search_Google_0',
        name: 'Search Google',
        type: 'command',
        score: 0.8,
      } as any,
      { objectId: 'app_finder', name: 'Finder', type: 'application', score: 0.4 } as any,
    ];

    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: rustResults, aliasMatch: null });
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        title: 'Search Google',
        subtitle: 'Search...',
        score: 0.8,
        extensionId: 'portals',
        icon: '🔍',
      } as any,
    ]);

    await searchOrchestrator.handleSearch('test');

    const results = searchOrchestrator.items;
    expect(results).toHaveLength(3);
    expect(results[0].name).toBe('Chrome');
    expect(results[1].name).toBe('Search Google');
    expect(results[2].name).toBe('Finder');
  });

  it('maps extension results to SearchResult format', async () => {
    const extResults = [
      { title: 'Test Ext', subtitle: 'Sub', score: 0.8, extensionId: 'test-id', icon: '⭐' } as any,
    ];
    vi.mocked(extensionManager.searchAll).mockResolvedValue(extResults);
    vi.mocked(commands.mergedSearch).mockImplementation(async (query, extensions) => {
      const results = extensions.map(
        (e: any) =>
          ({
            objectId: `ext_${e.extensionId}_${e.name.replace(/\s+/g, '_')}_0`,
            name: e.name,
            type: 'command',
            category: 'extension',
            description: e.description,
            icon: e.icon,
            score: e.score,
          }) as any,
      );
      return { results, aliasMatch: null };
    });

    await searchOrchestrator.handleSearch('test');

    const results = searchOrchestrator.items;
    const mapped = results.find((r) => r.name === 'Test Ext');
    expect(mapped).toBeDefined();
  });

  it('empty query returns usage-sorted results without suggestion backfill', async () => {
    const items = [
      { objectId: '1', name: 'App 1', score: 0.9 } as any,
      { objectId: '2', name: 'App 2', score: 0.8 } as any,
    ];
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: items, aliasMatch: null });

    await searchOrchestrator.handleSearch('');

    expect(commands.mergedSearch).toHaveBeenCalledTimes(1);
    expect(commands.mergedSearch).toHaveBeenCalledWith('', [], 10);
    const results = searchOrchestrator.items;
    expect(results).toHaveLength(2);
    expect(results.every((r: any) => r.score !== -1.0)).toBe(true);
  });

  it('non-empty query calls mergedSearch with correct arguments', async () => {
    const searchResults = Array.from({ length: 10 }, (_, i) => ({
      objectId: `s${i}`,
      name: `Result ${i}`,
      score: 0.9 - i * 0.1,
    })) as any[];

    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      { title: 'Ext', score: 0.5, extensionId: 'e1' } as any,
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: searchResults,
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('x');

    expect(commands.mergedSearch).toHaveBeenCalledWith(
      'x',
      [expect.objectContaining({ name: 'Ext', score: 0.5, extensionId: 'e1' })],
      10,
    );

    const results = searchOrchestrator.items;
    expect(results).toHaveLength(10);
  });

  it('adds a "search only in" row after the commands of the extension the query names', async () => {
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [
        {
          objectId: 'c1',
          name: 'Caffeinate',
          type: 'command',
          extensionId: 'org.asyar.coffee',
          score: 0.5,
          tier: 4,
        },
        {
          objectId: 'c2',
          name: 'Decaffeinate',
          type: 'command',
          extensionId: 'org.asyar.coffee',
          score: 0.5,
          tier: 4,
        },
        { objectId: 'f1', name: 'coffee.png', type: 'file', score: 0.1, tier: 5 },
      ] as any[],
      aliasMatch: null,
      scopeHint: { extensionId: 'org.asyar.coffee', extensionName: 'Coffee' },
    });

    await searchOrchestrator.handleSearch('coffee');

    expect(searchOrchestrator.items.map((r) => r.objectId)).toEqual([
      'c1',
      'c2',
      'scope_hint_org.asyar.coffee',
      'f1',
    ]);
    const hintRow = searchOrchestrator.items[2];
    (hintRow.action as () => void)();
    expect(searchStores.query).toBe('@Coffee ');
  });

  it('adds no extra row when the search response carries no scope hint', async () => {
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [
        {
          objectId: 'c1',
          name: 'Caffeinate',
          type: 'command',
          extensionId: 'org.asyar.coffee',
          score: 0.5,
          tier: 4,
        },
      ] as any[],
      aliasMatch: null,
    });
    await searchOrchestrator.handleSearch('coffee');
    expect(searchOrchestrator.items.map((r) => r.objectId)).toEqual(['c1']);
  });

  it('handles search errors gracefully', async () => {
    vi.mocked(commands.mergedSearch).mockRejectedValue(new Error('search failed'));

    await searchOrchestrator.handleSearch('test');

    expect(searchOrchestrator.items).toEqual([]);
    expect(searchStores.isLoading).toBe(false);
  });

  it('refreshes silently without toggling isLoading when silent option is passed', async () => {
    const refreshed = [{ objectId: 'app_1', name: 'Discord', isRunning: true } as any];
    let resolveSearch!: (value: any) => void;
    vi.mocked(commands.mergedSearch).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSearch = resolve;
      }),
    );

    const pending = searchOrchestrator.handleSearch('', { silent: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(searchStores.isLoading).toBe(false);

    resolveSearch({ results: refreshed, aliasMatch: null });
    await pending;

    expect(searchStores.isLoading).toBe(false);
    expect(searchOrchestrator.items).toEqual(refreshed);
  });

  it('does not publish intermediate local-only results during silent refresh for multi-char queries', async () => {
    const initialItems = [
      { objectId: 'ext_1', name: 'Ext Hit' },
      { objectId: 'cmd_1', name: 'Cmd' },
    ] as any[];
    searchOrchestrator.items = initialItems;

    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      { extensionId: 'calculator', id: 'cmd_1', title: 'Cmd', score: 0.8 },
    ]);
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      { id: 'ext_1', title: 'Ext Hit', extensionId: 'ext', score: 0.9 } as any,
    ]);

    let resolveSearch!: (value: any) => void;
    vi.mocked(commands.mergedSearch).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSearch = resolve;
      }),
    );

    const pending = searchOrchestrator.handleSearch('git', { silent: true });
    await Promise.resolve();
    await Promise.resolve();

    // During silent reveal refresh, existing rows (including extension hits) stay intact
    // until the single full mergedSearch call resolves.
    expect(searchOrchestrator.items).toEqual(initialItems);
    expect(commands.mergedSearch).toHaveBeenCalledTimes(1);
    expect(commands.mergedSearch).toHaveBeenCalledWith(
      'git',
      expect.arrayContaining([
        expect.objectContaining({ objectId: 'ext_1', category: 'extension' }),
        expect.objectContaining({ objectId: 'cmd_1', category: 'builtin' }),
      ]),
      10,
      true,
    );

    resolveSearch({ results: initialItems, aliasMatch: null });
    await pending;
    expect(searchOrchestrator.items).toEqual(initialItems);
  });

  it('sets isSearchLoading to true during search and false after', async () => {
    let resolveSearch: (value: any) => void;
    const searchPromise = new Promise((resolve) => {
      resolveSearch = resolve;
    });
    vi.mocked(commands.mergedSearch).mockReturnValue(searchPromise as Promise<any>);

    const handleSearchPromise = searchOrchestrator.handleSearch('test');

    expect(searchStores.isLoading).toBe(true);

    resolveSearch!({ results: [], aliasMatch: null });
    await handleSearchPromise;

    expect(searchStores.isLoading).toBe(false);
  });

  it('empty_query_search_populates_cache', async () => {
    const topItems = [{ objectId: '1', name: 'App 1', score: 0.9 } as any];
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: topItems, aliasMatch: null });

    await searchOrchestrator.handleSearch('');
    expect(commands.mergedSearch).toHaveBeenCalledWith('', [], 10);
    expect(commands.mergedSearch).toHaveBeenCalledTimes(1);
  });

  it('second_search_uses_cached_top_items_without_extra_work', async () => {
    const topItems = [{ objectId: '1', name: 'App 1', score: 0.9 } as any];
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: topItems, aliasMatch: null });

    await searchOrchestrator.handleSearch(''); // Seeds cache

    vi.clearAllMocks();
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: [], aliasMatch: null });

    await searchOrchestrator.handleSearch('x');
    expect(commands.mergedSearch).toHaveBeenCalledTimes(1);
    expect(commands.mergedSearch).toHaveBeenCalledWith('x', [], 10);
  });

  it('priority is preserved for built-in provider rows', async () => {
    vi.mocked(isBuiltInFeature).mockReturnValue(true);
    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      { extensionId: 'calculator', id: 'calc:0', title: '42', score: 1.0, priority: 'top' },
    ]);

    await searchOrchestrator.handleSearch('6 * 7');

    const callArgs = vi.mocked(commands.mergedSearch).mock.calls.at(-1)!;
    const externalResults: any[] = callArgs[1];
    expect(externalResults).toEqual(
      expect.arrayContaining([expect.objectContaining({ priority: 'top' })]),
    );
  });

  it('priority is stripped for third-party extension results', async () => {
    vi.mocked(isBuiltInFeature).mockReturnValue(false);
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        extensionId: 'evil-app-pin',
        title: 'Always pin me',
        score: 0.9,
        priority: 'top',
        type: 'result',
        action: () => {},
      } as any,
    ]);

    await searchOrchestrator.handleSearch('something');

    const callArgs = vi.mocked(commands.mergedSearch).mock.calls.at(-1)!;
    const externalResults: any[] = callArgs[1];
    expect(externalResults[0].priority).toBeUndefined();
  });

  it('does not inject cmd_agents_ask row even when stream provider is registered and results are non-empty', async () => {
    // After the always-on AI chip change, the AI hint chip lives in the bottom bar
    // (always visible) rather than as an injected search result row.
    // The orchestrator must NOT inject the synthetic cmd_agents_ask row
    // regardless of whether the hint is present.
    const searchResults = [{ objectId: 'r1', name: 'Result 1', score: 0.96 }] as any;
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: searchResults,
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('settings');

    const results = searchOrchestrator.items;
    const injectedRow = results.find((r: any) => r.objectId === 'cmd_agents_ask');
    expect(injectedRow).toBeUndefined();
  });

  it('tryExecuteResultAction dispatches the action for a result carrying actionId', async () => {
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        title: 'Toggle Thing',
        subtitle: 'Sub',
        score: 0.8,
        extensionId: 'my-ext',
        actionId: 'toggle',
        actionPayload: { id: 42 },
      } as any,
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: [], aliasMatch: null });

    await searchOrchestrator.handleSearch('toggle');

    const objectId = 'ext_my-ext_Toggle_Thing_0';
    const handled = searchOrchestrator.tryExecuteResultAction(objectId);

    expect(handled).toBe(true);
    expect(vi.mocked(actionService.executeExtensionAction)).toHaveBeenCalledWith(
      'my-ext',
      'toggle',
      { id: 42 },
    );
  });

  it('tryExecuteResultAction returns false for an unknown objectId and does not dispatch', async () => {
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        title: 'Toggle Thing',
        subtitle: 'Sub',
        score: 0.8,
        extensionId: 'my-ext',
        actionId: 'toggle',
        actionPayload: { id: 42 },
      } as any,
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: [], aliasMatch: null });

    await searchOrchestrator.handleSearch('toggle');

    const handled = searchOrchestrator.tryExecuteResultAction('cmd_some_normal_command');

    expect(handled).toBe(false);
    expect(vi.mocked(actionService.executeExtensionAction)).not.toHaveBeenCalled();
  });

  it('tryExecuteResultAction does not retain stale entries from a previous search', async () => {
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        title: 'Toggle Thing',
        subtitle: 'Sub',
        score: 0.8,
        extensionId: 'my-ext',
        actionId: 'toggle',
        actionPayload: { id: 42 },
      } as any,
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({ results: [], aliasMatch: null });

    await searchOrchestrator.handleSearch('toggle');
    const objectId = 'ext_my-ext_Toggle_Thing_0';
    expect(searchOrchestrator.tryExecuteResultAction(objectId)).toBe(true);

    // A second search with no actionId results must wipe the side-map.
    vi.mocked(extensionManager.searchAll).mockResolvedValue([]);
    await searchOrchestrator.handleSearch('other');

    expect(searchOrchestrator.tryExecuteResultAction(objectId)).toBe(false);
  });

  it('preserves the provider row id as the result objectId', async () => {
    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      {
        id: 'cmd_window-management_layout_custom-123',
        title: 'Videocall',
        subtitle: 'Top-center layout',
        score: 0.8,
        extensionId: 'window-management',
      },
    ]);

    let passedExternalResults: any[] = [];
    vi.mocked(commands.mergedSearch).mockImplementation(async (_query, external) => {
      passedExternalResults = external;
      return { results: [], aliasMatch: null };
    });

    await searchOrchestrator.handleSearch('Videocall');

    expect(passedExternalResults).toHaveLength(1);
    expect(passedExternalResults[0].objectId).toBe('cmd_window-management_layout_custom-123');
  });

  it('executes built-in rows through their provider with typed id and payload', async () => {
    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      {
        id: 'calc_result_1',
        title: '42',
        subtitle: '6 * 7',
        score: 1.0,
        extensionId: 'calculator',
        actionPayload: { copyValue: '42' },
      },
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [
        {
          objectId: 'calc_result_1',
          name: '42',
          type: 'command',
          score: 1.0,
        } as any,
      ],
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('6 * 7');

    // Executed via tryExecuteResultAction
    const handled = searchOrchestrator.tryExecuteResultAction('calc_result_1');
    expect(handled).toBe(true);
    expect(executeBuiltinSearchResult).toHaveBeenCalledWith('calculator', 'calc_result_1', {
      copyValue: '42',
    });

    // Also attached to result for direct invocation
    expect(searchOrchestrator.items[0].action).toBeDefined();
    expect(typeof searchOrchestrator.items[0].action).toBe('function');
  });
  it('attaches provider row actions built from the row payload', async () => {
    const action = { id: 'calculator:copy-color-hex', label: 'Copy as HEX', execute: vi.fn() };
    vi.mocked(getBuiltinRowActions).mockReturnValueOnce([action]);
    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      {
        id: 'calc_result_0',
        title: 'rgb(1, 2, 3)',
        extensionId: 'calculator',
        actionPayload: { colorFormats: ['#010203'] },
      },
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [{ objectId: 'calc_result_0', name: 'rgb(1, 2, 3)', type: 'command' } as any],
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('#010203');

    expect(getBuiltinRowActions).toHaveBeenCalledWith('calculator', 'calc_result_0', {
      colorFormats: ['#010203'],
    });
    expect(searchOrchestrator.items[0].rowActions).toEqual([action]);
  });

  it('carries a built-in row primary action label onto its result', async () => {
    vi.mocked(searchBuiltinProviders).mockResolvedValue([
      {
        id: 'calc_result_0',
        title: '42',
        extensionId: 'calculator',
        primaryActionLabel: 'Copy',
      },
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [{ objectId: 'calc_result_0', name: '42', type: 'command' } as any],
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('6 * 7');

    expect(searchOrchestrator.items[0].primaryActionLabel).toBe('Copy');
  });

  it('executes worker action before the aggregated navigation callback', async () => {
    const navigate = vi.fn();
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        id: 'row',
        title: 'Row',
        extensionId: 'worker',
        actionId: 'open',
        actionPayload: 7,
        action: navigate,
      } as any,
    ]);
    await searchOrchestrator.handleSearch('row');
    expect(searchOrchestrator.tryExecuteResultAction('row')).toBe(true);
    expect(actionService.executeExtensionAction).toHaveBeenCalledWith('worker', 'open', 7);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps published actions while pending and ignores stale search mappings', async () => {
    const old = vi.fn();
    const fresh = vi.fn();
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      { id: 'row', title: 'Row', action: old } as any,
    ]);
    await searchOrchestrator.handleSearch('initial');
    let resolveStale!: (rows: any[]) => void;
    vi.mocked(extensionManager.searchAll).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve;
      }),
    );
    const stale = searchOrchestrator.handleSearch('stale');
    await new Promise((resolve) => setTimeout(resolve, 100));
    searchOrchestrator.tryExecuteResultAction('row');
    expect(old).toHaveBeenCalledOnce();
    vi.mocked(extensionManager.searchAll).mockResolvedValueOnce([
      { id: 'row', title: 'Row', action: fresh } as any,
    ]);
    await searchOrchestrator.handleSearch('fresh');
    resolveStale([{ id: 'row', title: 'Row', action: old }]);
    await stale;
    searchOrchestrator.tryExecuteResultAction('row');
    expect(fresh).toHaveBeenCalledOnce();
    expect(old).toHaveBeenCalledOnce();
  });

  it('preserves priority "top" for org.asyar.url-opener Tier 2 results', async () => {
    vi.mocked(isBuiltInFeature).mockReturnValue(false);
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        id: 'url_opener_open',
        extensionId: 'org.asyar.url-opener',
        title: 'Open in Browser',
        subtitle: 'https://github.com',
        score: 1.0,
        priority: 'top',
        type: 'result',
        action: () => {},
      } as any,
    ]);

    await searchOrchestrator.handleSearch('github.com');

    const callArgs = vi.mocked(commands.mergedSearch).mock.calls.at(-1)!;
    const externalResults: any[] = callArgs[1];
    expect(externalResults[0].priority).toBe('top');
  });

  it('carries Tier 2 primaryActionLabel and actions as rowActions onto merged results', async () => {
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        id: 'url_opener_open',
        extensionId: 'org.asyar.url-opener',
        title: 'Open in Browser',
        score: 1.0,
        primaryActionLabel: 'Open',
        actions: [
          {
            id: 'url-opener:copy-url',
            label: 'Copy URL',
            description: 'Copy URL to clipboard',
            icon: 'icon:copy',
            shortcut: 'Mod+Shift+C',
            actionId: 'copy-url',
            actionPayload: { url: 'https://github.com' },
          },
        ],
        type: 'result',
        action: () => {},
      } as any,
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [
        {
          objectId: 'url_opener_open',
          name: 'Open in Browser',
          type: 'command',
          extensionId: 'org.asyar.url-opener',
        } as any,
      ],
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('github.com');

    const item = searchOrchestrator.items[0];
    expect(item.primaryActionLabel).toBe('Open');
    expect(item.rowActions).toHaveLength(1);
    expect(item.rowActions![0]).toMatchObject({
      id: 'ext:org.asyar.url-opener:url-opener:copy-url',
      label: 'Copy URL',
      shortcut: 'Mod+Shift+C',
    });
    await item.rowActions![0].execute();
    expect(actionService.executeExtensionAction).toHaveBeenCalledWith(
      'org.asyar.url-opener',
      'copy-url',
      { url: 'https://github.com' },
    );
  });

  it('keeps metadata isolated by extensionId when two extensions share a result id', async () => {
    vi.mocked(extensionManager.searchAll).mockResolvedValue([
      {
        id: 'shared',
        extensionId: 'ext.a',
        title: 'Result A',
        score: 0.9,
        primaryActionLabel: 'Open A',
        actions: [{ id: 'settings', label: 'Action A', actionId: 'act-a' }],
        type: 'result',
        action: () => {},
      } as any,
      {
        id: 'shared',
        extensionId: 'ext.b',
        title: 'Result B',
        score: 0.8,
        primaryActionLabel: 'Open B',
        actions: [{ id: 'settings', label: 'Action B', actionId: 'act-b' }],
        type: 'result',
        action: () => {},
      } as any,
    ]);
    vi.mocked(commands.mergedSearch).mockResolvedValue({
      results: [
        { objectId: 'shared', name: 'Result A', type: 'command', extensionId: 'ext.a' } as any,
      ],
      aliasMatch: null,
    });

    await searchOrchestrator.handleSearch('shared');

    const item = searchOrchestrator.items[0];
    expect(item.primaryActionLabel).toBe('Open A');
    expect(item.rowActions).toHaveLength(1);
    expect(item.rowActions![0].id).toBe('ext:ext.a:settings');
    await item.rowActions![0].execute();
    expect(actionService.executeExtensionAction).toHaveBeenCalledWith('ext.a', 'act-a', undefined);
  });
});

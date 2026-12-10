import {
  searchBuiltinProviders,
  executeBuiltinSearchResult,
  getBuiltinRowActions,
  type BuiltinRowAction,
} from './builtinSearchProviders';
import { isAppInitialized } from '../appInitState';
import extensionManager from '../extension/extensionManager.svelte';
import { viewManager } from '../extension/viewManager.svelte';
import { searchStores } from './stores/search.svelte';
import { logService } from '../log/logService';
import type { SearchResult } from './interfaces/SearchResult';
import type { ExtensionResult } from 'asyar-sdk/contracts';
import { getCachedTopItems, setCachedTopItems, invalidateTopItemsCache } from './topItemsCache';
import { insertScopeHint } from './scopeHintRow';
import * as commands from '../../lib/ipc/commands';
import { toResolvedIcon } from '../../lib/icon';
import { dispatch } from '../extension/extensionDispatcher.svelte';
import { commandService } from '../extension/commandService.svelte';
import { isBuiltInFeature } from '../extension/extensionDiscovery';
import { contextModeService } from '../context/contextModeService.svelte';
import { actionService } from '../action/actionService.svelte';
import { invokeExtensionFileSearch } from '../extension/extensionFileSearchDispatch';
import { settingsService } from '../settings/settingsService.svelte';
import type { ManifestFileSearchProvider } from 'asyar-sdk/contracts';

export { invalidateTopItemsCache };
export const MIN_FILE_QUERY_CHARS = 3;

/**
 * First-party Tier 2 extensions that migrated from Tier 1 ambient search
 * interceptors and are permitted to use `priority: 'top'`.
 */
const TOP_PRIORITY_EXTENSION_IDS = new Set<string>(['org.asyar.url-opener']);

/**
 * Fire a predictive warm dispatch when the user highlights a Tier 2
 * command in search results. Causes the dispatcher to begin mounting a
 * dormant extension iframe (or do nothing if already ready) so that
 * activation-on-select feels instant. Safe to call with any item — it
 * only dispatches for `{ type: 'command', extensionId }` shapes.
 */
export function warmIfTier2(
  item: { type?: string; extensionId?: string; isBuiltIn?: boolean } | undefined,
): void {
  if (!item) return;
  if (item.type !== 'command' || !item.extensionId) return;
  // Tier 1 built-ins run in the host context — no iframe to warm. Ask the
  // registry rather than trusting `item.isBuiltIn`: search results come from
  // Rust, whose `SearchResult` has no such field, so that check was always
  // undefined and every built-in row warmed an iframe that never arrives.
  if (item.isBuiltIn || isBuiltInFeature(item.extensionId)) return;
  void dispatch({
    extensionId: item.extensionId,
    kind: 'predictiveWarm',
    payload: {},
    source: 'userHighlight',
    commandMode: 'view',
  });
}

class SearchOrchestratorClass {
  static readonly EXTENSION_DEBOUNCE_MS = 90;
  items = $state<SearchResult[]>([]);
  // Query that produced the current `items` — compact-launch expand gate reads
  // this to avoid flashing the previous query's results.
  lastCompletedQuery = $state<string | null>(null);
  // Monotonic token so a slow in-flight search can't overwrite newer results.
  #searchToken = 0;
  #remoteFileSearchController: AbortController | null = null;
  // Guard against double-firing the alias auto-execute when handleSearch is
  // called twice with the same `<alias> ` query. Cleared whenever the query
  // changes (including the empty string fired by searchStores.clearInput()).
  #lastAutoExecutedQuery: string | null = null;
  // Maps a search-result objectId to the worker-side action it should trigger
  // on Enter. Populated from ExtensionResult.actionId/actionPayload during each
  // search; consulted by searchResultMapper before the normal command lookup.
  #resultActions = new Map<
    string,
    { extensionId: string; actionId: string; actionPayload: unknown }
  >();
  // Maps a search-result objectId to its direct action execution handler (e.g. Calculator's copy-to-clipboard).
  // First-class platform primitives execute directly without temporary closure-stashing side-tables.
  #directActions = new Map<string, () => void | Promise<void>>();

  async handleSearch(query: string, options?: { silent?: boolean }): Promise<void> {
    if (!isAppInitialized() || viewManager.activeView) return;
    this.#remoteFileSearchController?.abort();
    this.#remoteFileSearchController = null;
    const token = ++this.#searchToken;
    const resultActions = new Map<
      string,
      { extensionId: string; actionId: string; actionPayload: unknown }
    >();
    const directActions = new Map<string, () => void | Promise<void>>();
    const primaryActionLabels = new Map<string, string>();
    const extensionRowActions = new Map<string, BuiltinRowAction[]>();
    extensionManager.cancelPendingSearchRequests?.();
    if (!options?.silent) searchStores.isLoading = true;
    logService.debug(`Starting combined search for query: "${query}"`);
    try {
      const builtinRows = await searchBuiltinProviders(query, (id) =>
        extensionManager.isExtensionEnabled(id),
      );
      if (token !== this.#searchToken) return;

      const builtinById = new Map(builtinRows.map((row) => [row.id, row]));

      const shouldDebounceExtensions = !options?.silent && query.trim().length > 1;
      let localResponse: Awaited<ReturnType<typeof commands.mergedSearch>> | null = null;
      if (shouldDebounceExtensions) {
        const localRows = builtinRows.map((row) => ({
          objectId: row.id,
          name: row.title,
          description: row.subtitle,
          type: 'command',
          score: row.score ?? 0.5,
          icon: row.icon,
          extensionId: row.extensionId,
          category: 'builtin',
          style: row.style,
          priority: row.priority,
        }));
        localResponse = await commands.mergedSearch(query, localRows, 10, false);
        if (token !== this.#searchToken) return;
        const localResults = localResponse.results as SearchResult[];
        for (const r of localResults) {
          const label = builtinById.get(r.objectId)?.primaryActionLabel;
          if (label) r.primaryActionLabel = label;
        }
        this.items = localResults;
        this.lastCompletedQuery = query;
        await new Promise((resolve) =>
          setTimeout(resolve, SearchOrchestratorClass.EXTENSION_DEBOUNCE_MS),
        );
        if (token !== this.#searchToken) return;
      }

      const resultsFromExtensions = await extensionManager.searchAll(query);
      if (token !== this.#searchToken) return;

      // Map extension results to serializable format for Rust
      const externalResults = resultsFromExtensions.map(
        (extRes: ExtensionResult & { extensionId?: string }, index: number) => {
          const objectId =
            extRes.id ||
            `ext_${extRes.extensionId || 'unknown'}_${extRes.title.replace(/\s+/g, '_')}_${index}`;
          if (extRes.actionId && extRes.extensionId) {
            resultActions.set(objectId, {
              extensionId: extRes.extensionId,
              actionId: extRes.actionId,
              actionPayload: extRes.actionPayload,
            });
          }
          // Direct, typed action execution path for platform primitives / built-ins
          if (typeof extRes.action === 'function') {
            directActions.set(objectId, extRes.action);
          }
          const ownerKey = `${extRes.extensionId ?? ''}:${objectId}`;
          if (extRes.primaryActionLabel) {
            primaryActionLabels.set(ownerKey, extRes.primaryActionLabel);
          }
          if (extRes.actions?.length && extRes.extensionId) {
            const ownerId = extRes.extensionId;
            extensionRowActions.set(
              ownerKey,
              extRes.actions.map((a) => ({
                id: `ext:${ownerId}:${a.id}`,
                label: a.label,
                description: a.description,
                icon: a.icon,
                shortcut: a.shortcut,
                execute: async () => {
                  actionService.executeExtensionAction(ownerId, a.actionId, a.actionPayload);
                },
              })),
            );
          }
          return {
            objectId,
            name: extRes.title,
            description: extRes.subtitle,
            type: 'command',
            score: extRes.score ?? 0.5,
            icon: extRes.icon,
            extensionId: extRes.extensionId,
            category: 'extension',
            style: extRes.style,
            priority:
              extRes.extensionId &&
              (isBuiltInFeature(extRes.extensionId) ||
                TOP_PRIORITY_EXTENSION_IDS.has(extRes.extensionId))
                ? extRes.priority
                : undefined,
          };
        },
      );

      externalResults.push(
        ...builtinRows.map((row) => ({
          objectId: row.id,
          name: row.title,
          description: row.subtitle,
          type: 'command',
          score: row.score ?? 0.5,
          icon: row.icon,
          extensionId: row.extensionId,
          category: 'builtin',
          style: row.style,
          priority: row.priority,
        })),
      );
      const resp =
        resultsFromExtensions.length === 0 &&
        localResponse &&
        Array.from(query.trim()).length < MIN_FILE_QUERY_CHARS
          ? localResponse
          : Array.from(query.trim()).length >= MIN_FILE_QUERY_CHARS
            ? await commands.mergedSearch(query, externalResults, 10, true)
            : await commands.mergedSearch(query, externalResults, 10);
      const combinedResults: SearchResult[] = resp.results as SearchResult[];
      const aliasMatch = resp.aliasMatch ?? null;
      if (token !== this.#searchToken) return;
      this.#resultActions = resultActions;
      this.#directActions = directActions;

      // Direct action execution path: attach direct action reference if present
      for (const r of combinedResults) {
        const builtin = builtinById.get(r.objectId);
        if (builtin) {
          if (builtin.primaryActionLabel) r.primaryActionLabel = builtin.primaryActionLabel;
          r.action = () =>
            executeBuiltinSearchResult(builtin.extensionId, builtin.id, builtin.actionPayload).then(
              () => {},
            );
          const rowActions = getBuiltinRowActions(
            builtin.extensionId,
            builtin.id,
            builtin.actionPayload,
          );
          if (rowActions.length > 0) r.rowActions = rowActions;
          continue;
        }
        const action = directActions.get(r.objectId);
        if (action) {
          (r as any).action = action;
        }
        const ownerKey = `${r.extensionId ?? ''}:${r.objectId}`;
        const extLabel = primaryActionLabels.get(ownerKey);
        if (extLabel) {
          r.primaryActionLabel = extLabel;
        }
        const extActions = extensionRowActions.get(ownerKey);
        if (extActions?.length) {
          r.rowActions = extActions;
        }
      }

      // Auto-execute branch: alias + trailing space on a command runs it
      // immediately and clears the search input. Guard against double-fire
      // when handleSearch runs twice for the same query.
      if (aliasMatch && aliasMatch.autoExecute && aliasMatch.itemType === 'command') {
        if (this.#lastAutoExecutedQuery !== query) {
          this.#lastAutoExecutedQuery = query;
          // If the aliased command needs a typed query (e.g. a portal with a
          // {query} placeholder), firing it now would resolve with an empty
          // value. Arm its context mode instead — same as pressing Tab — so
          // the user types the parameter before it runs (issue #433 follow-up).
          const provider = contextModeService.getProviderForCommand(aliasMatch.objectId);
          if (provider?.needsQuery) {
            searchStores.query = '';
            contextModeService.activate(provider.id, '');
          } else {
            void commandService.executeCommand(aliasMatch.objectId);
            searchStores.query = '';
          }
          this.items = [];
          this.lastCompletedQuery = '';
          if (token === this.#searchToken) searchStores.isLoading = false;
          return;
        }
      } else if (this.#lastAutoExecutedQuery !== null && this.#lastAutoExecutedQuery !== query) {
        // Query changed (e.g. user typed more, or input was cleared) — release the guard.
        this.#lastAutoExecutedQuery = null;
      }

      // Pin-to-top and disabled-application filtering are done in Rust
      // (merged_search/merged_search_with_aliases) — combinedResults already
      // reflects both.

      // Seed top items cache on empty query
      if (query.trim() === '' && getCachedTopItems() === null) {
        setCachedTopItems(combinedResults);
      }

      if (token !== this.#searchToken) return;
      this.items = insertScopeHint(combinedResults, resp.scopeHint);
      this.lastCompletedQuery = query;

      // Stream remote file search providers asynchronously without blocking frame 1
      if (Array.from(query.trim()).length >= MIN_FILE_QUERY_CHARS) {
        const remoteController = new AbortController();
        this.#remoteFileSearchController = remoteController;
        void this.#streamRemoteFileResults(query, token, remoteController.signal);
      }
    } catch (error) {
      logService.error(`Combined search failed: ${error}`);
      if (token !== this.#searchToken) return;
      this.#resultActions.clear();
      this.#directActions.clear();
      this.items = [];
      this.lastCompletedQuery = query;
    } finally {
      if (token === this.#searchToken) searchStores.isLoading = false;
    }
  }

  async #streamRemoteFileResults(query: string, token: number, signal: AbortSignal): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (signal.aborted || token !== this.#searchToken) return;

    const activeProviders = await this.#getActiveFileSearchProviders();
    if (signal.aborted || token !== this.#searchToken) return;
    if (activeProviders.length === 0) return;

    const queries = activeProviders.map(async ({ extensionId, provider }) => {
      try {
        const items = await invokeExtensionFileSearch(
          extensionId,
          provider.id,
          { query, limit: 5 },
          signal,
        );
        return { extensionId, provider, items };
      } catch (err) {
        if (!signal.aborted) {
          logService.debug(`Remote file search for ${extensionId}:${provider.id} failed: ${err}`);
        }
        return null;
      }
    });

    const settled = await Promise.all(queries);
    if (signal.aborted || token !== this.#searchToken) return;

    const remoteResults: SearchResult[] = [];
    for (const entry of settled) {
      if (!entry || entry.items.length === 0) continue;
      for (const item of entry.items) {
        const objectId = `file_remote_${entry.extensionId}_${entry.provider.id}_${item.id}`;
        remoteResults.push({
          objectId,
          name: item.title,
          description: item.container ?? entry.provider.name,
          type: 'file',
          icon: toResolvedIcon(item.icon ?? entry.provider.icon ?? 'icon:globe'),
          extensionId: entry.extensionId,
          category: 'extension',
          kindLabel: entry.provider.name,
          primaryActionLabel: item.url ? 'Open in Browser' : 'Open',
          score: 0.6,
          tier: 5,
          path: item.path,
          url: item.url,
        });
      }
    }

    if (remoteResults.length === 0) return;

    const existingIds = new Set(this.items.map((i) => i.objectId));
    const newItems = remoteResults.filter((r) => !existingIds.has(r.objectId));
    if (newItems.length > 0) {
      this.items = [...this.items, ...newItems];
    }
  }

  async #getActiveFileSearchProviders(): Promise<
    Array<{
      extensionId: string;
      provider: ManifestFileSearchProvider;
    }>
  > {
    const settings = settingsService.currentSettings.fileSearch;
    if (!settings?.enabled) return [];
    const providerStates = (settings as any).providerStates ?? {};
    const active: Array<{ extensionId: string; provider: ManifestFileSearchProvider }> = [];

    const allExtensions = (await extensionManager.getAllExtensionsWithState?.()) ?? [];
    const seenKeys = new Set<string>();
    for (const ext of allExtensions) {
      if (!ext.enabled) continue;
      const providers = (ext as any).fileSearchProviders as
        ManifestFileSearchProvider[] | undefined;
      if (!providers || providers.length === 0) continue;
      for (const prov of providers) {
        const key = `${ext.id}:${prov.id}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const isEnabled = providerStates[key] ?? prov.defaultEnabled ?? true;
        if (isEnabled) {
          active.push({ extensionId: ext.id, provider: prov });
        }
      }
    }
    return active;
  }

  /** Settles when the action started by the last `tryExecuteResultAction` call finishes. */
  lastResultActionSettled: Promise<void> = Promise.resolve();

  /**
   * If the highlighted search result carries a direct action (e.g. Calculator)
   * or a worker-side action (an ExtensionResult with actionId), execute/dispatch it
   * and return true. Returns false for any objectId that is not an action result —
   * the caller then falls through to the normal command activation path.
   */
  tryExecuteResultAction(objectId: string): boolean {
    this.lastResultActionSettled = Promise.resolve();
    const info = this.#resultActions.get(objectId);
    if (info) {
      actionService.executeExtensionAction(info.extensionId, info.actionId, info.actionPayload);
      return true;
    }
    const row = this.items.find((item) => item.objectId === objectId);
    if (typeof row?.action === 'function') {
      // Callers decide what to do afterwards (e.g. hide the launcher) only once
      // the action has finished — it may have navigated into a view.
      this.lastResultActionSettled = Promise.resolve(row.action()).then(
        () => {},
        () => {},
      );
      return true;
    }
    const directAction = this.#directActions.get(objectId);
    if (directAction) {
      try {
        void directAction();
      } catch (err) {
        logService.error(`Direct result action failed for ${objectId}: ${err}`);
      }
      return true;
    }
    return false;
  }
}

export const searchOrchestrator = new SearchOrchestratorClass();

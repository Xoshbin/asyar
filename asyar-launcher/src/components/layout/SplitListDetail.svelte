<script lang="ts">
  import type { Snippet } from 'svelte';
  import SplitView from '../list/SplitView.svelte';
  import EmptyState from '../feedback/EmptyState.svelte';
  import LoadingState from '../feedback/LoadingState.svelte';
  import { scrollSelectedIntoView, resetListScroll } from '../../lib/listScroll';
  import { t } from '../../services/i18n';

  let {
    items,
    selectedIndex = -1,
    leftWidth = 280,
    minLeftWidth = 200,
    maxLeftWidth = 600,
    ariaLabel = 'Items',
    isLoading = false,
    loadingMessage = 'Loading...',
    error = undefined,
    emptyMessage = 'No items found',
    listItem,
    detail,
  }: {
    items: any[];
    selectedIndex?: number;
    leftWidth?: number;
    minLeftWidth?: number;
    maxLeftWidth?: number;
    ariaLabel?: string;
    isLoading?: boolean;
    loadingMessage?: string;
    error?: string | null;
    emptyMessage?: string;
    listItem: Snippet<[item: any, index: number]>;
    detail: Snippet;
  } = $props();

  let listContainer = $state<HTMLDivElement>();

  $effect(() => {
    // Track items array so that whenever the list changes (filtering, search updates, deletions, refreshes),
    // the scroll position is updated to keep the selected item in view or reset to top.
    const _items = items;
    if (selectedIndex >= 0 && !isLoading && !error) {
      requestAnimationFrame(() => {
        if (listContainer) scrollSelectedIntoView(listContainer, selectedIndex);
      });
    } else if (listContainer && selectedIndex < 0) {
      requestAnimationFrame(() => {
        if (listContainer) resetListScroll(listContainer);
      });
    }
  });
</script>

<SplitView {leftWidth} {minLeftWidth} {maxLeftWidth}>
  {#snippet left()}
    <div
      bind:this={listContainer}
      class="list-panel custom-scrollbar shell-scroll-safe"
      role="listbox"
      aria-label={ariaLabel}
      tabindex="0"
    >
      {#if isLoading}
        <LoadingState message={loadingMessage} />
      {:else if error}
        <EmptyState message={t('common.error')} description={error} />
      {:else if items.length === 0}
        <EmptyState message={emptyMessage} />
      {:else}
        {#each items as item, index (item.id)}
          {@render listItem(item, index)}
        {/each}
      {/if}
    </div>
  {/snippet}

  {#snippet right()}
    <div class="detail-panel">
      {@render detail()}
    </div>
  {/snippet}
</SplitView>

<style>
  .list-panel {
    height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-3);
  }
  .list-panel:focus {
    outline: none;
  }

  /* The list scrolls under the glass footer; the detail stops above it. */
  .detail-panel {
    height: 100%;
    padding-bottom: var(--shell-safe-bottom);
    display: flex;
    flex-direction: column;
    overscroll-behavior: contain;
    overflow: hidden;
    position: relative;
  }
</style>

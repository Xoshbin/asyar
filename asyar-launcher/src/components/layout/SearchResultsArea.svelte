<script lang="ts">
  import ResultsList from '../list/ResultsList.svelte';
  import SectionedResultsList from '../list/SectionedResultsList.svelte';
  import EmptyState from '../feedback/EmptyState.svelte';
  import { ErrorState } from '../index';
  import { logService } from '../../services/log/logService';
  import { feedbackService } from '../../services/feedback/feedbackService.svelte';
  import { t } from '../../services/i18n';

  const SEARCH_FATAL_KINDS = new Set(['search_lock_poisoned', 'search_io_failure', 'search_other']);

  interface Props {
    items: any[];
    selectedIndex: number;
    isSearchLoading: boolean;
    localSearchValue: string;
    listContainer?: HTMLDivElement;
    onselect: (detail: { item: any }) => void;
    onopenactions: (index: number) => void;
    showSections?: boolean;
  }

  let {
    items,
    selectedIndex,
    isSearchLoading,
    localSearchValue,
    listContainer = $bindable(),
    onselect,
    onopenactions,
    showSections = false,
  }: Props = $props();

  function handleContextMenu(event: MouseEvent) {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLButtonElement>('button[data-index]');
    if (!row) return;

    const index = Number(row.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= items.length) return;
    event.preventDefault();
    onopenactions(index);
  }
</script>

<div class="flex flex-col" style="min-height: calc(100% - var(--shell-safe-bottom))">
  <!-- svelte-ignore a11y_no_static_element_interactions (Only the result buttons handle a context menu via delegation.) -->
  <div bind:this={listContainer} oncontextmenu={handleContextMenu}>
    {#if feedbackService.current && SEARCH_FATAL_KINDS.has(feedbackService.current.kind)}
      <ErrorState status={feedbackService.current} />
    {:else if items.length > 0}
      {#if showSections}
        <SectionedResultsList
          {items}
          {selectedIndex}
          onselect={(detail) => {
            const clickedIndex = items.findIndex(
              (item) => item.object_id === detail.item.object_id,
            );
            if (clickedIndex !== -1) {
              onselect({ item: detail.item });
            } else {
              logService.warn(
                `Clicked item not found in current results: ${detail.item?.object_id ?? 'Unknown'}`,
              );
            }
          }}
        />
      {:else}
        <ResultsList
          {items}
          {selectedIndex}
          onselect={(detail) => {
            const clickedIndex = items.findIndex(
              (item) => item.object_id === detail.item.object_id,
            );
            if (clickedIndex !== -1) {
              onselect({ item: detail.item });
            } else {
              logService.warn(
                `Clicked item not found in current results: ${detail.item?.object_id ?? 'Unknown'}`,
              );
            }
          }}
        />
      {/if}
    {:else if localSearchValue && !isSearchLoading}
      <EmptyState message={t('search.no_results')} />
    {/if}
  </div>
</div>

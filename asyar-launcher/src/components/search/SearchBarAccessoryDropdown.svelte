<script lang="ts">
  import Input from '../base/Input.svelte';
  import EmptyState from '../feedback/EmptyState.svelte';
  import { tick } from 'svelte';
  import KeyboardHint from '../base/KeyboardHint.svelte';
  import { toDisplayKeys } from '../../built-in-features/shortcuts/shortcutFormatter';
  import { searchBarAccessoryService } from '../../services/search/searchBarAccessoryService.svelte';
  import { t } from '../../services/i18n';
  import type { SearchBarAccessoryDropdownOption } from 'asyar-sdk/contracts';

  type Option = SearchBarAccessoryDropdownOption;

  /**
   * Reusable dropdown popover for launcher chrome surfaces.
   *
   * Public methods (call via `bind:this` ref):
   *   - `focus()`: focus the trigger button.
   *   - `openPopover()`: open the popover, highlight the current value,
   *     reset the filter input, and move focus to the filter input so its
   *     keydown events bubble up to the popover's keydown handler
   *     (preventing those keys from bubbling up to the launcher's global
   *     keyboard chain).
   *   - `togglePopover()`: open if closed, close if open. The shortcut
   *     binding (⌘P) uses this so a second press dismisses the popover.
   *
   * Keyboard behavior:
   *   - Trigger button: Enter / Space / ArrowDown opens the popover.
   *   - Popover: focus lands on the filter input. Type to filter
   *     options (case-insensitive substring match on title).
   *     ArrowUp/Down wrap-navigate the filtered list, Enter selects,
   *     Escape closes + refocuses trigger, Tab closes (focus moves out).
   *   - All popover navigation keys stop propagation so the launcher's
   *     global handlers don't double-handle them.
   *   - Tab is intentionally NOT trapped. Pressing Tab closes the popover
   *     and lets focus move to the next focusable element naturally.
   *
   * `onclose` fires on every `open → closed` transition (Escape,
   * selection, click-outside). It does not fire on idempotent opens or
   * repeat closes.
   */
  let {
    options,
    value,
    buttonTitle,
    onChange,
    onclose,
  }: {
    options: Option[];
    value: string;
    buttonTitle?: string;
    onChange: (value: string) => void;
    onclose?: () => void;
  } = $props();

  let open = $state(false);
  let buttonRef = $state<HTMLButtonElement | null>(null);
  let popoverRef = $state<HTMLDivElement | null>(null);
  let filterInputRef = $state<HTMLInputElement | null>(null);
  let highlightedIndex = $state(0);
  let filterQuery = $state('');
  let submenuPath = $state<string[]>([]);

  function findLeaf(options: Option[], value: string): Option | undefined {
    for (const option of options) {
      if (option.children?.length) {
        const leaf = findLeaf(option.children, value);
        if (leaf) return leaf;
      } else if (option.value === value) return option;
    }
    return undefined;
  }

  let currentTitle = $derived(
    buttonTitle || findLeaf(options, value)?.title || options[0]?.title || '',
  );

  let activeSubmenu = $derived.by(() => {
    let siblings = options;
    let parent: Option | undefined;
    for (const value of submenuPath) {
      parent = siblings.find((option) => option.value === value && option.children?.length);
      if (!parent) return null;
      siblings = parent.children!;
    }
    return parent ?? null;
  });

  $effect(() => {
    if (submenuPath.length && !activeSubmenu) submenuPath = [];
  });

  let activeOptions = $derived(activeSubmenu?.children ?? options);

  let filteredOptions = $derived(
    filterQuery.trim() === ''
      ? activeOptions
      : activeOptions.filter((o) =>
          o.title.toLowerCase().includes(filterQuery.trim().toLowerCase()),
        ),
  );

  // Re-clamp highlightedIndex and reset/adjust scroll position whenever the filtered list changes
  $effect(() => {
    const len = filteredOptions.length;
    const _query = filterQuery;
    if (len === 0) {
      highlightedIndex = 0;
      return;
    }
    if (highlightedIndex >= len) {
      highlightedIndex = len - 1;
    } else if (highlightedIndex < 0) {
      highlightedIndex = 0;
    }
    if (open && popoverRef) {
      requestAnimationFrame(() => {
        if (popoverRef) {
          if (highlightedIndex === 0) {
            popoverRef.scrollTop = 0;
          } else {
            const optEl = popoverRef.querySelector<HTMLElement>(
              `[data-index="${highlightedIndex}"]`,
            );
            optEl?.scrollIntoView({ block: 'nearest' });
          }
        }
      });
    }
  });

  export function focus(): void {
    buttonRef?.focus();
  }

  export async function openPopover(): Promise<void> {
    if (open) return;
    submenuPath = [];
    filterQuery = '';
    open = true;
    // Highlight the currently-selected option if it exists in the unfiltered
    // list, otherwise default to 0. After typing into the filter,
    // highlightedIndex re-clamps to the filtered range — see the $effect
    // above.
    highlightedIndex = Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );
    // Wait for the {#if open} branch to render, then move focus to the
    // filter input so keystrokes land there. The popover div's keydown
    // handler still receives Arrow/Enter/Escape/Tab via bubbling.
    await tick();
    filterInputRef?.focus();
  }

  export function togglePopover(): void {
    if (open) {
      closePopover();
      buttonRef?.focus();
    } else {
      void openPopover();
    }
  }

  function closePopover(): void {
    submenuPath = [];
    open = false;
    onclose?.();
  }

  function openSubmenu(parentOpt: Option): void {
    if (!parentOpt.children?.length) return;
    submenuPath = [...submenuPath, parentOpt.value];
    filterQuery = '';
    const selectedChildIdx = parentOpt.children.findIndex((c) =>
      c.selected !== undefined ? c.selected : c.value === value,
    );
    highlightedIndex = Math.max(0, selectedChildIdx);
    void tick().then(() => filterInputRef?.focus());
  }

  function goBackFromSubmenu(): void {
    const prevParentVal = activeSubmenu?.value;
    submenuPath = submenuPath.slice(0, -1);
    filterQuery = '';
    const parentIdx = prevParentVal ? activeOptions.findIndex((o) => o.value === prevParentVal) : 0;
    highlightedIndex = Math.max(0, parentIdx);
    void tick().then(() => filterInputRef?.focus());
  }

  function selectIndex(idx: number): void {
    const opt = filteredOptions[idx];
    if (!opt) return;
    if (opt.children && opt.children.length > 0) {
      openSubmenu(opt);
      return;
    }
    onChange(opt.value);
    closePopover();
  }

  function onButtonKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault();
      openPopover();
    }
  }

  function onPopoverKeydown(e: KeyboardEvent) {
    if (e.isComposing) {
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (activeSubmenu) {
        goBackFromSubmenu();
        return;
      }
      closePopover();
      buttonRef?.focus();
    } else if (
      (e.key === 'Backspace' || e.key === 'ArrowLeft') &&
      activeSubmenu &&
      filterQuery === ''
    ) {
      e.preventDefault();
      e.stopPropagation();
      goBackFromSubmenu();
    } else if (e.key === 'ArrowRight' && filterQuery === '') {
      const opt = filteredOptions[highlightedIndex];
      if (opt?.children?.length) {
        e.preventDefault();
        e.stopPropagation();
        openSubmenu(opt);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredOptions.length === 0) return;
      highlightedIndex = (highlightedIndex + 1) % filteredOptions.length;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredOptions.length === 0) return;
      highlightedIndex = (highlightedIndex - 1 + filteredOptions.length) % filteredOptions.length;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredOptions.length === 0) return;
      selectIndex(highlightedIndex);
    } else if (e.key === 'Tab') {
      // Close on Tab so focus can leave the popover cleanly. Don't
      // preventDefault — let the browser move focus to the next focusable.
      closePopover();
    }
  }

  function onWindowMousedown(e: MouseEvent) {
    if (!open) return;
    const target = e.target as Node | null;
    if (target && !buttonRef?.contains(target) && !popoverRef?.contains(target)) {
      closePopover();
    }
  }

  $effect(() => {
    if (!open) return;
    window.addEventListener('mousedown', onWindowMousedown);
    return () => window.removeEventListener('mousedown', onWindowMousedown);
  });

  // Mirror local `open` into the service so the launcher's global keydown
  // chain can bail out for navigation keys while the popover is up. The
  // launcher registers its window-level keydown listener with
  // { capture: true } at page mount; per the DOM spec, capture-phase
  // listeners on the same target fire in registration order, so a popover-
  // owned capture listener registered later can't beat it. Tracking popover
  // state on the singleton lets `handleGlobalKeydown` early-return for
  // Escape/Arrow/Enter/Tab while open, leaving the popover div's bubble-
  // phase `onPopoverKeydown` to handle those keys.
  $effect(() => {
    searchBarAccessoryService.popoverOpen = open;
    return () => {
      searchBarAccessoryService.popoverOpen = false;
    };
  });
</script>

<div class="accessory-wrap">
  <button
    bind:this={buttonRef}
    type="button"
    class="accessory-button"
    class:open
    onclick={togglePopover}
    onkeydown={onButtonKeydown}
    aria-haspopup="listbox"
    aria-expanded={open}
  >
    <span class="accessory-title">{currentTitle}</span>
    <svg
      class="accessory-chevron"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <polyline points="2,3.5 5,6.5 8,3.5" />
    </svg>
  </button>
  <KeyboardHint keys={toDisplayKeys('Mod+P')} />

  {#if open}
    <div
      bind:this={popoverRef}
      class="accessory-popover custom-scrollbar"
      role="listbox"
      tabindex="-1"
      onkeydown={onPopoverKeydown}
    >
      <div class="accessory-filter-row">
        <Input
          textIntent="exact"
          bind:ref={filterInputRef}
          bind:value={filterQuery}
          type="text"
          class="accessory-filter-input"
          placeholder={t('search_accessory.filter_placeholder')}
          aria-label={t('search_accessory.filter_aria')}
          aria-autocomplete="list"
          autocomplete="off"
        />
      </div>
      {#if activeSubmenu}
        <button
          type="button"
          class="accessory-submenu-back"
          onclick={goBackFromSubmenu}
          aria-label={t('search_accessory.back')}
        >
          <span class="accessory-back-arrow" aria-hidden="true">←</span>
          <span class="accessory-submenu-title">{activeSubmenu.title}</span>
        </button>
      {/if}
      {#if filteredOptions.length === 0}
        <EmptyState compact message={t('search.no_matches')} />
      {:else}
        {#each filteredOptions as opt, i}
          {@const isOptSelected =
            opt.selected !== undefined
              ? opt.selected
              : !opt.children?.length && opt.value === value}
          <button
            type="button"
            class="accessory-option"
            data-index={i}
            class:highlighted={i === highlightedIndex}
            class:selected={isOptSelected}
            role="option"
            aria-selected={isOptSelected}
            onclick={() => selectIndex(i)}
            onmouseenter={() => (highlightedIndex = i)}
          >
            <span class="accessory-check">
              {#if isOptSelected}
                <svg
                  viewBox="0 0 10 8"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M1 4L3.8 7L9 1" />
                </svg>
              {/if}
            </span>
            <span class="accessory-option-label">{opt.title}</span>
            {#if opt.subtitle}
              <span class="accessory-option-subtitle">{opt.subtitle}</span>
            {/if}
            {#if opt.children && opt.children.length > 0}
              <span class="accessory-submenu-chevron" aria-hidden="true">›</span>
            {/if}
          </button>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .accessory-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
  }
  .accessory-button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-3);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    border: var(--border-width-thin) solid var(--border-color);
    border-radius: var(--radius-sm);
    font-family: var(--font-ui);
    font-size: var(--font-size-sm);
    cursor: default;
    transition:
      background var(--transition-normal),
      box-shadow var(--transition-normal);
  }
  .accessory-button:hover {
    background: var(--bg-hover);
  }
  .accessory-button:focus-visible {
    box-shadow: var(--shadow-focus);
    outline: none;
  }
  .accessory-button.open {
    background: var(--bg-selected);
  }
  .accessory-title {
    font-weight: var(--font-weight-medium);
    color: var(--text-primary);
    max-width: var(--accessory-title-max-width);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .accessory-chevron {
    width: var(--size-xs);
    height: var(--size-xs);
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .accessory-popover {
    position: absolute;
    top: calc(100% + var(--space-2));
    right: 0;
    min-width: var(--accessory-popover-min-width);
    max-height: var(--accessory-popover-max-height);
    overflow-y: auto;
    background: var(--bg-popup);
    border: var(--border-width-thin) solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-popup);
    padding: var(--space-1);
    z-index: var(--z-floating);
  }

  .accessory-filter-row {
    padding: var(--space-2) var(--space-2) var(--space-1);
    border-bottom: var(--border-width-thin) solid var(--separator);
    margin-bottom: var(--space-1);
  }

  :global(.accessory-filter-input) {
    width: 100%;
    background: transparent;
    color: var(--text-primary);
    border: none;
    outline: none;
    padding: var(--space-1) var(--space-2);
    font-size: var(--font-size-sm);
    font-family: var(--font-ui);
  }

  :global(.accessory-filter-input)::placeholder {
    color: var(--text-tertiary);
  }

  .accessory-submenu-back {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) var(--space-3);
    margin-bottom: var(--space-1);
    background: transparent;
    border: none;
    border-bottom: var(--border-width-thin) solid var(--separator);
    border-radius: var(--radius-xs);
    color: var(--text-secondary);
    font-family: var(--font-ui);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    text-align: left;
    cursor: default;
    transition: background var(--transition-fast);
  }
  .accessory-submenu-back:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .accessory-back-arrow {
    color: var(--text-secondary);
    flex-shrink: 0;
  }
  .accessory-submenu-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .accessory-option {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-2) var(--space-3);
    background: transparent;
    border: none;
    border-radius: var(--radius-xs);
    color: var(--text-primary);
    text-align: left;
    cursor: default;
    transition: background var(--transition-fast);
    font-family: var(--font-ui);
    font-size: var(--font-size-sm);
  }
  .accessory-option.highlighted,
  .accessory-option:hover {
    background: var(--bg-hover);
  }
  .accessory-option.selected {
    color: var(--accent-primary);
  }
  .accessory-option-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .accessory-option-subtitle {
    color: var(--text-tertiary);
    font-size: var(--font-size-xs);
    flex-shrink: 0;
    max-width: var(--accessory-subtitle-max-width);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .accessory-submenu-chevron {
    color: var(--text-tertiary);
    font-size: var(--font-size-sm);
    flex-shrink: 0;
  }
  .accessory-check {
    width: var(--size-xs);
    height: var(--size-xs);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--accent-primary);
    flex-shrink: 0;
  }
  .accessory-check svg {
    width: var(--space-4);
    height: var(--space-3);
  }
</style>

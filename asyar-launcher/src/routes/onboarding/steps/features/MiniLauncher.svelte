<script lang="ts">
  import { Icon, LauncherListRow } from '../../../../components';
  import { formatActionShortcutText } from '../../../../built-in-features/shortcuts/shortcutFormatter';

  const actionsShortcut = formatActionShortcutText('Mod+K');

  export interface MiniRow {
    icon: string;
    title: string;
    subtitle?: string;
    accessory?: string;
  }

  let {
    query,
    rows,
    actionLabel = 'Open',
  }: { query: string; rows: MiniRow[]; actionLabel?: string } = $props();
</script>

<div class="mini-launcher" aria-hidden="true">
  <div class="mini-launcher__search">
    <Icon name="search" size={14} />
    <span class="mini-launcher__query">{query}<span class="mini-launcher__caret"></span></span>
    <span class="mini-launcher__esc">Esc</span>
  </div>
  {#if rows.length}
    <div class="mini-launcher__list">
      {#each rows as row, i (row.title)}
        <LauncherListRow
          selected={i === 0}
          icon={row.icon}
          title={row.title}
          subtitle={row.subtitle}
          accessory={row.accessory}
        />
      {/each}
    </div>
    <div class="mini-launcher__footer">
      <span class="mini-launcher__footer-brand">
        <img src="/app-icon.png" alt="" class="mini-launcher__footer-logo" />
      </span>
      <span class="mini-launcher__footer-actions">
        <span class="mini-launcher__hint"><span>{actionLabel}</span><kbd>↵</kbd></span>
        <span class="mini-launcher__divider"></span>
        <span class="mini-launcher__hint"><span>Actions</span><kbd>{actionsShortcut}</kbd></span>
      </span>
    </div>
  {/if}
</div>

<style>
  .mini-launcher {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-xl);
    background: var(--bg-primary);
    box-shadow: var(--shadow-launcher-popup);
    overflow: hidden;
  }
  .mini-launcher__search {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    color: var(--text-tertiary);
    font-size: var(--font-size-md);
  }
  .mini-launcher__query {
    flex: 1;
    min-width: 0;
    color: var(--text-primary);
  }
  .mini-launcher__esc {
    font-size: var(--font-size-2xs);
    color: var(--text-tertiary);
    padding: 0 var(--space-1);
    border: 1px solid var(--separator);
    border-radius: var(--radius-xs);
  }
  .mini-launcher__caret {
    display: inline-block;
    width: 1px;
    height: 1em;
    margin-left: var(--space-1);
    vertical-align: text-bottom;
    background: var(--asyar-brand);
    animation: mini-caret 1s steps(1) infinite;
  }
  .mini-launcher__list {
    padding: var(--space-1);
    border-top: 1px solid var(--separator);
    animation: mini-rows var(--dur-quick) var(--ease-emerge) both;
  }
  .mini-launcher__footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-2) var(--space-3);
    border-top: 1px solid var(--separator);
    background: var(--bg-secondary);
    font-size: var(--font-size-xs);
    color: var(--text-secondary);
  }
  .mini-launcher__footer-logo {
    width: 14px;
    height: 14px;
    border-radius: var(--radius-xs);
  }
  .mini-launcher__footer-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .mini-launcher__hint {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
  }
  .mini-launcher__hint kbd {
    font-family: inherit;
    font-size: var(--font-size-2xs);
    padding: 0 var(--space-1);
    border-radius: var(--radius-xs);
    background: var(--bg-tertiary);
    border: 1px solid var(--kbd-border);
    color: var(--text-primary);
  }
  .mini-launcher__divider {
    width: 1px;
    height: 12px;
    background: var(--separator);
  }
  @keyframes mini-caret {
    50% {
      opacity: 0;
    }
  }
  @keyframes mini-rows {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
  }
</style>

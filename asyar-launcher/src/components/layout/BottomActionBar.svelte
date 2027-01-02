<script lang="ts">
  import {
    actionService,
    type ApplicationAction,
  } from '../../services/action/actionService.svelte';
  import { invokeAction } from '../../services/action/invokeAction';
  import type { SearchResult } from '../../services/search/interfaces/SearchResult';
  import { viewManager } from '../../services/extension/viewManager.svelte';
  import extensionManager from '../../services/extension/extensionManager.svelte';
  import { preferencesPromptStore } from '../../services/extension/preferencesPromptStore.svelte';
  import { feedbackService } from '../../services/feedback/feedbackService.svelte';
  import PrimaryActionDisplay from './PrimaryActionDisplay.svelte';
  import BottomBarButton from './BottomBarButton.svelte';
  import FeedbackBar from './FeedbackBar.svelte';
  import StatusDot from '../base/StatusDot.svelte';
  import InformationPanel from './InformationPanel.svelte';
  import ShowMoreBarHuds from './ShowMoreBarHuds.svelte';
  import { t } from '../../services/i18n';
  import { toDisplayKeys } from '../../built-in-features/shortcuts/shortcutFormatter';
  import { appUpdateState } from '../../services/update/appUpdateStore.svelte';
  import { permissionConsentService } from '../../services/extension/permissionConsentService.svelte';
  import { appRelaunch, showSettingsWindow } from '../../lib/ipc/commands';

  let {
    selectedItem = null,
    isActionListOpen = false,
    isCompactIdle = false,
    argumentValidationError = null,
    onactionListToggled,
    onactionListClosed,
    onexpand,
  }: {
    selectedItem?: SearchResult | null;
    isActionListOpen: boolean;
    isCompactIdle?: boolean;
    /**
     * Chip-row input the user has entered wrongly. Transient UI state rather
     * than a published diagnostic, so it renders in the feedback slot without
     * going through feedbackService — nothing here is worth keeping in
     * history, and it clears itself as soon as the value parses.
     */
    argumentValidationError?: string | null;
    onactionListToggled: () => void;
    onactionListClosed: () => void;
    onexpand?: () => void;
  } = $props();

  let availableActions = $derived(actionService.filteredActions);

  let enrichedActionsInternal = $derived(
    availableActions.map((action) => ({
      ...action,
      displayCategory:
        action.category ??
        (action.extensionId
          ? (extensionManager.getManifestById(action.extensionId)?.name ?? action.extensionId)
          : null) ??
        'Actions',
    })),
  );

  // Inside an extension view (or required-preferences prompt) the bottom-left
  // shows the active extension; diagnostics take precedence when present.
  let activeViewManifest = $derived.by(() => {
    const promptExtId = preferencesPromptStore.active?.extensionId;
    if (promptExtId) {
      return extensionManager.getManifestById(promptExtId) ?? null;
    }
    const view = viewManager.activeView;
    if (!view) return null;
    const extensionId = view.split('/')[0];
    return extensionManager.getManifestById(extensionId) ?? null;
  });
  let hasFeedback = $derived(feedbackService.current !== null);
  let feedbackTone = $derived.by(() => {
    const severity = feedbackService.current?.severity;
    if (severity === 'error' || severity === 'fatal') return 'danger';
    return severity === 'warning' || severity === 'success' ? severity : null;
  });

  export function getEnrichedActions() {
    return enrichedActionsInternal;
  }

  // Legacy compat functions for LauncherController
  export function toggleActionList() {
    onactionListToggled();
  }
  export function closeActionList() {
    if (isActionListOpen) onactionListClosed();
  }
  export function isOpen(): boolean {
    return isActionListOpen;
  }

  let isUpdateReady = $derived(appUpdateState.phase === 'ready');
  let readyVersion = $derived(appUpdateState.pendingVersion);
  let permissionReviewId = $derived(permissionConsentService.needsReview[0] ?? null);
  let permissionReviewName = $derived(
    permissionReviewId
      ? (extensionManager.getManifestById(permissionReviewId)?.name ?? permissionReviewId)
      : '',
  );

  let viewPrimaryAction = $derived<ApplicationAction | null>(
    actionService.activeViewPrimaryAction ?? null,
  );
  let effectiveViewLabel = $derived(
    viewPrimaryAction?.label ?? viewManager.activeViewPrimaryActionLabel,
  );
  let effectiveViewShortcut = $derived(
    viewPrimaryAction
      ? (viewPrimaryAction.shortcut ?? null)
      : viewManager.activeViewPrimaryActionLabel
        ? 'Enter'
        : null,
  );
  let effectiveViewDisabled = $derived(Boolean(viewPrimaryAction?.disabled));

  function handlePrimaryActionClick() {
    if (!viewPrimaryAction || viewPrimaryAction.disabled) return;
    void invokeAction(viewPrimaryAction, { reportSuccess: false });
  }

  async function handleRestart() {
    await appRelaunch();
  }

  function handlePermissionReview() {
    if (permissionReviewId) {
      void showSettingsWindow('extensions', permissionReviewId);
    }
  }

  function handleActionClick() {
    onactionListToggled();
  }
</script>

<!--
  Both bars are always mounted at fixed positions — compact↔expanded never
  changes DOM layout. macOS: bottom bar is cropped away by NSWindow in compact.
  Non-macOS: hidden via CSS since the window really shrinks.
-->
<div
  class="fixed bottom-0 left-0 right-0 flex items-center justify-between px-4 bottom-action-bar"
  class:is-compact={isCompactIdle}
  style="height: var(--shell-footer-h); z-index: var(--z-footer);"
>
  <div class="flex-1 min-w-0 flex items-center gap-3">
    {#if argumentValidationError}
      <!-- Takes the slot while the user is mid-entry: what they just typed is
           more immediate than anything already sitting there. -->
      <div class="arg-validation action-capsule status-capsule" data-tone="danger" role="status">
        <StatusDot color="danger" />
        {#if argumentValidationError.startsWith('Required  ')}
          <!-- Prefix matches missingArgumentNotice exactly; change together. -->
          <span class="arg-validation-text"
            ><strong>Required</strong>{argumentValidationError.slice('Required'.length)}</span
          >
        {:else}
          <span class="arg-validation-text">{argumentValidationError}</span>
        {/if}
      </div>
    {:else if hasFeedback}
      <div class="action-capsule status-capsule" data-tone={feedbackTone}>
        <FeedbackBar />
      </div>
    {:else if activeViewManifest}
      <div class="action-capsule status-capsule">
        <InformationPanel {activeViewManifest} />
      </div>
    {/if}
  </div>

  <div class="flex items-center gap-3 flex-shrink-0">
    {#if permissionReviewId}
      <button
        type="button"
        class="update-ready-pill"
        onclick={handlePermissionReview}
        title={t('settings.extensions.review_permissions')}
        aria-label={`${permissionReviewName}: ${t('settings.extensions.review_permissions')}`}
      >
        <StatusDot color="danger" size={6} />
        <span class="update-ready-text permission-review-text"
          >{permissionReviewName}: {t('settings.extensions.permissions_need_review')}</span
        >
      </button>
      <span aria-hidden="true" class="bottom-bar-separator"></span>
    {/if}

    {#if isUpdateReady}
      <button
        type="button"
        class="update-ready-pill"
        onclick={handleRestart}
        title={t('settings.about.restart_now')}
        aria-label={readyVersion
          ? `Update ${readyVersion} ready. Click to restart.`
          : 'Update ready. Click to restart.'}
      >
        <StatusDot color="info" size={6} />
        <span class="update-ready-text"
          >{readyVersion ? `Update ${readyVersion} ready` : 'Update ready'}</span
        >
      </button>
      <span aria-hidden="true" class="bottom-bar-separator capsule-separator"></span>
    {/if}

    <div class="action-capsule">
      <PrimaryActionDisplay
        selectedItem={viewManager.activeView || effectiveViewLabel ? null : selectedItem}
        activeViewLabel={effectiveViewLabel}
        activeViewShortcut={effectiveViewShortcut}
        disabled={effectiveViewDisabled}
        onclick={viewPrimaryAction ? handlePrimaryActionClick : undefined}
      />

      {#if (viewManager.activeView || effectiveViewLabel ? null : selectedItem) || effectiveViewLabel}
        <span aria-hidden="true" class="bottom-bar-separator capsule-separator"></span>
      {/if}

      <BottomBarButton
        label={t('actions.title')}
        keyHint={toDisplayKeys('Mod+K')}
        onclick={handleActionClick}
        ariaHaspopup="true"
        ariaExpanded={isActionListOpen}
      />
    </div>
  </div>
</div>

<!--
  Sits at the compact seam (top: --shell-header-h) inside the
  always-480px page. On macOS the window crops the pinned webview, so this
  bar occupies the bottom 40px of the compact window; its visibility toggle
  rides the same paint the presentation-gated resize commits with (see
  compactSyncService.applyLauncherHeight), keeping the transition atomic.
  Non-macOS: the window really shrinks, same geometry applies.
-->
<div
  class="fixed left-0 right-0 flex items-center justify-between gap-3 px-4 show-more-bar"
  class:is-visible={isCompactIdle}
  style="top: var(--shell-header-h); height: var(--shell-footer-h); z-index: var(--z-footer);"
>
  <ShowMoreBarHuds />
  <div class="flex items-center gap-3">
    {#if permissionReviewId}
      <button
        type="button"
        class="update-ready-pill"
        onclick={handlePermissionReview}
        title={t('settings.extensions.review_permissions')}
        aria-label={`${permissionReviewName}: ${t('settings.extensions.review_permissions')}`}
      >
        <StatusDot color="danger" size={6} />
        <span class="update-ready-text permission-review-text"
          >{permissionReviewName}: {t('settings.extensions.permissions_need_review')}</span
        >
      </button>
      <span aria-hidden="true" class="bottom-bar-separator"></span>
    {/if}

    {#if isUpdateReady}
      <button
        type="button"
        class="update-ready-pill"
        onclick={handleRestart}
        title={t('settings.about.restart_now')}
        aria-label={readyVersion
          ? `Update ${readyVersion} ready. Click to restart.`
          : 'Update ready. Click to restart.'}
      >
        <StatusDot color="info" size={6} />
        <span class="update-ready-text"
          >{readyVersion ? `Update ${readyVersion} ready` : 'Update ready'}</span
        >
      </button>
      <span aria-hidden="true" class="bottom-bar-separator capsule-separator"></span>
    {/if}
    <div class="action-capsule">
      <BottomBarButton label={t('common.show_more')} keyHint="↓" onclick={() => onexpand?.()} />
    </div>
  </div>
</div>

<style>
  /* Classic footer: no fill of its own, the launcher is one sheet of glass at
     Window opacity, compact or expanded. The hairline marks the footer. */
  .bottom-action-bar,
  .show-more-bar {
    border-top: 1px solid var(--separator);
  }

  /* Glass footer (Appearance setting): no strip; the actions float in glass
     capsules while the list scrolls under a blur that fades in toward the bottom. */
  :global(html[data-footer-style='glass']) .bottom-action-bar,
  :global(html[data-footer-style='glass']) .show-more-bar {
    border-top: none;
  }
  :global(html[data-footer-style='glass']) .bottom-action-bar::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    mask-image: linear-gradient(to bottom, transparent, black 60%);
    pointer-events: none;
  }
  :global(html[data-footer-style='glass']) .action-capsule {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    height: calc(var(--shell-footer-h) - var(--space-3));
    padding: 0 var(--space-2) 0 var(--space-4);
    border-radius: var(--radius-full);
    background: var(--footer-glass-bg);
    border: 1px solid var(--popup-border-color);
    box-shadow: inset 0 1px 0 var(--rim-light);
    backdrop-filter: blur(60px) saturate(140%);
    -webkit-backdrop-filter: blur(60px) saturate(140%);
  }
  :global(html[data-footer-style='glass']) .capsule-separator {
    display: none;
  }
  .action-capsule {
    display: contents;
  }

  :global(html[data-footer-style='glass']) .status-capsule {
    min-width: 0;
    max-width: 100%;
    padding: 0 var(--space-2) 0 var(--space-3);
    color: var(--text-primary);
  }
  :global(html[data-footer-style='glass']) .status-capsule :global(.feedback) {
    color: var(--text-primary);
  }
  :global(html[data-footer-style='glass']) .status-capsule[data-tone='danger'] {
    border-color: color-mix(in srgb, var(--accent-danger) 40%, transparent);
  }
  :global(html[data-footer-style='glass']) .status-capsule[data-tone='warning'] {
    border-color: color-mix(in srgb, var(--accent-warning) 40%, transparent);
  }
  :global(html[data-footer-style='glass']) .status-capsule[data-tone='success'] {
    border-color: color-mix(in srgb, var(--accent-success) 40%, transparent);
  }
  :global(html[data-footer-style='glass']) .update-ready-pill {
    backdrop-filter: blur(60px) saturate(140%);
    -webkit-backdrop-filter: blur(60px) saturate(140%);
  }

  /* Linux WebKitGTK doesn't blur reliably; use a solid pill surface like .launcher-popup. */
  :global(html[data-platform='linux'][data-footer-style='glass']) .bottom-action-bar::before {
    display: none;
  }
  :global(html[data-platform='linux'][data-footer-style='glass']) .action-capsule,
  :global(html[data-platform='linux'][data-footer-style='glass']) .update-ready-pill {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
  :global(html[data-platform='linux'][data-footer-style='glass']) .update-ready-pill {
    background: color-mix(in srgb, var(--accent-primary) 16%, var(--bg-popup));
  }

  :global(html:not([data-platform='macos'])) .bottom-action-bar.is-compact {
    display: none;
  }
  .show-more-bar {
    visibility: hidden;
  }
  .show-more-bar.is-visible {
    visibility: visible;
  }

  /* Sits in the feedback slot but carries its own tinted pill: this is the
     user's own input to fix, not a diagnostic about the app. */
  .arg-validation {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--accent-danger) 12%, transparent);
    color: var(--accent-danger);
    font-size: var(--font-size-xs);
  }
  /* pre, not nowrap: same single line, but the double space after the bold
     Required label survives collapsing. */
  .arg-validation-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: pre;
  }

  /* Thin vertical divider between primary action and Actions cluster. */
  .bottom-bar-separator {
    display: inline-block;
    width: 2px;
    height: 11px;
    border-radius: var(--radius-full);
    background-color: var(--separator);
    flex-shrink: 0;
  }

  .update-ready-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
    color: var(--accent-primary);
    border: none;
    font-family: var(--font-ui);
    font-size: var(--font-size-xs);
    font-weight: 500;
    cursor: default;
    transition:
      background-color var(--transition-fast),
      opacity var(--transition-fast);
  }

  .update-ready-pill:hover {
    background: color-mix(in srgb, var(--accent-primary) 20%, transparent);
  }

  .update-ready-pill:focus-visible {
    outline: none;
    box-shadow: var(--shadow-focus);
  }

  .update-ready-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .permission-review-text {
    max-width: 220px;
  }
</style>

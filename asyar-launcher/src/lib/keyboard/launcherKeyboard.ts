import { t } from '../../services/i18n';
import { tick } from 'svelte';
import * as commands from '../../lib/ipc/commands';
import { viewManager } from '../../services/extension/viewManager.svelte';
import extensionManager from '../../services/extension/extensionManager.svelte';
import { extensionIframeManager } from '../../services/extension/extensionIframeManager.svelte';
import { shortcutStore } from '../../built-in-features/shortcuts/shortcutStore.svelte';
import { searchStores } from '../../services/search/stores/search.svelte';
import {
  contextModeService,
  contextActivationId,
} from '../../services/context/contextModeService.svelte';
import { settingsService } from '../../services/settings/settingsService.svelte';
import { isBuiltInFeature } from '../../services/extension/extensionDiscovery';
import type { ActiveContext, ContextHint } from '../../services/context/contextModeService.svelte';
import { logService } from '../../services/log/logService';
import { feedbackService } from '../../services/feedback/feedbackService.svelte';
import { isAnyModalOpen } from '../../components/base/Modal.logic';
import { commandArgumentsService } from '../../services/search/commandArguments';
import { searchBarAccessoryService } from '../../services/search/searchBarAccessoryService.svelte';
import { resetLauncherState } from '../launcher/launcherReset';
import { resolveEscapeBehavior } from './escapeBehavior';
import type { MappedSearchItem } from '../../services/search/types/MappedSearchItem';
import { quickLookPath } from '../ipc/fileSearchCommands';
import { openerService } from '../../services/opener/openerService';
import { actionService } from '../../services/action/actionService.svelte';
import { preferencesPromptStore } from '../../services/extension/preferencesPromptStore.svelte';
import { createImeCompositionGuard } from './ime';

/** Minimal contract the global ⌘P handler needs from the accessory dropdown. */
export interface AccessoryRefHandle {
  focus: () => void;
  openPopover: () => void;
  togglePopover: () => void;
}

export interface KeyboardDeps {
  getSearchInput: () => HTMLInputElement | null;
  getLocalSearchValue: () => string;
  setLocalSearchValue: (v: string) => void; // must also call searchStores.query = v;
  getContextQuery: () => string;
  setContextQuery: (v: string) => void;
  getContextHint: () => ContextHint | null;
  getActiveContext: () => ActiveContext | null;
  getSearchResultsLength: () => number;
  /** The currently selected search item (if any). Needed so Tab can enter
   *  command argument mode when the selection is a command with arguments. */
  getSelectedItem?: () => MappedSearchItem | null;
  getBottomBar: () =>
    { isOpen(): boolean; closeActionList(): void; toggleActionList(): void } | undefined;
  /** Returns the searchbar accessory dropdown's ref when one is rendered.
   *  Used by the global ⌘P handler to open the popover from anywhere in
   *  the launcher window. Returns null when no accessory is currently
   *  mounted (e.g. argument-mode is active, or the active command did not
   *  declare an accessory). */
  getAccessoryRef?: () => AccessoryRefHandle | null;
  handleEnterKey: () => Promise<void>;
  handleContextDismiss: (clearAll?: boolean) => void;
  onBeforeHide?: () => Promise<void>; // optional: called before invoke('hide')
  isCompactIdle?: () => boolean;
  onCompactExpand?: () => void;
  /**
   * The action shortcut dispatcher: returns true when the event was a declared
   * action shortcut and has been run. Owned by `ActionService`'s dispatcher so
   * this module stays a router and never learns which actions exist.
   */
  handleActionShortcut?: (event: KeyboardEvent) => boolean;
  navigateQueryHistory?: (direction: -1 | 1, selectedIndex: number) => boolean;
  recordQueryHistory?: (query: string) => void;
}

export function createKeyboardHandlers(deps: KeyboardDeps) {
  function releaseExtensionIframeFocus() {
    extensionIframeManager.hasInputFocus = false;
    if (typeof document === 'undefined') return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active.tagName === 'IFRAME') {
      active.blur?.();
    }
    if (typeof window !== 'undefined' && typeof window.focus === 'function') {
      window.focus();
    }
  }

  function restoreSearchFocus(opts?: { select?: boolean }) {
    let disabledRetries = 0;
    const focusAndMaybeSelect = () => {
      // Parked launcher (not key): focusing would leave a caret that macOS
      // anchors "Write with Siri" to. The window `focus` /
      // become-key listeners call back in here on reveal.
      if (opts?.select && isInputFocused() && document.activeElement !== deps.getSearchInput())
        return;
      if (!document.hasFocus()) return;
      const input = deps.getSearchInput();
      if (!input) return;
      if (input.disabled && disabledRetries < 4) {
        disabledRetries += 1;
        requestAnimationFrame(focusAndMaybeSelect);
        return;
      }
      if (input.disabled) return;
      input.focus({ preventScroll: true });
      // Raycast selects the restored query so the next keystroke replaces it.
      if (opts?.select && input.value.length > 0) input.select();
    };
    if (opts?.select) {
      // Restoring text: do it on the next frame so the user sees focus + selection
      // land together with the view tearing down, no visible delay. Re-check
      // focus state at fire time (not schedule time): a modal opened by the
      // same action that triggered this call (e.g. alias/shortcut capture
      // from an action-panel selection) may have already claimed focus for
      // its own real input by the time this frame runs — don't steal it.
      requestAnimationFrame(() => {
        if (isInputFocused() && document.activeElement !== deps.getSearchInput()) return;
        focusAndMaybeSelect();
      });
    } else {
      // Use a slightly longer delay after goBack() to ensure the view has fully
      // unmounted and the DOM has settled before stealing focus back. This is
      // a deliberate final close (not racing a modal open), so always steal
      // focus back — modals like AliasCapture/ShortcutCapture still hold
      // focus at 80ms during their outro transition and that's expected.
      setTimeout(focusAndMaybeSelect, 80);
    }
  }

  function isInputFocused(): boolean {
    if (extensionIframeManager.hasInputFocus) return true;
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName.toLowerCase();
    // Standard text-entry elements
    if (tag === 'textarea') return true;
    if (tag === 'select') return true;
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type?.toLowerCase() ?? 'text';
      // These input types accept keyboard text — backspace/escape must not be stolen
      const textTypes = [
        'text',
        'search',
        'email',
        'password',
        'number',
        'tel',
        'url',
        'date',
        'time',
        'datetime-local',
        'month',
        'week',
      ];
      return textTypes.includes(type);
    }
    // contenteditable
    if ((el as HTMLElement).isContentEditable) return true;
    return false;
  }

  // Tab on a selected command with declared arguments: enter argument mode.
  // Takes priority over context-hint commit because argument mode belongs
  // to the result list, not the search bar state. Skips when an active
  // context or view is present.
  function tryEnterArgumentMode(event: KeyboardEvent): boolean {
    if (event.key !== 'Tab') return false;
    if (commandArgumentsService.active) return false;
    if (deps.getActiveContext() || viewManager.activeView || preferencesPromptStore.active)
      return false;
    // Compact idle hides the result list, so there is nothing selected to
    // promote — Tab belongs to the context hint (Ask AI) there. Selection is
    // cleared for the same reason (see selectionEffects); this keeps a stale
    // one from sneaking a command the user cannot see into argument mode.
    if (deps.isCompactIdle?.()) return false;
    const item = deps.getSelectedItem?.();
    if (!item || item.type !== 'command') return false;

    // The row already carries the answer: from its manifest for a declared
    // command, from the registration Rust indexed for a dynamic one. So the
    // gate is exact without awaiting, which a keystroke cannot do. It is also
    // what the ghost chips render off, so Tab never claims a press on a row
    // showing nothing to fill.
    if (item.hasArguments !== true) return false;

    event.preventDefault();
    // The hint is left standing rather than cleared. It is already out of the
    // way both times it would matter: the search bar renders the chips over
    // it, and the Tab that commits it stands down while argument mode is
    // open. Clearing it here instead stranded it, since only a fresh search
    // puts it back, so Escaping out left the row with no Ask AI at all.
    commandArgumentsService.enter(item.object_id).catch((err) => {
      logService.error(`Failed to enter argument mode: ${err}`);
      feedbackService.report({
        source: 'frontend',
        kind: 'action_failed',
        severity: 'error',
        retryable: false,
        context: { message: t('launcher_errors.command_args_open') },
      });
    });
    return true;
  }

  // Tab: commit the pending context hint into full context mode
  function tryCommitContextHint(event: KeyboardEvent): boolean {
    if (!(
      event.key === 'Tab' &&
      deps.getContextHint() !== null &&
      !deps.getActiveContext() &&
      !viewManager.activeView &&
      !preferencesPromptStore.active
    ))
      return false;
    // Argument mode owns Tab — don't let the AI default steal it.
    if (commandArgumentsService.active) return false;
    event.preventDefault();
    const hint = deps.getContextHint()!; // capture before any mutation
    const initialQuery = hint.type === 'ai' ? deps.getLocalSearchValue() : '';
    const providerId = hint.provider.id;
    contextModeService.contextHint = null;
    deps.setLocalSearchValue('');
    deps.setContextQuery('');
    contextModeService.activate(providerId, initialQuery);
    if (hint.provider.type === 'stream') {
      contextModeService.updateQuery('');
      deps.setContextQuery('');
    }
    tick().then(() => deps.getSearchInput()?.focus());
    return true;
  }

  // Backspace with empty context query: exit context mode (and view if open)
  function tryExitContextMode(event: KeyboardEvent): boolean {
    if (!(
      event.key === 'Backspace' &&
      deps.getActiveContext() !== null &&
      deps.getActiveContext()?.query === ''
    ))
      return false;
    event.preventDefault();
    if (viewManager.activeView) {
      deps.handleContextDismiss(true);
      releaseExtensionIframeFocus();
      extensionManager.goBack();
      restoreSearchFocus();
    } else {
      deps.handleContextDismiss(false);
    }
    return true;
  }

  // Cmd/Ctrl+Q: block quit — users quit via the "Quit Asyar" command
  function tryBlockQuit(event: KeyboardEvent): boolean {
    if (!((event.key === 'q' || event.key === 'Q') && (event.metaKey || event.ctrlKey)))
      return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  // Cmd/Ctrl+,: open settings
  function tryOpenSettings(event: KeyboardEvent): boolean {
    if (!(event.key === ',' && (event.metaKey || event.ctrlKey))) return false;
    event.preventDefault();
    event.stopPropagation();
    commands.showSettingsWindow();
    return true;
  }

  // Cmd/Ctrl+P: toggle the searchbar accessory dropdown popover when one
  // is active. No-op (and lets the event propagate normally) when no
  // accessory is mounted or no ref is registered — the latter avoids
  // preventing the browser default ⌘P (print) for a shortcut that would
  // otherwise be a silent black hole. We also guard against shift/alt so
  // future ⇧⌘P / ⌥⌘P bindings don't collide. Toggle semantics match
  // ⌘K: a second press dismisses the popover.
  function tryToggleAccessoryPopover(event: KeyboardEvent): boolean {
    if (!(
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === 'p' &&
      !event.shiftKey &&
      !event.altKey
    ))
      return false;
    if (!searchBarAccessoryService.active) return false;
    const ref = deps.getAccessoryRef?.();
    if (!ref) return false;
    event.preventDefault();
    event.stopPropagation();
    ref.togglePopover();
    return true;
  }

  // Cmd/Ctrl+K: toggle the action panel
  function tryToggleActionPanel(event: KeyboardEvent): boolean {
    if (!((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey)))
      return false;
    event.preventDefault();
    event.stopPropagation();
    if (deps.isCompactIdle?.()) return true; // no action panel in compact idle
    deps.getBottomBar()?.toggleActionList();
    return true;
  }

  // Escape/Backspace/Delete: close action panel before anything else.
  // For Escape we defer to the popup's own bubble-phase listener ONLY when
  // focus is inside the popup (so the popup can run its Raycast-style
  // clear-then-close chain). When focus is elsewhere (main input, body, etc.),
  // the popup's listener never fires, so we must close the panel here to
  // stop Esc from falling through to tryHandleEscape and hiding the launcher.
  function tryCloseActionPanel(event: KeyboardEvent): boolean {
    const bar = deps.getBottomBar();
    if (!bar?.isOpen()) return false;

    if (event.key === 'Escape') {
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest?.('.action-popup')) return false;
      bar.closeActionList();
      event.preventDefault();
      return true;
    }

    if (!['Backspace', 'Delete'].includes(event.key)) return false;
    // If a text input (not the main search) is focused and has content,
    // let the input handle it — don't close the panel or prevent default.
    if (isInputFocused() && document.activeElement !== deps.getSearchInput()) {
      const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement;
      if ('value' in el && (el as HTMLInputElement).value.length > 0) return false;
    }
    bar.closeActionList();
    event.preventDefault();
    return true;
  }

  function canDispatchEnterShortcut(event: KeyboardEvent): boolean {
    if (commandArgumentsService.active) return false;
    if (deps.getActiveContext()) return false;
    if (extensionIframeManager.hasInputFocus) return false;
    const searchInput = deps.getSearchInput();
    const isNonSearchInteractive = (el: Element | null): boolean => {
      if (!el || el === searchInput) return false;
      const tag = el.tagName?.toLowerCase();
      if (['input', 'textarea', 'select', 'button', 'a'].includes(tag)) return true;
      if ((el as HTMLElement).isContentEditable) return true;
      return Boolean(
        el.closest?.('button, a[href], [role="button"], [role="menuitem"], [role="option"]'),
      );
    };
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const target = event.target as HTMLElement | null;
    return !isNonSearchInteractive(active) && !isNonSearchInteractive(target);
  }

  // A declared action shortcut (manifest, built-in view, core or Tier 2).
  // Runs after every launcher-reserved chord above so those can never be
  // shadowed, and before view routing so a view's own actions win over its
  // forwarded keys. Compact idle has no action panel and so no actions.
  function tryRunActionShortcut(event: KeyboardEvent): boolean {
    if (deps.isCompactIdle?.()) return false;
    if (
      event.key === 'Enter' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      !canDispatchEnterShortcut(event)
    ) {
      return false;
    }
    return deps.handleActionShortcut?.(event) ?? false;
  }

  function tryQuickLookSelectedFile(event: KeyboardEvent): boolean {
    if (
      viewManager.activeView ||
      preferencesPromptStore.active ||
      !(event.metaKey || event.ctrlKey) ||
      event.shiftKey ||
      event.altKey ||
      event.key.toLowerCase() !== 'y'
    ) {
      return false;
    }
    const item = deps.getSelectedItem?.();
    if (item?.type !== 'file' || !item.path) return false;
    event.preventDefault();
    event.stopPropagation();
    void quickLookPath(item.path).then((ok) => {
      if (!ok) return openerService.openPath(null, item.path!);
    });
    return true;
  }

  // Route keyboard events to the active extension view
  function tryRouteToActiveView(event: KeyboardEvent): boolean {
    if (!viewManager.activeView) return false;
    if (deps.getBottomBar()?.isOpen()) return false;
    if (['Backspace', 'Delete'].includes(event.key)) {
      if (!event.defaultPrevented) {
        // Defer Backspace/Delete to actual host-DOM text inputs only, so a
        // Tier 2 iframe's stale hasInputFocus flag can't swallow the key.
        const active = document.activeElement;
        if (active && active !== deps.getSearchInput()) {
          const tag = active.tagName.toLowerCase();
          if (tag === 'input' || tag === 'textarea' || (active as HTMLElement).isContentEditable) {
            return true; // Let the host-DOM input handle the keypress
          }
        }
        handleKeydown(event);
      }
      return true;
    }
    const forwardKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab'];
    if (forwardKeys.includes(event.key)) {
      const extensionId = viewManager.activeView!.split('/')[0];
      if (!isBuiltInFeature(extensionId)) {
        extensionManager.forwardKeyToActiveView({
          key: event.key,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
        });
        event.preventDefault();
        event.stopPropagation();
      }
    }
    return true;
  }

  function handleGlobalKeydown(event: KeyboardEvent) {
    if (shortcutStore.isCapturing) {
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    if (isAnyModalOpen(document)) {
      // Do NOT preventDefault/stopPropagation here: this runs in the window
      // capture phase, before the event reaches the open <dialog>. Stopping
      // it here would block the dialog's own native Escape/cancel handling
      // and its local Enter listener from ever seeing the event. Returning
      // bare only skips the launcher's own logic below.
      return;
    }
    if (imeGuard.isComposingOrRecent(event)) {
      return;
    }
    // Searchbar accessory popover (⌘P) or action prompt popover (e.g. rename) open:
    // bail for navigation keys so the popover's own keydown handler (Escape/Enter/Arrow/Tab)
    // wins. The launcher's listener is registered window+capture at page mount and
    // would otherwise fire first (DOM same-target capture listeners run in
    // registration order), turning Escape-to-close-popover into Escape-
    // navigates-back. ⌘Q / ⌘P / ⌘K / ⌘, still go through below — those are
    // launcher-level shortcuts that should keep working with the popover up.
    if (
      (searchBarAccessoryService.popoverOpen ||
        actionService.activePrompt !== null ||
        Boolean(
          typeof document !== 'undefined' && document.querySelector('.action-prompt-popover'),
        ) ||
        Boolean(
          typeof document !== 'undefined' &&
          (document.activeElement as HTMLElement | null)?.closest?.('.action-popup'),
        )) &&
      ['Escape', 'ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(event.key) &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      return;
    }
    if (tryBlockQuit(event)) return;
    if (tryEnterArgumentMode(event)) return;
    if (tryCommitContextHint(event)) return;
    if (tryExitContextMode(event)) return;
    if (tryOpenSettings(event)) return;
    if (tryToggleAccessoryPopover(event)) return;
    if (tryToggleActionPanel(event)) return;
    if (tryCloseActionPanel(event)) return;
    if (deps.getBottomBar()?.isOpen()) return;
    if (tryQuickLookSelectedFile(event)) return;
    if (tryRunActionShortcut(event)) return;
    // Command argument chip/dropdown focused: bail for Escape so the chip row's
    // local keydown handler can exit argument mode or close the dropdown, rather
    // than window capture hiding the launcher at root.
    if (
      event.key === 'Escape' &&
      ((event.target as HTMLElement)?.closest?.(
        '.arg-fields, .arg-dropdown, [data-arg-focus-target]',
      ) ||
        (document.activeElement as HTMLElement)?.closest?.(
          '.arg-fields, .arg-dropdown, [data-arg-focus-target]',
        ))
    ) {
      return;
    }
    if (tryHandleEscape(event)) return;
    if (tryRouteToActiveView(event)) return;
    // Root-search safety net: if DOM focus ever sits on <body>/non-interactive
    // container after tearing down a subframe or view, restore search focus and
    // still handle root navigation / Backspace instead of silently dropping keys.
    if (
      !viewManager.activeView &&
      !preferencesPromptStore.active &&
      !deps.getActiveContext() &&
      !commandArgumentsService.active &&
      !deps.getBottomBar()?.isOpen() &&
      !isInputFocused() &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      const active =
        typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      const isInteractive =
        active &&
        (['button', 'a', 'select', 'input', 'textarea'].includes(
          active.tagName?.toLowerCase() ?? '',
        ) ||
          Boolean(
            active.closest?.(
              'button, a[href], [role="button"], [role="menuitem"], [role="option"], [role="combobox"], [role="tab"]',
            ),
          ));
      if (!isInteractive) {
        const input = deps.getSearchInput();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (input && !input.disabled) input.focus({ preventScroll: true });
          tryHandleSearchNavigation(event);
          return;
        }
        if (event.key === 'Backspace' && input && !input.disabled) {
          input.focus({ preventScroll: true });
          const val = deps.getLocalSearchValue();
          if (val.length > 0) {
            deps.setLocalSearchValue(val.slice(0, -1));
            event.preventDefault();
          }
        }
      }
    }
  }

  // Maintain focus function
  function maintainSearchFocus(e: MouseEvent) {
    if (shortcutStore.isCapturing || isAnyModalOpen(document)) return;

    const target = e.target as HTMLElement;

    // NEVER steal focus from these elements
    if (isInputFocused() && document.activeElement !== deps.getSearchInput()) return;

    const tag = target.tagName.toLowerCase();
    const inputTypes = [
      'text',
      'search',
      'email',
      'password',
      'number',
      'tel',
      'url',
      'date',
      'time',
      'datetime-local',
      'month',
      'week',
    ];

    if (tag === 'textarea') return;
    if (tag === 'select') return;
    if (tag === 'input' && inputTypes.includes((target as HTMLInputElement).type?.toLowerCase()))
      return;
    if ((target as HTMLElement).isContentEditable) return;
    // Regions that place their own focus. The opt-out is found by walking up
    // from what was clicked, so the marker belongs on the outermost element of
    // the region: put it on an inner one and anything that shadows it, a
    // `pointer-events: none` child included, is back to being stolen from.
    if (target.closest('.action-popup, .bottom-action-bar, [data-no-focus-steal]')) return;
    // Never steal focus when the user just finished drag-selecting text, or
    // refocusing the search input will immediately clear their selection.
    const sel = document.getSelection?.();
    if (sel && !sel.isCollapsed && sel.toString().length > 0) return;

    // For everything else, return focus to search after a tick. While the
    // argument chips are up they own the caret, so it goes back to the field
    // being edited instead: pressing a result row blurs that field, and a
    // refused submit leaves the chips standing with nowhere for typing to go.
    requestAnimationFrame(() => {
      if (isInputFocused()) return;
      const argField = document.querySelector<HTMLElement>('[data-arg-focus-target]');
      (argField ?? deps.getSearchInput())?.focus({ preventScroll: true });
    });
  }

  // Escape: sub-view/popover intercept, focus-trap exit, navigate back, or hide window
  function tryHandleEscape(event: KeyboardEvent): boolean {
    if (event.key !== 'Escape') return false;
    if (viewManager.tryInterceptEscape?.()) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    // Focus-trap only applies at root: when a view is active, Escape must
    // always navigate regardless of iframe-reported focus state (which can
    // go stale for Tier 2 extensions that auto-focus on mount and never
    // release — hotkey-entering a non-searchable view would otherwise just
    // blur the iframe forever instead of going back).
    if (
      !viewManager.activeView &&
      isInputFocused() &&
      document.activeElement !== deps.getSearchInput()
    ) {
      (document.activeElement as HTMLElement)?.blur?.();
      deps.getSearchInput()?.focus({ preventScroll: true });
      event.preventDefault();
      return true;
    }
    event.preventDefault();
    const hide = async (): Promise<void> => {
      if (deps.onBeforeHide) await deps.onBeforeHide();
      await commands.hideWindow();
    };
    // Two behaviors only, matching Raycast; the legacy `close-window` value
    // resolves to `go-back`, whose terminal step at root is already a
    // reset-free hide.
    const escapeBehavior = resolveEscapeBehavior(
      settingsService.getSettings()?.general?.escapeInViewBehavior,
    );

    if (viewManager.activeView) {
      if (deps.getActiveContext()) {
        deps.handleContextDismiss(true);
      }
      if (escapeBehavior === 'go-back') {
        // Raycast-style chain: clear search → pop view → (hide handled at root branch on next press)
        const lsv = deps.getLocalSearchValue();
        if (lsv.trim() !== '') {
          deps.recordQueryHistory?.(lsv);
          deps.setLocalSearchValue('');
          restoreSearchFocus();
        } else {
          releaseExtensionIframeFocus();
          extensionManager.goBack();
          restoreSearchFocus({ select: true });
        }
      } else {
        // Chain after hideWindow so the reset is invisible to the user.
        void hide().then(resetLauncherState);
      }
    } else {
      // At root: chain still applies for go-back (clear search before hiding).
      if (escapeBehavior === 'hide-and-reset') {
        void hide().then(resetLauncherState);
      } else {
        const query = deps.getLocalSearchValue();
        if (query.trim() !== '') {
          deps.recordQueryHistory?.(query);
          deps.setLocalSearchValue('');
          restoreSearchFocus();
        } else {
          void hide();
        }
      }
    }
    return true;
  }

  // Backspace/Delete with empty input while a view is open: go back
  function tryHandleBackspaceInView(event: KeyboardEvent): boolean {
    if (!(
      viewManager.activeView &&
      (event.key === 'Backspace' || event.key === 'Delete') &&
      deps.getSearchInput()?.value === ''
    ))
      return false;
    // Defer to actual host-DOM text inputs only — don't consult the iframe's
    // hasInputFocus flag, which can go stale for Tier 2 extensions. If the
    // iframe truly has input focus, its keydown handler runs inside the
    // iframe and the event never reaches this handler anyway.
    const active = document.activeElement;
    if (active && active !== deps.getSearchInput()) {
      const tag = active.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || (active as HTMLElement).isContentEditable)
        return true;
    }
    if (deps.getBottomBar()?.isOpen()) {
      deps.getBottomBar()?.closeActionList();
      event.preventDefault();
      return true;
    }
    event.preventDefault();
    releaseExtensionIframeFocus();
    extensionManager.goBack();
    restoreSearchFocus({ select: true });
    return true;
  }

  // Arrow keys and Enter when no extension view is open
  function tryHandleSearchNavigation(event: KeyboardEvent): boolean {
    if (viewManager.activeView || preferencesPromptStore.active) return false;
    if (deps.isCompactIdle?.()) {
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        deps.navigateQueryHistory?.(-1, -1);
        return true;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        deps.onCompactExpand?.();
      }
      // Swallow all navigation keys in compact idle
      if (['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      if (deps.navigateQueryHistory?.(direction, searchStores.selectedIndex)) return true;
      const totalItems = deps.getSearchResultsLength();
      if (totalItems === 0) return true;

      const current = searchStores.selectedIndex;
      searchStores.selectedIndex =
        direction === 1 ? (current + 1) % totalItems : (current - 1 + totalItems) % totalItems;

      return true;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // The input owns root-level Enter. Stop propagation so built-in features
      // that bind window keydown listeners during viewActivated (e.g. clipboard
      // history) don't receive the same Enter that triggered navigation and
      // immediately re-dispatch it as an item action.
      event.stopPropagation();
      // Context chip active: always route through the context provider.
      // The provider's onActivate is the single authority on whether a given query
      // is valid (e.g. {query} portals guard against empty submissions).
      if (deps.getActiveContext()) {
        const ctx = deps.getActiveContext()!;
        if (ctx.query.trim()) {
          contextModeService.activate(ctx.provider.id, ctx.query);
          contextModeService.updateQuery('');
        }
        // Empty query: onActivate('') will be a no-op for {query} portals,
        // and shouldn't be reached for pre-filled portals.
        return true;
      }
      deps.handleEnterKey();
      return true;
    }
    return false;
  }

  // Enter while an extension view is open: submit to view or context provider.
  // Only consume the event when actually submitting — otherwise let it bubble
  // to a built-in feature's window-level keydown listener (e.g. clipboard's
  // "Paste" action), which it registered in viewActivated and signals via
  // setActiveViewActionLabel. Calling preventDefault/stopPropagation
  // unconditionally swallowed Enter for those features.
  function tryHandleViewEnter(event: KeyboardEvent): boolean {
    if (!viewManager.activeView || event.key !== 'Enter') return false;
    if (deps.getActiveContext()) {
      const queryToSubmit = deps.getContextQuery().trim();
      if (!queryToSubmit) return false;
      event.preventDefault();
      event.stopPropagation();
      logService.debug(`Submitting context query: "${queryToSubmit}"`);
      extensionManager.handleViewSubmit(queryToSubmit);
      contextModeService.updateQuery('');
      deps.setContextQuery('');
      return true;
    }
    // The extension owns Enter when it has declared a primary action.
    if (
      viewManager.activeViewPrimaryActionLabel ||
      actionService.activeViewPrimaryAction?.shortcut === 'Enter'
    )
      return false;
    if (viewManager.activeViewSearchable && deps.getLocalSearchValue().trim()) {
      event.preventDefault();
      event.stopPropagation();
      logService.debug(`Submitting to active view: "${deps.getLocalSearchValue()}"`);
      extensionManager.handleViewSubmit(deps.getLocalSearchValue());
      deps.setLocalSearchValue('');
      return true;
    }
    return false;
  }

  const imeGuard = createImeCompositionGuard();

  function handleKeydown(event: KeyboardEvent) {
    if (shortcutStore.isCapturing || isAnyModalOpen(document)) return;
    if (event.defaultPrevented) return;
    if (imeGuard.isComposingOrRecent(event)) return;
    if (tryHandleEscape(event)) return;
    if (tryHandleBackspaceInView(event)) return;
    if (tryHandleSearchNavigation(event)) return;
    tryHandleViewEnter(event);
    // Prevent default browser scroll for arrows when search input is focused
    if (
      (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
      document.activeElement === deps.getSearchInput()
    ) {
      event.preventDefault();
    }
  }

  return {
    handleKeydown,
    handleGlobalKeydown,
    handleCompositionStart: imeGuard.onCompositionStart,
    handleCompositionEnd: imeGuard.onCompositionEnd,
    handleCompositionCancel: imeGuard.reset,
    maintainSearchFocus,
    restoreSearchFocus,
    isInputFocused,
  };
}

import { resumeAllShortcuts, pauseAllShortcuts } from './ipc/commands';
import { logService } from '../services/log/logService';
import {
  MODIFIER_KEYS,
  MODIFIER_ORDER,
  MODIFIER_SYMBOL,
  CODE_TO_KEY,
  KEY_DISPLAY,
  DOM_TO_MODIFIER,
  VALID_KEYS,
  isBareKeyAllowed,
  isHyperModifier,
  HYPER_SYMBOL,
} from '../built-in-features/shortcuts/shortcutFormatter';

export interface CaptureConflict {
  name: string;
  /** The holder can give the chord up (an item shortcut, not the launcher toggle). */
  reassignable?: boolean;
}

export interface CaptureConfig {
  conflictChecker?: (shortcut: string) => Promise<CaptureConflict | null>;
  /**
   * Frees `shortcut` from its current holder after the user chose "Reassign".
   * May return an undo that hands the chord back if the new binding isn't
   * saved. Without it, a conflict is only reported and the user must pick
   * another chord.
   */
  onReassign?: (shortcut: string) => Promise<(() => Promise<void>) | void>;
  onCapture: (result: { modifier: string; key: string }) => Promise<string | true>;
  onCancel?: () => void;
  onDone?: () => void;
}

export interface CaptureState {
  isRecording: boolean;
  saveState: 'idle' | 'saving' | 'success' | 'error';
  errorMessage: string;
  errorType: 'no-modifier' | 'invalid-key' | 'conflict' | 'generic' | '';
  partialModifiers: string[];
  rejectedKeys: string[];
  invalidKeys: Set<string>;
  rejectedKeysHeld: Set<string>;
  failedChips: string[];
  conflictInfo: string | null;
  /** A reassignable conflict is waiting for the user to reassign or cancel. */
  awaitingReassign: boolean;
}

function modifierSymbol(mod: string): string {
  return MODIFIER_SYMBOL[mod] ?? mod;
}

function displayKey(k: string): string {
  return KEY_DISPLAY[k] ?? k;
}

export function useShortcutCapture(config: CaptureConfig) {
  let isRecording = $state(false);
  let saveState = $state<CaptureState['saveState']>('idle');
  let errorMessage = $state('');
  let errorType = $state<CaptureState['errorType']>('');
  let rejectedKeys = $state<string[]>([]);
  let invalidKeys = $state<Set<string>>(new Set());
  let partialModifiers = $state<string[]>([]);
  let rejectedKeysHeld = $state<Set<string>>(new Set());
  let failedChips = $state<string[]>([]);
  let conflictInfo = $state<string | null>(null);
  let pendingReassign = $state<{ modifier: string; key: string } | null>(null);
  // True from "Reassign" until the transfer (and any rollback) has settled.
  let transferInProgress = false;
  let rejectedTimer: ReturnType<typeof setTimeout> | null = null;
  let savedWithoutCancel = false;
  let completionTimer: ReturnType<typeof setTimeout> | null = null;
  let captureGeneration = 0;

  let savedModifier = $state('');
  let savedKey = $state('');

  function clearRejectedTimer() {
    if (rejectedTimer) {
      clearTimeout(rejectedTimer);
      rejectedTimer = null;
    }
  }

  function resetRejectedState() {
    rejectedKeys = [];
    invalidKeys = new Set();
    rejectedKeysHeld = new Set();
    errorType = '';
    errorMessage = '';
    conflictInfo = null;
  }

  function startRejectedTimeout() {
    clearRejectedTimer();
    rejectedTimer = setTimeout(() => resetRejectedState(), 3000);
  }

  function chipsFor(capturedModifier: string, capturedKey: string): string[] {
    if (!capturedModifier) return [displayKey(capturedKey)];
    if (isHyperModifier(capturedModifier)) return [HYPER_SYMBOL, displayKey(capturedKey)];
    return [...capturedModifier.split('+').map((m) => modifierSymbol(m)), displayKey(capturedKey)];
  }

  function shortcutStringFor(capturedModifier: string, capturedKey: string): string {
    return capturedModifier ? `${capturedModifier}+${capturedKey}` : capturedKey;
  }

  async function attemptSave(capturedModifier: string, capturedKey: string) {
    const generation = captureGeneration;
    if (config.conflictChecker) {
      const conflict = await config.conflictChecker(
        shortcutStringFor(capturedModifier, capturedKey),
      );
      if (generation !== captureGeneration) return;
      if (conflict) {
        if (conflict.reassignable && config.onReassign) {
          // Stop listening so the Reassign / Cancel buttons get the keyboard,
          // without notifying onCancel (that would close the host modal).
          savedWithoutCancel = true;
          stopRecording({ preserveCompletion: true });
          pendingReassign = { modifier: capturedModifier, key: capturedKey };
          errorType = 'conflict';
          conflictInfo = conflict.name;
          failedChips = chipsFor(capturedModifier, capturedKey);
          return;
        }
        errorType = 'conflict';
        conflictInfo = conflict.name;
        failedChips = chipsFor(capturedModifier, capturedKey);
        startRejectedTimeout();
        return;
      }
    }

    await save(capturedModifier, capturedKey);
  }

  async function confirmReassign() {
    const pending = pendingReassign;
    if (!pending || !config.onReassign) return;
    const generation = captureGeneration;
    pendingReassign = null;
    resetRejectedState();
    failedChips = [];
    // Block startRecording until the chord is freed and any rollback is done.
    saveState = 'saving';
    transferInProgress = true;
    try {
      let undo: (() => Promise<void>) | void;
      try {
        undo = await config.onReassign(shortcutStringFor(pending.modifier, pending.key));
      } catch (err) {
        if (generation !== captureGeneration) return;
        showSaveError(
          pending.modifier,
          pending.key,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      const saved = generation === captureGeneration && (await save(pending.modifier, pending.key));
      if (!saved && undo) {
        // The new binding didn't land: give the chord back to its previous holder.
        try {
          await undo();
        } catch (err) {
          logService.warn(`Failed to restore previous shortcut holder: ${err}`);
        }
      }
    } finally {
      transferInProgress = false;
    }
  }

  function cancelReassign() {
    if (!pendingReassign) return;
    startRecording();
  }

  function showSaveError(capturedModifier: string, capturedKey: string, message: string) {
    saveState = 'error';
    errorType = 'generic';
    failedChips = chipsFor(capturedModifier, capturedKey);
    errorMessage = message || 'Failed to save shortcut';
    savedModifier = '';
    savedKey = '';
    completionTimer = setTimeout(() => {
      saveState = 'idle';
      errorType = '';
      errorMessage = '';
      failedChips = [];
    }, 3000);
  }

  /** Saves the chord; resolves true when `onCapture` persisted it. */
  async function save(capturedModifier: string, capturedKey: string): Promise<boolean> {
    const generation = captureGeneration;
    savedWithoutCancel = true;
    stopRecording({ preserveCompletion: true });

    saveState = 'saving';
    savedModifier = capturedModifier;
    savedKey = capturedKey;

    let result: string | true;
    try {
      result = await config.onCapture({ modifier: capturedModifier, key: capturedKey });
    } catch (err) {
      result = err instanceof Error ? err.message : String(err);
    }
    if (generation !== captureGeneration) return result === true;
    if (result === true) {
      saveState = 'success';
      completionTimer = setTimeout(() => {
        saveState = 'idle';
        errorType = '';
        errorMessage = '';
        failedChips = [];
        config.onDone?.();
      }, 1500);
    } else {
      showSaveError(capturedModifier, capturedKey, result);
    }
    return result === true;
  }

  function handleWindowBlur() {
    stopRecording();
  }

  function removeListeners() {
    window.removeEventListener('keydown', handleKeyDown, true);
    window.removeEventListener('keyup', handleKeyUp, true);
    window.removeEventListener('blur', handleWindowBlur);
    void resumeAllShortcuts();
  }

  function stopRecording(options: { notifyCancel?: boolean; preserveCompletion?: boolean } = {}) {
    if (!options.preserveCompletion) {
      ++captureGeneration;
      pendingReassign = null;
      if (completionTimer !== null) clearTimeout(completionTimer);
      completionTimer = null;
    }
    const notifyCancel = options.notifyCancel ?? true;
    const wasRecording = isRecording;
    isRecording = false;
    partialModifiers = [];
    resetRejectedState();
    clearRejectedTimer();

    if (wasRecording) {
      removeListeners();
      if (notifyCancel && !savedWithoutCancel) {
        config.onCancel?.();
      }
    }
    savedWithoutCancel = false;
  }

  function startRecording() {
    if (saveState === 'saving' || transferInProgress) return;
    if (pendingReassign) {
      pendingReassign = null;
      failedChips = [];
      resetRejectedState();
    }
    isRecording = true;
    saveState = 'idle';
    errorMessage = '';
    partialModifiers = [];
    savedWithoutCancel = false;

    void pauseAllShortcuts();
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleWindowBlur);
  }

  function handleKeyDown(event: KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'Escape') {
      stopRecording();
      return;
    }

    if (MODIFIER_KEYS.includes(event.key)) {
      if (!partialModifiers.includes(event.key)) {
        partialModifiers = [...partialModifiers, event.key];
      }

      // Bare key held + modifier added → complete the shortcut
      if (
        rejectedKeys.length === 1 &&
        rejectedKeysHeld.has(rejectedKeys[0]) &&
        errorType === 'no-modifier' &&
        partialModifiers.length >= 1
      ) {
        clearRejectedTimer();
        const capturedModifier = partialModifiers.map((m) => DOM_TO_MODIFIER[m] ?? m).join('+');
        const capturedKey = rejectedKeys[0];

        rejectedKeys = [];
        errorType = '';
        errorMessage = '';

        attemptSave(capturedModifier, capturedKey);
      }
      return;
    }

    // Use event.code for physical key (unaffected by Shift)
    let capturedKey = CODE_TO_KEY[event.code] ?? null;
    if (!capturedKey) {
      capturedKey = event.key;
      if (capturedKey === ' ' || capturedKey === 'Spacebar') capturedKey = 'Space';
      else if (capturedKey.length === 1) capturedKey = capturedKey.toUpperCase();
    }

    if (!VALID_KEYS.has(capturedKey)) {
      if (!rejectedKeys.includes(capturedKey)) {
        rejectedKeys = [...rejectedKeys, capturedKey];
      }
      invalidKeys = new Set([...invalidKeys, capturedKey]);
      rejectedKeysHeld = new Set([...rejectedKeysHeld, capturedKey]);
      errorType = 'invalid-key';
      errorMessage = 'invalid-key';
      startRejectedTimeout();
      return;
    }

    const modifierParts: string[] = [];
    if (event.ctrlKey) modifierParts.push('Control');
    if (event.altKey) modifierParts.push('Alt');
    if (event.shiftKey) modifierParts.push('Shift');
    if (event.metaKey) modifierParts.push('Super');

    const hasStrongModifier = event.ctrlKey || event.altKey || event.metaKey;
    if (modifierParts.length === 0) {
      if (isBareKeyAllowed(capturedKey)) {
        if (invalidKeys.size > 0) {
          clearRejectedTimer();
          if (!rejectedKeys.includes(capturedKey)) {
            rejectedKeys = [...rejectedKeys, capturedKey];
          }
          rejectedKeysHeld = new Set([...rejectedKeysHeld, capturedKey]);
          startRejectedTimeout();
          return;
        }
        attemptSave('', capturedKey);
        return;
      }
      if (!rejectedKeys.includes(capturedKey)) {
        rejectedKeys = [...rejectedKeys, capturedKey];
      }
      rejectedKeysHeld = new Set([...rejectedKeysHeld, capturedKey]);
      if (errorType !== 'invalid-key') {
        errorType = 'no-modifier';
        errorMessage = 'no-modifier';
      }
      startRejectedTimeout();
      return;
    }

    if (!hasStrongModifier && !isBareKeyAllowed(capturedKey)) {
      if (!rejectedKeys.includes(capturedKey)) {
        rejectedKeys = [...rejectedKeys, capturedKey];
      }
      rejectedKeysHeld = new Set([...rejectedKeysHeld, capturedKey]);
      if (errorType !== 'invalid-key') {
        errorType = 'no-modifier';
        errorMessage = 'no-modifier';
      }
      startRejectedTimeout();
      return;
    }

    if (invalidKeys.size > 0) {
      clearRejectedTimer();
      if (!rejectedKeys.includes(capturedKey)) {
        rejectedKeys = [...rejectedKeys, capturedKey];
      }
      rejectedKeysHeld = new Set([...rejectedKeysHeld, capturedKey]);
      startRejectedTimeout();
      return;
    }

    attemptSave(modifierParts.join('+'), capturedKey);
  }

  function handleKeyUp(event: KeyboardEvent) {
    if (MODIFIER_KEYS.includes(event.key)) {
      partialModifiers = partialModifiers.filter((m) => m !== event.key);
    } else if (rejectedKeys.length > 0) {
      const releasedKey = CODE_TO_KEY[event.code] ?? event.key;
      if (rejectedKeysHeld.has(releasedKey)) {
        const newHeld = new Set(rejectedKeysHeld);
        newHeld.delete(releasedKey);
        rejectedKeysHeld = newHeld;

        rejectedKeys = rejectedKeys.filter((k) => k !== releasedKey);
        const newInvalid = new Set(invalidKeys);
        newInvalid.delete(releasedKey);
        invalidKeys = newInvalid;

        if (invalidKeys.size === 0) {
          const validHeld = rejectedKeys.filter((k) => VALID_KEYS.has(k));
          if (validHeld.length === 1 && partialModifiers.length >= 1) {
            clearRejectedTimer();
            const capturedModifier = [...partialModifiers]
              .sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b))
              .map((m) => DOM_TO_MODIFIER[m] ?? m)
              .join('+');

            rejectedKeys = [];
            errorType = '';
            errorMessage = '';

            attemptSave(capturedModifier, validHeld[0]);
            return;
          }

          if (errorType === 'invalid-key') {
            errorType = rejectedKeys.length > 0 ? 'no-modifier' : '';
            errorMessage = rejectedKeys.length > 0 ? 'no-modifier' : '';
          }
        }

        if (rejectedKeys.length === 0) {
          clearRejectedTimer();
          invalidKeys = new Set();
          errorType = '';
          errorMessage = '';
        }
      }
    }
  }

  let partialChips = $derived.by(() => {
    const mapped = partialModifiers.map((m) => DOM_TO_MODIFIER[m] ?? m);
    if (isHyperModifier(mapped)) {
      return [HYPER_SYMBOL];
    }
    return [...partialModifiers]
      .sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b))
      .map((m) => modifierSymbol(DOM_TO_MODIFIER[m] ?? m));
  });

  let rejectedModifierChips = $derived.by(() => {
    const mapped = partialModifiers.map((m) => DOM_TO_MODIFIER[m] ?? m);
    if (isHyperModifier(mapped)) {
      return [HYPER_SYMBOL];
    }
    return mapped.map((m) => modifierSymbol(m));
  });

  let hasValidRejectedKeys = $derived(rejectedKeys.some((k) => !invalidKeys.has(k)));

  let displayChips = $derived.by(() => {
    const mod = savedModifier || '';
    const k = savedKey || '';
    if (mod && k) {
      if (isHyperModifier(mod)) {
        return [HYPER_SYMBOL, displayKey(k)];
      }
      const mods = mod
        .split('+')
        .sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b))
        .map((m) => modifierSymbol(m));
      return [...mods, displayKey(k)];
    }
    return [];
  });

  return {
    get state(): CaptureState {
      return {
        isRecording,
        saveState,
        errorMessage,
        errorType,
        partialModifiers,
        rejectedKeys,
        invalidKeys,
        rejectedKeysHeld,
        failedChips,
        conflictInfo,
        awaitingReassign: pendingReassign !== null,
      };
    },
    get partialChips() {
      return partialChips;
    },
    get rejectedModifierChips() {
      return rejectedModifierChips;
    },
    get hasValidRejectedKeys() {
      return hasValidRejectedKeys;
    },
    get displayChips() {
      return displayChips;
    },
    get savedModifier() {
      return savedModifier;
    },
    get savedKey() {
      return savedKey;
    },
    displayKey,
    modifierSymbol,
    startRecording,
    stopRecording,
    confirmReassign,
    cancelReassign,
  };
}

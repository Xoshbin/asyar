/**
 * IME (Input Method Editor) composition guards for keyboard handlers.
 *
 * WebKit / WKWebView on macOS can dispatch `compositionend` *before* the
 * committing `Enter` (or `Escape`/`Tab`/arrow) `keydown`, leaving
 * `event.isComposing === false` on the keystroke that was meant only to
 * confirm the IME candidate. Some IMEs also emit `keyCode === 229` with
 * `isComposing === false`.
 */

const IME_PROCESS_KEY_CODE = 229;
const DEFAULT_POST_COMPOSITION_GRACE_MS = 50;
const IME_NAVIGATION_KEYS = new Set(['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown']);

/** True when a KeyboardEvent is part of an active IME composition. */
export function isImeKeyEvent(event: KeyboardEvent): boolean {
  return Boolean(event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE);
}

/**
 * Tracks active IME composition and a short post-`compositionend` grace
 * window so WebKit's out-of-order `keydown` after `compositionend` does not
 * submit or navigate.
 */
export function createImeCompositionGuard(
  graceMs = DEFAULT_POST_COMPOSITION_GRACE_MS,
  now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
) {
  let composing = false;
  let lastCompositionEndAt = -Infinity;

  function onCompositionStart(): void {
    composing = true;
  }

  function onCompositionEnd(): void {
    composing = false;
    lastCompositionEndAt = now();
  }

  function reset(): void {
    composing = false;
    lastCompositionEndAt = -Infinity;
  }

  function isComposingOrRecent(event: KeyboardEvent): boolean {
    if (isImeKeyEvent(event) || composing) {
      return true;
    }
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      IME_NAVIGATION_KEYS.has(event.key) &&
      now() - lastCompositionEndAt < graceMs
    ) {
      return true;
    }
    return false;
  }

  return {
    onCompositionStart,
    onCompositionEnd,
    reset,
    isComposingOrRecent,
  };
}

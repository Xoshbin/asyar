import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isImeKeyEvent, createImeCompositionGuard } from './ime';

describe('isImeKeyEvent', () => {
  it('returns true when event.isComposing is true', () => {
    expect(isImeKeyEvent({ isComposing: true, keyCode: 13 } as KeyboardEvent)).toBe(true);
  });

  it('returns true when keyCode is 229 even if isComposing is false', () => {
    expect(isImeKeyEvent({ isComposing: false, keyCode: 229 } as KeyboardEvent)).toBe(true);
  });

  it('returns false for normal non-composing key events', () => {
    expect(isImeKeyEvent({ isComposing: false, keyCode: 13 } as KeyboardEvent)).toBe(false);
  });
});

describe('createImeCompositionGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('suppresses keys while actively composing between compositionstart and compositionend', () => {
    const guard = createImeCompositionGuard(50, () => Date.now());
    guard.onCompositionStart();

    expect(
      guard.isComposingOrRecent({ key: 'Enter', isComposing: false, keyCode: 13 } as KeyboardEvent),
    ).toBe(true);

    guard.onCompositionEnd();
    vi.advanceTimersByTime(60);

    expect(
      guard.isComposingOrRecent({ key: 'Enter', isComposing: false, keyCode: 13 } as KeyboardEvent),
    ).toBe(false);
  });

  it('suppresses WebKit Enter keydown arriving immediately after compositionend with isComposing=false', () => {
    const guard = createImeCompositionGuard(50, () => Date.now());
    guard.onCompositionStart();
    guard.onCompositionEnd();

    // WebKit fires keydown immediately (within a few ms) after compositionend
    vi.advanceTimersByTime(5);
    expect(
      guard.isComposingOrRecent({ key: 'Enter', isComposing: false, keyCode: 13 } as KeyboardEvent),
    ).toBe(true);
    expect(
      guard.isComposingOrRecent({
        key: 'Escape',
        isComposing: false,
        keyCode: 27,
      } as KeyboardEvent),
    ).toBe(true);

    // Modifier shortcuts are never suppressed by the post-compositionend grace window
    expect(
      guard.isComposingOrRecent({
        key: 'k',
        metaKey: true,
        isComposing: false,
        keyCode: 75,
      } as KeyboardEvent),
    ).toBe(false);
  });

  it('allows Enter after the grace window expires', () => {
    const guard = createImeCompositionGuard(50, () => Date.now());
    guard.onCompositionStart();
    guard.onCompositionEnd();

    vi.advanceTimersByTime(50);
    expect(
      guard.isComposingOrRecent({ key: 'Enter', isComposing: false, keyCode: 13 } as KeyboardEvent),
    ).toBe(false);
  });

  it('resets active composition state on reset()', () => {
    const guard = createImeCompositionGuard(50, () => Date.now());
    guard.onCompositionStart();
    guard.reset();

    expect(
      guard.isComposingOrRecent({ key: 'Enter', isComposing: false, keyCode: 13 } as KeyboardEvent),
    ).toBe(false);
  });
});

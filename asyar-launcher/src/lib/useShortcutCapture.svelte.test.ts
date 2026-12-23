// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));

import { useShortcutCapture } from './useShortcutCapture.svelte';
import { invoke } from '@tauri-apps/api/core';
import { VALID_KEYS } from '../built-in-features/shortcuts/shortcutFormatter';

function makeKeyEvent(type: 'keydown' | 'keyup', init: Partial<KeyboardEvent>): KeyboardEvent {
  return new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

describe('useShortcutCapture', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();

    // Populate valid keys for tests
    [
      'A',
      'B',
      'C',
      'D',
      'E',
      'F',
      'G',
      'H',
      'I',
      'J',
      'K',
      'L',
      'M',
      'N',
      'O',
      'P',
      'Q',
      'R',
      'S',
      'T',
      'U',
      'V',
      'W',
      'X',
      'Y',
      'Z',
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      'Space',
      '/',
      'Escape',
      'Enter',
      'Backspace',
    ].forEach((k) => VALID_KEYS.add(k));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['pending', 'scheduled'])('teardown cancels %s completion', async (phase) => {
    let resolve!: (value: true) => void;
    const onDone = vi.fn();
    const capture = useShortcutCapture({
      onCapture: () => new Promise((r) => (resolve = r)),
      onDone,
    });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true }));
    if (phase === 'scheduled') {
      resolve(true);
      await Promise.resolve();
      expect(capture.state.saveState).toBe('success');
    }
    capture.stopRecording({ notifyCancel: false });
    if (phase === 'pending') resolve(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('starts idle', () => {
    const capture = useShortcutCapture({ onCapture: async () => true });
    expect(capture.state.isRecording).toBe(false);
    expect(capture.state.saveState).toBe('idle');
  });

  it('startRecording pauses OS shortcuts and flips isRecording', () => {
    const capture = useShortcutCapture({ onCapture: async () => true });
    capture.startRecording();
    expect(capture.state.isRecording).toBe(true);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('pause_all_shortcuts', undefined);
  });

  it('stopRecording resumes OS shortcuts', () => {
    const capture = useShortcutCapture({ onCapture: async () => true });
    capture.startRecording();
    vi.mocked(invoke).mockClear();
    capture.stopRecording();
    expect(capture.state.isRecording).toBe(false);
    expect(vi.mocked(invoke)).toHaveBeenCalledWith('resume_all_shortcuts', undefined);
  });

  it('Escape cancels recording and calls onCancel', () => {
    const onCancel = vi.fn();
    const capture = useShortcutCapture({ onCapture: async () => true, onCancel });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'Escape' }));
    expect(capture.state.isRecording).toBe(false);
    expect(onCancel).toHaveBeenCalled();
  });

  it('pressing a letter without a modifier marks error no-modifier', () => {
    const capture = useShortcutCapture({ onCapture: async () => true });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'a', code: 'KeyA' }));
    expect(capture.state.errorType).toBe('no-modifier');
    expect(capture.state.rejectedKeys).toContain('A');
  });

  it('Shift-only combination is rejected (no-modifier) to prevent accidental ? ! @ etc.', () => {
    const onCapture = vi.fn();
    const capture = useShortcutCapture({ onCapture: async () => true });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key: '?', code: 'Slash', shiftKey: true }));
    expect(capture.state.errorType).toBe('no-modifier');
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('pressing Tab marks error invalid-key', () => {
    const capture = useShortcutCapture({ onCapture: async () => true });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: 'Tab',
        code: 'Tab',
        metaKey: true,
      }),
    );
    expect(capture.state.errorType).toBe('invalid-key');
  });

  it('Meta+K captures as Super+K via onCapture', async () => {
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        metaKey: true,
      }),
    );
    await vi.waitFor(() => {
      expect(onCapture).toHaveBeenCalledWith({ modifier: 'Super', key: 'K' });
    });
  });

  it('Shift+/ captures as Shift+/ (uses event.code, not the Shift-modified key)', async () => {
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: '?',
        code: 'Slash',
        shiftKey: true,
        metaKey: true,
      }),
    );
    await vi.waitFor(() => {
      expect(onCapture).toHaveBeenCalledWith({ modifier: 'Shift+Super', key: '/' });
    });
  });

  it('canonical modifier order is Control, Alt, Shift, Super', async () => {
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
        metaKey: true,
      }),
    );
    await vi.waitFor(() => {
      expect(onCapture).toHaveBeenCalledWith({ modifier: 'Control+Alt+Shift+Super', key: 'K' });
    });
  });

  it('onCapture throwing moves saveState to error instead of sticking on saving', async () => {
    const capture = useShortcutCapture({
      onCapture: async () => {
        throw new Error('register failed');
      },
    });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true }));
    await vi.waitFor(() => {
      expect(capture.state.saveState).toBe('error');
      expect(capture.state.errorMessage).toBe('register failed');
    });
  });

  it('onCapture returning an error string moves saveState to error', async () => {
    const capture = useShortcutCapture({ onCapture: async () => 'boom' });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        metaKey: true,
      }),
    );
    await vi.waitFor(() => {
      expect(capture.state.saveState).toBe('error');
      expect(capture.state.errorMessage).toBe('boom');
    });
  });

  it('conflict checker truthy result sets errorType conflict', async () => {
    const conflictChecker = vi.fn().mockResolvedValue({ name: 'Slack' });
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture, conflictChecker });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        metaKey: true,
      }),
    );
    await vi.waitFor(() => {
      expect(capture.state.errorType).toBe('conflict');
      expect(capture.state.conflictInfo).toBe('Slack');
    });
    expect(onCapture).not.toHaveBeenCalled();
  });

  describe('reassignable conflict', () => {
    function pressCmdK() {
      window.dispatchEvent(makeKeyEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true }));
    }

    function setup(onReassign = vi.fn().mockResolvedValue(undefined)) {
      const conflictChecker = vi.fn().mockResolvedValue({ name: 'Zen', reassignable: true });
      const onCapture = vi.fn().mockResolvedValue(true);
      const onCancel = vi.fn();
      const capture = useShortcutCapture({ onCapture, conflictChecker, onReassign, onCancel });
      return { capture, onCapture, onCancel, onReassign };
    }

    it('stops recording and waits for the user instead of auto-dismissing', async () => {
      const { capture, onCapture, onCancel } = setup();
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      expect(capture.state.isRecording).toBe(false);
      expect(capture.state.conflictInfo).toBe('Zen');
      expect(onCancel).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5000);
      expect(capture.state.awaitingReassign).toBe(true);
      expect(onCapture).not.toHaveBeenCalled();
    });

    it('confirmReassign frees the chord, then saves it', async () => {
      const { capture, onCapture, onReassign } = setup();
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      await capture.confirmReassign();
      expect(onReassign).toHaveBeenCalledWith('Super+K');
      expect(onCapture).toHaveBeenCalledWith({ modifier: 'Super', key: 'K' });
      expect(capture.state.saveState).toBe('success');
      expect(capture.state.awaitingReassign).toBe(false);
    });

    it('confirmReassign surfaces a release failure without saving', async () => {
      const { capture, onCapture } = setup(vi.fn().mockRejectedValue(new Error('nope')));
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      await capture.confirmReassign();
      expect(onCapture).not.toHaveBeenCalled();
      expect(capture.state.saveState).toBe('error');
      expect(capture.state.errorMessage).toBe('nope');
    });

    it('blocks a new recording while the chord is being freed', async () => {
      let release!: () => void;
      const onReassign = vi.fn(() => new Promise<void>((r) => (release = r)));
      const { capture, onCapture } = setup(onReassign);
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      const pending = capture.confirmReassign();
      expect(capture.state.saveState).toBe('saving');
      capture.startRecording();
      expect(capture.state.isRecording).toBe(false);
      release();
      await pending;
      expect(onCapture).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['returns an error', () => Promise.resolve('OS refused')],
      ['throws', () => Promise.reject(new Error('OS refused'))],
    ])('hands the chord back when saving %s', async (_label, impl) => {
      const undo = vi.fn().mockResolvedValue(undefined);
      const conflictChecker = vi.fn().mockResolvedValue({ name: 'Zen', reassignable: true });
      const capture = useShortcutCapture({
        onCapture: vi.fn(impl),
        conflictChecker,
        onReassign: vi.fn().mockResolvedValue(undo),
      });
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      await capture.confirmReassign();
      expect(undo).toHaveBeenCalledTimes(1);
      expect(capture.state.saveState).toBe('error');
      expect(capture.state.errorMessage).toBe('OS refused');
    });

    it('blocks a new recording until the rollback has settled', async () => {
      let finishUndo!: () => void;
      const undo = vi.fn(() => new Promise<void>((r) => (finishUndo = r)));
      const conflictChecker = vi.fn().mockResolvedValue({ name: 'Zen', reassignable: true });
      const capture = useShortcutCapture({
        onCapture: vi.fn().mockResolvedValue('OS refused'),
        conflictChecker,
        onReassign: vi.fn().mockResolvedValue(undo),
      });
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      const pending = capture.confirmReassign();
      await vi.waitFor(() => expect(undo).toHaveBeenCalled());
      capture.startRecording();
      expect(capture.state.isRecording).toBe(false);
      finishUndo();
      await pending;
      capture.startRecording();
      expect(capture.state.isRecording).toBe(true);
    });

    it('keeps the new binding (no undo) when saving succeeds', async () => {
      const undo = vi.fn();
      const { capture } = setup(vi.fn().mockResolvedValue(undo));
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      await capture.confirmReassign();
      expect(undo).not.toHaveBeenCalled();
    });

    it('cancelReassign leaves the holder alone and resumes recording', async () => {
      const { capture, onCapture, onReassign } = setup();
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.awaitingReassign).toBe(true));
      capture.cancelReassign();
      expect(onReassign).not.toHaveBeenCalled();
      expect(onCapture).not.toHaveBeenCalled();
      expect(capture.state.awaitingReassign).toBe(false);
      expect(capture.state.errorType).toBe('');
      expect(capture.state.isRecording).toBe(true);
    });

    it('a non-reassignable conflict keeps the plain error', async () => {
      const conflictChecker = vi
        .fn()
        .mockResolvedValue({ name: 'Launcher Toggle', reassignable: false });
      const capture = useShortcutCapture({
        onCapture: vi.fn(),
        conflictChecker,
        onReassign: vi.fn(),
      });
      capture.startRecording();
      pressCmdK();
      await vi.waitFor(() => expect(capture.state.errorType).toBe('conflict'));
      expect(capture.state.awaitingReassign).toBe(false);
      expect(capture.state.isRecording).toBe(true);
    });
  });

  it('collapses partialChips to ✦ when all 4 modifiers are held during recording', () => {
    const capture = useShortcutCapture({ onCapture: async () => true });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'Control', code: 'ControlLeft' }));
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'Alt', code: 'AltLeft' }));
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'Shift', code: 'ShiftLeft' }));
    window.dispatchEvent(makeKeyEvent('keydown', { key: 'Meta', code: 'MetaLeft' }));

    expect(capture.partialChips).toEqual(['✦']);
  });

  it('displays Hyper ✦ in displayChips after saving all 4 modifiers', async () => {
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture });
    capture.startRecording();
    window.dispatchEvent(
      makeKeyEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
        metaKey: true,
      }),
    );
    await vi.waitFor(() => {
      expect(capture.displayChips).toEqual(['✦', 'K']);
    });
  });

  it.each([
    { key: 'Enter', code: 'Enter', glyph: '↵' },
    { key: 'Backspace', code: 'Backspace', glyph: '⌫' },
  ])('captures Control+Alt+$key and displays $glyph', async ({ key, code, glyph }) => {
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key, code, ctrlKey: true, altKey: true }));
    await vi.waitFor(() => {
      expect(onCapture).toHaveBeenCalledWith({ modifier: 'Control+Alt', key });
      expect(capture.displayChips).toEqual(['⌃', '⌥', glyph]);
    });
  });

  it.each([
    { key: 'Enter', code: 'Enter' },
    { key: 'Backspace', code: 'Backspace' },
  ])('rejects bare $key with no-modifier', ({ key, code }) => {
    const onCapture = vi.fn().mockResolvedValue(true);
    const capture = useShortcutCapture({ onCapture });
    capture.startRecording();
    window.dispatchEvent(makeKeyEvent('keydown', { key, code }));
    expect(onCapture).not.toHaveBeenCalled();
    expect(capture.state.errorType).toBe('no-modifier');
  });
});

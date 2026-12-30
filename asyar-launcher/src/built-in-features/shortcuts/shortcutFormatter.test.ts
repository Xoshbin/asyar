import { describe, it, expect, beforeEach } from 'vitest';
import {
  toDisplayString,
  toDisplayKeys,
  formatActionShortcutText,
  fromKeyboardEvent,
  parseShortcut,
  isValid,
  isValidKey,
  normalizeShortcut,
  isHyperModifier,
  HYPER_SYMBOL,
  MODIFIER_KEYS,
  CODE_TO_KEY,
  VALID_KEYS,
  MODIFIER_SYMBOL,
  MODIFIER_ORDER,
  KEY_DISPLAY,
  DOM_TO_MODIFIER,
  isBareKeyAllowed,
} from './shortcutFormatter';

beforeEach(() => {
  VALID_KEYS.clear();
  // Populate with common keys used in tests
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
    'F1',
    'F12',
    'F13',
    'F23',
    'F24',
    'Space',
    '/',
    '-',
    'ArrowUp',
    'Home',
    'Enter',
    'Backspace',
  ].forEach((k) => VALID_KEYS.add(k));
});

// ── toDisplayString ───────────────────────────────────────────────────────────

describe('toDisplayString', () => {
  it('converts Super to ⌘', () => {
    expect(toDisplayString('Super+K')).toBe('⌘K');
  });

  it('converts Shift to ⇧', () => {
    expect(toDisplayString('Shift+A')).toBe('⇧A');
  });

  it('converts Alt to ⌥', () => {
    expect(toDisplayString('Alt+Space')).toBe('⌥Space');
  });

  it('converts Control to ⌃', () => {
    expect(toDisplayString('Control+C')).toBe('⌃C');
  });

  it('handles multi-modifier shortcuts', () => {
    expect(toDisplayString('Super+Shift+K')).toBe('⌘⇧K');
  });

  it('removes all + separators', () => {
    expect(toDisplayString('Super+Alt+F')).toBe('⌘⌥F');
  });

  it('leaves plain keys unchanged', () => {
    expect(toDisplayString('K')).toBe('K');
  });

  it('formats Hyper combination (all 4 modifiers) with ✦ glyph', () => {
    expect(toDisplayString('Control+Alt+Shift+Super+A')).toBe('✦A');
    expect(toDisplayString('Super+Shift+Alt+Control+K')).toBe('✦K');
    expect(toDisplayString('Hyper+K')).toBe('✦K');
  });
});

// ── toDisplayKeys ─────────────────────────────────────────────────────────────

describe('toDisplayKeys', () => {
  it('splits a single-modifier shortcut into [symbol, key]', () => {
    expect(toDisplayKeys('Super+K')).toEqual(['⌘', 'K']);
  });

  it('splits a multi-modifier shortcut, one chip per part', () => {
    expect(toDisplayKeys('Super+Shift+K')).toEqual(['⌘', '⇧', 'K']);
  });

  it('collapses all 4 modifiers into the Hyper ✦ chip', () => {
    expect(toDisplayKeys('Control+Alt+Shift+Super+A')).toEqual(['✦', 'A']);
    expect(toDisplayKeys('Super+Shift+Alt+Control+K')).toEqual(['✦', 'K']);
    expect(toDisplayKeys('Hyper+K')).toEqual(['✦', 'K']);
  });

  it('does not collapse when fewer than 4 modifiers are present', () => {
    expect(toDisplayKeys('Control+Alt+Super+A')).toEqual(['⌃', '⌥', '⌘', 'A']);
  });

  it('passes through plain key when no modifier is present', () => {
    expect(toDisplayKeys('K')).toEqual(['K']);
  });

  it('passes through multi-character keys like F12 unchanged', () => {
    expect(toDisplayKeys('Control+F12')).toEqual(['⌃', 'F12']);
  });

  it('maps non-modifier keys with conventional glyphs (Backspace, Enter, Tab, arrows)', () => {
    expect(toDisplayKeys('Super+Backspace')).toEqual(['⌘', '⌫']);
    expect(toDisplayKeys('Enter')).toEqual(['↵']);
    expect(toDisplayKeys('Tab')).toEqual(['⇥']);
    expect(toDisplayKeys('ArrowUp')).toEqual(['↑']);
  });
});

// ── formatActionShortcutText ──────────────────────────────────────────────────

describe('formatActionShortcutText', () => {
  it('formats Mod chords with glyphs and no separator on macOS', () => {
    expect(formatActionShortcutText('Mod+K', 'macos')).toBe('⌘K');
    expect(formatActionShortcutText('Mod+,', 'macos')).toBe('⌘,');
    expect(formatActionShortcutText('Mod+Shift+D', 'macos')).toBe('⌘⇧D');
  });

  it('formats Mod chords with plain labels and + separator on Windows and Linux', () => {
    expect(formatActionShortcutText('Mod+K', 'windows')).toBe('Ctrl+K');
    expect(formatActionShortcutText('Mod+,', 'windows')).toBe('Ctrl+,');
    expect(formatActionShortcutText('Mod+Shift+D', 'windows')).toBe('Ctrl+Shift+D');
    expect(formatActionShortcutText('Mod+K', 'other')).toBe('Ctrl+K');
  });
});

// ── parseShortcut ─────────────────────────────────────────────────────────────

describe('parseShortcut', () => {
  it('splits single-modifier shortcut into [modifier, key]', () => {
    expect(parseShortcut('Super+K')).toEqual(['Super', 'K']);
  });

  it('splits multi-modifier shortcut — key is last part, modifier is rest', () => {
    expect(parseShortcut('Super+Shift+K')).toEqual(['Super+Shift', 'K']);
  });

  it('works with Alt modifier', () => {
    expect(parseShortcut('Alt+Space')).toEqual(['Alt', 'Space']);
  });

  it('works with function keys', () => {
    expect(parseShortcut('Control+F12')).toEqual(['Control', 'F12']);
  });

  it('works with three modifiers', () => {
    expect(parseShortcut('Super+Shift+Alt+X')).toEqual(['Super+Shift+Alt', 'X']);
  });

  it('expands Hyper to canonical 4-way modifier string', () => {
    expect(parseShortcut('Hyper+K')).toEqual(['Control+Alt+Shift+Super', 'K']);
  });
});

// ── isHyperModifier ──────────────────────────────────────────────────────────

describe('isHyperModifier', () => {
  it('returns true when all 4 modifiers are present in a string', () => {
    expect(isHyperModifier('Control+Alt+Shift+Super')).toBe(true);
    expect(isHyperModifier('Super+Shift+Alt+Control')).toBe(true);
    expect(isHyperModifier('Ctrl+Alt+Shift+Super')).toBe(true);
  });

  it('returns true for literal "Hyper"', () => {
    expect(isHyperModifier('Hyper')).toBe(true);
    expect(isHyperModifier(['Hyper'])).toBe(true);
  });

  it('returns true when all 4 modifiers are in an array', () => {
    expect(isHyperModifier(['Control', 'Alt', 'Shift', 'Super'])).toBe(true);
    expect(isHyperModifier(['Super', 'Shift', 'Alt', 'Control'])).toBe(true);
  });

  it('returns false when fewer than 4 modifiers are present', () => {
    expect(isHyperModifier('Control+Alt+Super')).toBe(false);
    expect(isHyperModifier(['Super', 'Shift'])).toBe(false);
    expect(isHyperModifier('Super')).toBe(false);
    expect(isHyperModifier('')).toBe(false);
  });
});

// ── isValid ───────────────────────────────────────────────────────────────────

describe('isValid', () => {
  it('returns true for a valid single-modifier shortcut', () => {
    expect(isValid('Super+K')).toBe(true);
  });

  it('returns true for Hyper shortcut', () => {
    expect(isValid('Hyper+K')).toBe(true);
    expect(isValid('Control+Alt+Shift+Super+K')).toBe(true);
  });

  it('returns true for multi-modifier shortcut', () => {
    expect(isValid('Super+Shift+K')).toBe(true);
  });

  it('returns true with each accepted modifier', () => {
    for (const mod of ['Super', 'Control', 'Alt', 'Shift']) {
      expect(isValid(`${mod}+A`)).toBe(true);
    }
  });

  it('returns true for bare function keys F1 to F24 without modifiers', () => {
    expect(isValid('F1')).toBe(true);
    expect(isValid('F12')).toBe(true);
    expect(isValid('F16')).toBe(true);
    expect(isValid('F24')).toBe(true);
  });

  it('returns false when non-function key has only one part (no modifier)', () => {
    expect(isValid('K')).toBe(false);
    expect(isValid('Space')).toBe(false);
    expect(isValid('A')).toBe(false);
  });

  it('returns false when no recognised modifier is present', () => {
    expect(isValid('Foo+K')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isValid('')).toBe(false);
  });
});

// ── isBareKeyAllowed ─────────────────────────────────────────────────────────

describe('isBareKeyAllowed', () => {
  it('allows F1 through F24', () => {
    for (let i = 1; i <= 24; i++) {
      expect(isBareKeyAllowed(`F${i}`)).toBe(true);
    }
  });

  it('rejects alphanumeric and special keys', () => {
    expect(isBareKeyAllowed('A')).toBe(false);
    expect(isBareKeyAllowed('Space')).toBe(false);
    expect(isBareKeyAllowed('Enter')).toBe(false);
    expect(isBareKeyAllowed('F0')).toBe(false);
    expect(isBareKeyAllowed('F25')).toBe(false);
    expect(isBareKeyAllowed('F99')).toBe(false);
  });
});

// ── fromKeyboardEvent ─────────────────────────────────────────────────────────

function makeEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: 'a',
    code: 'KeyA',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('fromKeyboardEvent', () => {
  it('returns null when the pressed key is a modifier key', () => {
    for (const key of MODIFIER_KEYS) {
      expect(fromKeyboardEvent(makeEvent({ key }))).toBeNull();
    }
  });

  it('builds Super+K from metaKey + k', () => {
    expect(fromKeyboardEvent(makeEvent({ key: 'k', code: 'KeyK', metaKey: true }))).toBe('Super+K');
  });

  it('builds Control+C from ctrlKey + c', () => {
    expect(fromKeyboardEvent(makeEvent({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(
      'Control+C',
    );
  });

  it('builds Alt+Space from altKey + space', () => {
    expect(fromKeyboardEvent(makeEvent({ key: ' ', code: 'Space', altKey: true }))).toBe(
      'Alt+Space',
    );
  });

  it('builds Shift+A from shiftKey + a', () => {
    expect(fromKeyboardEvent(makeEvent({ key: 'A', code: 'KeyA', shiftKey: true }))).toBe(
      'Shift+A',
    );
  });

  it('combines multiple modifiers in correct order (Super > Control > Alt > Shift)', () => {
    const result = fromKeyboardEvent(
      makeEvent({ key: 'k', code: 'KeyK', metaKey: true, shiftKey: true }),
    );
    expect(result).toBe('Super+Shift+K');
  });

  it('builds Super+Shift+F23 from Copilot key event', () => {
    const result = fromKeyboardEvent(
      makeEvent({ key: 'F23', code: 'F23', metaKey: true, shiftKey: true }),
    );
    expect(result).toBe('Super+Shift+F23');
  });

  it('uses event.code to resolve physical key, ignoring Shift modification', () => {
    // Shift + / produces '?' as event.key but code is still 'Slash'
    const result = fromKeyboardEvent(makeEvent({ key: '?', code: 'Slash', shiftKey: true }));
    expect(result).toBe('Shift+/');
  });

  it('returns just the key with no modifiers held', () => {
    expect(fromKeyboardEvent(makeEvent({ key: 'a', code: 'KeyA' }))).toBe('A');
  });

  it('falls back to event.key when code is not mapped', () => {
    expect(fromKeyboardEvent(makeEvent({ key: 'x', code: 'UnknownCode' }))).toBe('X');
  });
});

// ── isValidKey ────────────────────────────────────────────────────────────────

describe('isValidKey', () => {
  it('accepts letters', () => {
    expect(isValidKey('A')).toBe(true);
    expect(isValidKey('Z')).toBe(true);
  });

  it('accepts digits', () => {
    expect(isValidKey('0')).toBe(true);
    expect(isValidKey('9')).toBe(true);
  });

  it('accepts function keys', () => {
    expect(isValidKey('F1')).toBe(true);
    expect(isValidKey('F12')).toBe(true);
    expect(isValidKey('F13')).toBe(true);
    expect(isValidKey('F23')).toBe(true);
    expect(isValidKey('F24')).toBe(true);
  });

  it('accepts Space', () => {
    expect(isValidKey('Space')).toBe(true);
  });

  it('accepts punctuation keys', () => {
    expect(isValidKey('/')).toBe(true);
    expect(isValidKey('-')).toBe(true);
  });

  it('accepts navigation keys', () => {
    expect(isValidKey('ArrowUp')).toBe(true);
    expect(isValidKey('Home')).toBe(true);
  });

  it('accepts Enter', () => {
    expect(isValidKey('Enter')).toBe(true);
  });

  it('accepts Backspace', () => {
    expect(isValidKey('Backspace')).toBe(true);
  });

  it('rejects Tab', () => {
    expect(isValidKey('Tab')).toBe(false);
  });

  it('rejects arbitrary strings', () => {
    expect(isValidKey('foo')).toBe(false);
  });
});

// ── normalizeShortcut ─────────────────────────────────────────────────────────

describe('normalizeShortcut', () => {
  it('replaces Ctrl with Control', () => {
    expect(normalizeShortcut('Ctrl+K')).toBe('Control+K');
  });

  it('normalizes Hyper to canonical 4-modifier string', () => {
    expect(normalizeShortcut('Hyper+K')).toBe('Control+Alt+Shift+Super+K');
  });

  it('leaves Control unchanged', () => {
    expect(normalizeShortcut('Control+K')).toBe('Control+K');
  });

  it('handles multi-modifier with Ctrl', () => {
    expect(normalizeShortcut('Ctrl+Shift+A')).toBe('Control+Shift+A');
  });

  it('does not affect non-modifier occurrences', () => {
    expect(normalizeShortcut('Super+K')).toBe('Super+K');
  });
});

// ── Constants ─────────────────────────────────────────────────────────────────

describe('constants', () => {
  it('CODE_TO_KEY maps all letter codes', () => {
    for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      expect(CODE_TO_KEY[`Key${ch}`]).toBe(ch);
    }
  });

  it('CODE_TO_KEY maps digit codes', () => {
    for (let i = 0; i <= 9; i++) {
      expect(CODE_TO_KEY[`Digit${i}`]).toBe(String(i));
    }
  });

  it('CODE_TO_KEY maps function keys F1 through F24', () => {
    for (let i = 1; i <= 24; i++) {
      expect(CODE_TO_KEY[`F${i}`]).toBe(`F${i}`);
    }
  });

  it('CODE_TO_KEY maps punctuation codes', () => {
    expect(CODE_TO_KEY['Slash']).toBe('/');
    expect(CODE_TO_KEY['Minus']).toBe('-');
  });

  it('VALID_KEYS includes Enter and Backspace, but not Tab', () => {
    expect(VALID_KEYS.has('Enter')).toBe(true);
    expect(VALID_KEYS.has('Backspace')).toBe(true);
    expect(VALID_KEYS.has('Tab')).toBe(false);
  });

  it('MODIFIER_SYMBOL has all four modifiers', () => {
    expect(Object.keys(MODIFIER_SYMBOL)).toEqual(['Super', 'Shift', 'Alt', 'Control']);
  });

  it('MODIFIER_ORDER follows Apple HIG', () => {
    expect(MODIFIER_ORDER).toEqual(['Control', 'Alt', 'Shift', 'Super']);
  });

  it('KEY_DISPLAY maps arrow keys, Enter, and Backspace to symbols', () => {
    expect(KEY_DISPLAY['ArrowUp']).toBe('↑');
    expect(KEY_DISPLAY['ArrowRight']).toBe('→');
    expect(KEY_DISPLAY['Enter']).toBe('↵');
    expect(KEY_DISPLAY['Backspace']).toBe('⌫');
  });

  it('DOM_TO_MODIFIER maps Meta to Super', () => {
    expect(DOM_TO_MODIFIER['Meta']).toBe('Super');
  });
});

describe('toDisplayKeys with the platform-neutral Mod modifier', () => {
  it('renders Mod as ⌘ on macOS', () => {
    expect(toDisplayKeys('Mod+N', 'macos')).toEqual(['⌘', 'N']);
    expect(toDisplayKeys('Mod+Alt+Shift+C', 'macos')).toEqual(['⌘', '⌥', '⇧', 'C']);
  });

  it('renders Mod as Ctrl, with named modifiers, on Windows and Linux', () => {
    expect(toDisplayKeys('Mod+N', 'windows')).toEqual(['Ctrl', 'N']);
    expect(toDisplayKeys('Mod+Alt+Shift+C', 'other')).toEqual(['Ctrl', 'Alt', 'Shift', 'C']);
  });

  it('renders a comma key, dot, and Enter-family chords', () => {
    expect(toDisplayKeys('Mod+Shift+,', 'macos')).toEqual(['⌘', '⇧', ',']);
    expect(toDisplayKeys('Mod+.', 'macos')).toEqual(['⌘', '.']);
    expect(toDisplayKeys('Mod+.', 'windows')).toEqual(['Ctrl', '.']);
    expect(toDisplayKeys('Enter', 'macos')).toEqual(['↵']);
    expect(toDisplayKeys('Mod+Enter', 'macos')).toEqual(['⌘', '↵']);
    expect(toDisplayKeys('Mod+Enter', 'windows')).toEqual(['Ctrl', '↵']);
    expect(toDisplayKeys('Alt+Enter', 'macos')).toEqual(['⌥', '↵']);
    expect(toDisplayKeys('Alt+Enter', 'windows')).toEqual(['Alt', '↵']);
    expect(toDisplayKeys('Control+Mod+Enter', 'macos')).toEqual(['⌃', '⌘', '↵']);
    expect(toDisplayKeys('Mod+Shift+Enter', 'windows')).toEqual(['Ctrl', 'Shift', '↵']);
  });

  it('renders approved destructive delete chords per platform', () => {
    expect(toDisplayKeys('Control+X', 'macos')).toEqual(['⌃', 'X']);
    expect(toDisplayKeys('Control+X', 'windows')).toEqual(['Ctrl', 'X']);
    expect(toDisplayKeys('Control+X', 'other')).toEqual(['Ctrl', 'X']);
    expect(toDisplayKeys('Control+Shift+X', 'macos')).toEqual(['⌃', '⇧', 'X']);
    expect(toDisplayKeys('Control+Shift+X', 'windows')).toEqual(['Ctrl', 'Shift', 'X']);
    expect(toDisplayKeys('Control+Shift+X', 'other')).toEqual(['Ctrl', 'Shift', 'X']);
  });

  it('renders a bare F-key unchanged', () => {
    expect(toDisplayKeys('F5', 'macos')).toEqual(['F5']);
  });

  it('keeps rendering physical-modifier shortcuts as before', () => {
    expect(toDisplayKeys('Super+Shift+K')).toEqual(['⌘', '⇧', 'K']);
  });
});

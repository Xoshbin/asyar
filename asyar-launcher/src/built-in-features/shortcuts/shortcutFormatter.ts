import { getHostPlatform, type HostPlatform } from '../../lib/keyboard/hostPlatform';

export const MODIFIER_KEYS = ['Meta', 'Shift', 'Alt', 'Control'];

export const DOM_TO_MODIFIER: Record<string, string> = {
  Meta: 'Super',
  Shift: 'Shift',
  Alt: 'Alt',
  Control: 'Control',
};

export const MODIFIER_ORDER = ['Control', 'Alt', 'Shift', 'Super'];

export const HYPER_SYMBOL = '✦';
export const HYPER_MODIFIERS = 'Control+Alt+Shift+Super';

export const MODIFIER_SYMBOL: Record<string, string> = {
  Super: '⌘',
  Shift: '⇧',
  Alt: '⌥',
  Control: '⌃',
};

export function isHyperModifier(modifier: string | string[]): boolean {
  if (!modifier) return false;
  const rawParts = Array.isArray(modifier) ? modifier : modifier.split('+');
  if (rawParts.length === 1 && rawParts[0].trim() === 'Hyper') return true;
  const parts = rawParts.map((s) => {
    const trimmed = s.trim();
    if (trimmed === 'Ctrl') return 'Control';
    if (trimmed === 'Meta') return 'Super';
    return trimmed;
  });
  return (
    parts.includes('Control') &&
    parts.includes('Alt') &&
    parts.includes('Shift') &&
    parts.includes('Super')
  );
}

const KEY_SYMBOL: Record<string, string> = {
  Backspace: '⌫',
  Delete: '⌦',
  Enter: '↵',
  Tab: '⇥',
  Escape: '⎋',
  Space: '␣',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

export const CODE_TO_KEY: Record<string, string> = {
  KeyA: 'A',
  KeyB: 'B',
  KeyC: 'C',
  KeyD: 'D',
  KeyE: 'E',
  KeyF: 'F',
  KeyG: 'G',
  KeyH: 'H',
  KeyI: 'I',
  KeyJ: 'J',
  KeyK: 'K',
  KeyL: 'L',
  KeyM: 'M',
  KeyN: 'N',
  KeyO: 'O',
  KeyP: 'P',
  KeyQ: 'Q',
  KeyR: 'R',
  KeyS: 'S',
  KeyT: 'T',
  KeyU: 'U',
  KeyV: 'V',
  KeyW: 'W',
  KeyX: 'X',
  KeyY: 'Y',
  KeyZ: 'Z',
  Digit0: '0',
  Digit1: '1',
  Digit2: '2',
  Digit3: '3',
  Digit4: '4',
  Digit5: '5',
  Digit6: '6',
  Digit7: '7',
  Digit8: '8',
  Digit9: '9',
  Space: 'Space',
  F1: 'F1',
  F2: 'F2',
  F3: 'F3',
  F4: 'F4',
  F5: 'F5',
  F6: 'F6',
  F7: 'F7',
  F8: 'F8',
  F9: 'F9',
  F10: 'F10',
  F11: 'F11',
  F12: 'F12',
  F13: 'F13',
  F14: 'F14',
  F15: 'F15',
  F16: 'F16',
  F17: 'F17',
  F18: 'F18',
  F19: 'F19',
  F20: 'F20',
  F21: 'F21',
  F22: 'F22',
  F23: 'F23',
  F24: 'F24',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
};

// Initially empty set, populated by shortcutService from Rust at startup
export const VALID_KEYS = new Set<string>();

export async function initValidKeys(): Promise<void> {
  if (VALID_KEYS.size > 0) return; // idempotent
  const { getValidShortcutKeys } = await import('../../lib/ipc/commands');
  const keys = await getValidShortcutKeys().catch(() => []);
  for (const key of keys) VALID_KEYS.add(key);
}

export const KEY_DISPLAY: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: '↵',
  Backspace: '⌫',
};

export function isValidKey(key: string): boolean {
  return VALID_KEYS.has(key);
}

export function toDisplayString(s: string): string {
  if (!s) return '';
  const parts = s.split('+');
  if (parts.length > 1) {
    const key = parts[parts.length - 1];
    const modifiers = parts.slice(0, -1);
    if (isHyperModifier(modifiers)) {
      return `${HYPER_SYMBOL}${key}`;
    }
  }
  return s
    .replace('Super', '⌘')
    .replace('Shift', '⇧')
    .replace('Alt', '⌥')
    .replace('Control', '⌃')
    .replace(/\+/g, '');
}

/** Modifier keycaps on platforms where ⌘/⌥/⇧ glyphs are not the convention. */
const PLAIN_MODIFIER_LABEL: Record<string, string> = {
  Mod: 'Ctrl',
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift',
};

const PLATFORM_ADAPTIVE_ACTION_CHORDS = new Set(['Alt+Enter', 'Control+X', 'Control+Shift+X']);

/**
 * Splits a `Super+Shift+K` shortcut into per-chip glyphs: `['⌘', '⇧', 'K']`.
 *
 * An action shortcut (using `Mod` or one of the canonical cross-platform action
 * chords) renders for `platform`: ⌘⌥⇧⌃ glyphs on macOS, `Ctrl`/`Alt`/`Shift`
 * keycaps elsewhere. Physical-modifier shortcuts (user-assigned global hotkeys)
 * are unaffected.
 */
export function toDisplayKeys(s: string, platform: HostPlatform = getHostPlatform()): string[] {
  if (!s) return [];
  const parts = s.split('+');
  if (parts.length === 1) {
    const key = parts[0];
    return [KEY_SYMBOL[key] ?? key];
  }
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  if (isHyperModifier(modifiers)) {
    return [HYPER_SYMBOL, KEY_SYMBOL[key] ?? key];
  }
  if (modifiers.includes('Mod') || PLATFORM_ADAPTIVE_ACTION_CHORDS.has(s)) {
    const glyphs = platform === 'macos';
    const caps = modifiers.map((m) =>
      glyphs ? (m === 'Mod' ? '⌘' : (MODIFIER_SYMBOL[m] ?? m)) : (PLAIN_MODIFIER_LABEL[m] ?? m),
    );
    return [...caps, KEY_SYMBOL[key] ?? key];
  }
  return s.split('+').map((part) => MODIFIER_SYMBOL[part] ?? KEY_SYMBOL[part] ?? part);
}

/**
 * Formats an action shortcut chord as inline text for the current platform:
 * e.g. `⌘K` / `⌘⇧D` on macOS, `Ctrl+K` / `Ctrl+Shift+D` on Windows and Linux.
 */
export function formatActionShortcutText(
  s: string,
  platform: HostPlatform = getHostPlatform(),
): string {
  const keys = toDisplayKeys(s, platform);
  return platform === 'macos' ? keys.join('') : keys.join('+');
}

/** The physical key of a keydown event, unaffected by Shift/Alt. */
export function keyFromEvent(e: KeyboardEvent): string {
  // Use event.code for physical key mapping (unaffected by Shift)
  const mapped = e.code ? CODE_TO_KEY[e.code] : undefined;
  if (mapped) return mapped;
  let key = e.key;
  if (key === ' ' || key === 'Spacebar') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  return key;
}

export function fromKeyboardEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.includes(e.key)) {
    return null;
  }

  const parts: string[] = [];
  if (e.metaKey) parts.push('Super');
  if (e.ctrlKey) parts.push('Control');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  parts.push(keyFromEvent(e));
  return parts.join('+');
}

export function parseShortcut(s: string): [string, string] {
  const parts = s.split('+');
  const key = parts.pop()!;
  const modifier = parts.join('+');
  if (modifier === 'Hyper') {
    return [HYPER_MODIFIERS, key];
  }
  return [modifier, key];
}

export function isBareKeyAllowed(key: string): boolean {
  return /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}

export function isValid(s: string): boolean {
  if (isBareKeyAllowed(s)) {
    return true;
  }
  const parts = s.split('+');
  return (
    parts.length >= 2 &&
    parts.some((p) => ['Super', 'Control', 'Alt', 'Shift', 'Hyper'].includes(p))
  );
}

/** Normalize a shortcut string so `Ctrl` → `Control`, `Hyper` → 4-way modifier, and modifiers are in canonical order. */
export function normalizeShortcut(s: string): string {
  const expanded = s.replace(/\bHyper\b/g, HYPER_MODIFIERS);
  const parts = expanded.replace(/\bCtrl\b/g, 'Control').split('+');
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  modifiers.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
  return [...modifiers, key].join('+');
}

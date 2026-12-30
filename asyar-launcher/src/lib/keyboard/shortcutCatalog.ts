import { t } from '../../services/i18n';
import { toDisplayKeys } from '../../built-in-features/shortcuts/shortcutFormatter';
/**
 * Human-readable catalog of launcher-global keyboard shortcuts.
 *
 * SOURCE OF TRUTH for the in-app Help cheat sheet and the user guide. The
 * *behavior* of these shortcuts lives in the handler functions in
 * `launcherKeyboard.ts`; this catalog is the *documentation* of them. When you
 * add or change a global binding there, update this list so the cheat sheet and
 * the guide stay in sync. The shortcutCatalog.test.ts guard checks the shape.
 *
 * The global show/hide hotkey is user-configurable (Settings → Shortcuts) and
 * is rendered separately by the Help view, so it is intentionally not listed
 * here. ⌘Q is intentionally omitted — Asyar blocks it; users quit via the
 * "Quit Asyar" command.
 */
export interface ShortcutEntry {
  /** Display tokens, rendered as individual keycaps, e.g. ['⌘', 'K'] or ['Ctrl', 'K']. */
  keys: string[];
  /** What the shortcut does, in plain language. */
  label: string;
  /** Where it applies. */
  scope: 'global' | 'view' | 'context';
}

export const LAUNCHER_SHORTCUTS: readonly ShortcutEntry[] = [
  {
    get keys() {
      return toDisplayKeys('Mod+,');
    },
    get label() {
      return t('shortcuts_help.open_settings');
    },
    scope: 'global',
  },
  {
    get keys() {
      return toDisplayKeys('Mod+K');
    },
    get label() {
      return t('shortcuts_help.toggle_actions');
    },
    scope: 'global',
  },
  {
    get keys() {
      return toDisplayKeys('Mod+P');
    },
    get label() {
      return t('shortcuts_help.toggle_dropdown');
    },
    scope: 'global',
  },
  {
    keys: ['Tab'],
    get label() {
      return t('shortcuts_help.tab');
    },
    scope: 'global',
  },
  {
    keys: ['↑', '↓'],
    get label() {
      return t('shortcuts_help.move');
    },
    scope: 'global',
  },
  {
    keys: ['Enter'],
    get label() {
      return t('shortcuts_help.run');
    },
    scope: 'global',
  },
  {
    keys: ['Esc'],
    get label() {
      return t('shortcuts_help.escape');
    },
    scope: 'global',
  },
  {
    keys: ['⌫'],
    get label() {
      return t('shortcuts_help.backspace');
    },
    scope: 'view',
  },
] as const;

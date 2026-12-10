import type { OnboardingStepKind } from '../../lib/ipc/commands';
import agentsIcon from '../../built-in-features/agents/assets/icon.png';
import clipboardIcon from '../../built-in-features/clipboard-history/assets/icon.png';
import fileSearchIcon from '../../built-in-features/file-search/assets/icon.png';
import settingsIcon from '../../built-in-features/settings/assets/icon.png';
import shortcutsIcon from '../../built-in-features/shortcuts/assets/icon.png';
import snippetsIcon from '../../built-in-features/snippets/assets/icon.png';
import walkthroughIcon from '../../built-in-features/walkthrough/assets/icon.png';
import windowIcon from '../../built-in-features/window-management/assets/icon.png';

/** Glyph shown in each step's icon tile; `null` shows the app logo instead. */
export const STEP_GLYPHS: Record<OnboardingStepKind, string | null> = {
  welcome: null,
  aiSetup: 'sparkles',
  features: 'layers',
  clipboard: 'clipboard',
  snippets: 'snippets',
  emoji: 'type',
  ai: 'sparkles',
  files: 'folder-search',
  window: 'window',
  personalize: 'palette',
  permissions: 'lock',
  cheatSheet: 'keyboard',
};

/** Built-in feature squircle icon shown in the stage header when available. */
export const STEP_ICONS: Partial<Record<OnboardingStepKind, string>> = {
  aiSetup: agentsIcon,
  features: walkthroughIcon,
  clipboard: clipboardIcon,
  snippets: snippetsIcon,
  ai: agentsIcon,
  files: fileSearchIcon,
  window: windowIcon,
  personalize: settingsIcon,
  cheatSheet: shortcutsIcon,
};

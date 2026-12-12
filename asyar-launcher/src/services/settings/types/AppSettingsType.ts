import type { ProviderId, ProviderConfig } from '../../ai/IProviderPlugin';
import type { ListDensity, ListDensityPreset } from '../../../lib/launcher/listDensity';

// Re-export for consumers that import from here
export type { ProviderId, ProviderConfig };
export type PopToRootDelay = 'immediately' | '10s' | '1m' | '5m' | 'never';

// Define settings structure
export interface AppSettings {
  general: {
    startAtLogin: boolean;
    showDockIcon: boolean;
    showTrayIcon: boolean;
    /**
     * @deprecated `'close-window'` resolves to `'go-back'`; remove in 0.2.0.
     * Still accepted for stored and synchronized settings from older versions.
     */
    escapeInViewBehavior?: 'go-back' | 'close-window' | 'hide-and-reset';
    popToRootDelay?: PopToRootDelay;
  };
  search: {
    searchApplications: boolean;
    searchSystemPreferences: boolean;
    fuzzySearch: boolean;
    enableExtensionSearch: boolean;
    additionalScanPaths: string[];
    applicationEnabled: Record<string, boolean>;
  };
  shortcut: {
    modifier: string;
    key: string;
  };
  appearance: {
    theme: 'system' | 'light' | 'dark';
    launchView: 'default' | 'compact';
    /** Compact mode only: hide the Show More bar below the search header. */
    hideCompactShowMore?: boolean;
    /** Hide the dot under the icon of running apps in search results. */
    hideRunningIndicator?: boolean;
    hudFollowCursor?: boolean;
    /** Absent means glass: actions float in capsules over a list that scrolls under them. */
    footerStyle?: 'glass' | 'classic';
    windowWidth: number;
    windowHeight: number;
    activeTheme?: string | null;
    uiScale?: number;
    listDensity?: ListDensityPreset;
    customListDensity?: ListDensity;
    /** Glass surface opacity in percent (0–100); unset keeps the platform default. */
    windowOpacity?: number;
  };
  extensions: {
    enabled: Record<string, boolean>;
    autoUpdate?: boolean;
  };
  onboarding: {
    completed: boolean;
  };
  feedback?: FeedbackSettings;
  updates?: {
    channel: 'stable' | 'beta';
    autoCheck: boolean;
    lastSeenVersion?: string;
  };
  user?: {
    id?: string;
    name?: string;
    email?: string;
    avatarUrl?: string;
    syncEnabled?: boolean;
    lastSynced?: number;
    recoveryPhraseDismissed?: boolean;
  };
  ai: AISettings;
  developer?: DeveloperSettings;
  privacy: PrivacySettings;
  fileSearch: FileSearchSettings;
  clipboardHistory?: ClipboardHistorySettings;
  scripts: ScriptsSettings;
}

export interface ScriptsSettings {
  /** Show a system notification when a script finishes successfully. Failures always notify. */
  notifyOnSuccess: boolean;
  /** Keep a "Done" row in the launcher after a successful script. Failures are always kept. */
  keepSuccessfulInLauncher: boolean;
}

export interface ClipboardHistorySettings {
  /** Time-to-live in milliseconds; non-favorites older than this are evicted on
   *  every clipboard capture. Use -1 to mean "keep forever" (practically 90 days). */
  retentionMs: number;
}

export interface FeedbackSettings {
  promptSeen?: boolean;
  firstLaunchDate?: string;
  spreadPromptSeen?: boolean;
}

export interface FileSearchSettings {
  enabled: boolean;
  rootSearchEnabled: boolean;
  /** Absolute paths to index. Empty ⇒ Rust defaults to $HOME. */
  includeRoots: string[];
  /** Extra exclude patterns layered on top of the built-in defaults. */
  excludePatterns: string[];
  indexHidden: boolean;
  /** Extra globs hiding files from the File Search view's "recent files"
   * list, on top of the built-in defaults in Rust. Matched against the file
   * name and every parent folder name. */
  recentIgnorePatterns: string[];
  /** Contributed remote/cloud file search providers toggle state (`${extensionId}:${providerId}` -> boolean). */
  providerStates?: Record<string, boolean>;
}

export type CrashReportMode = 'off' | 'ask' | 'auto';
export type UsageShareMode = 'off' | 'ask' | 'auto';

export interface PrivacySettings {
  crashReportMode: CrashReportMode;
  usageShareMode: UsageShareMode;
}

export interface DeveloperSettings {
  /** Master toggle — gates all developer features */
  enabled: boolean;
  /** Show the DevEx Inspector panel in the main launcher */
  showInspector: boolean;
  /** Enable verbose extension logging */
  verboseLogging: boolean;
  /** Record IPC/RPC traces for the inspector */
  tracing: boolean;
  /** Allow sideloading extensions from local files */
  allowSideloading: boolean;
}

export type BuiltinWebSearchEngine = 'duckduckgo' | 'searxng';
export type ExtensionWebSearchEngineId = `ext:${string}:${string}`;
export type WebSearchEngine = BuiltinWebSearchEngine | ExtensionWebSearchEngineId | (string & {});

export interface WebSearchSettings {
  engine: WebSearchEngine;
  baseUrl?: string;
}

export type WebReaderEngine = 'builtin' | string;

export interface WebReaderSettings {
  reader: WebReaderEngine;
  baseUrl?: string;
}

export interface AISettings {
  providers: Record<string, ProviderConfig>;
  temperature: number;
  maxTokens: number;
  defaultAgentId: string | null;
  tabContinuesLastThread: boolean;
  /** Maximum conversation threads retained in history. 0 means unlimited. Default is 100. */
  historyRetentionCap: number;
  webSearch?: WebSearchSettings;
  webReader?: WebReaderSettings;
}

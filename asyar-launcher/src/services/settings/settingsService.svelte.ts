import { Store, load } from '@tauri-apps/plugin-store';
import { logService } from '../log/logService';
import { appDataDir, join } from '@tauri-apps/api/path';
import { getVersion } from '@tauri-apps/api/app';
import * as commands from '../../lib/ipc/commands';
import type { ISettingsService } from './interfaces/ISettingsService';
import type { AppSettings, AISettings } from './types/AppSettingsType';
import { createPersistence } from '../../lib/persistence/extensionStore';

// Default settings.
//
// CONTRACT: Rust's `read_launch_view` in `src-tauri/src/lib.rs` parses the
// path `settings → appearance → launchView` from `settings.dat` to seed
// compact-launcher geometry before panel.show(). Renaming `appearance` or
// `launchView` here silently breaks that seed — the Rust-side test
// `parse_launch_view` and the TS `rust read_launch_view contract` describe
// block guard both ends.
// `AppSettings['updates']` is optional, so spreading `DEFAULT_SETTINGS.updates`
// directly would widen every field to optional and drop the required
// `autoCheck`. Keeping the defaults in their own complete constant lets the
// channel auto-detection below spread them safely.
const DEFAULT_UPDATE_SETTINGS: NonNullable<AppSettings['updates']> = {
  channel: 'stable',
  autoCheck: true,
};

const DEFAULT_SETTINGS: AppSettings = {
  general: {
    startAtLogin: false,
    showDockIcon: false,
    showTrayIcon: true,
    escapeInViewBehavior: 'go-back',
    popToRootDelay: '1m',
  },
  search: {
    searchApplications: true,
    searchSystemPreferences: true,
    fuzzySearch: true,
    enableExtensionSearch: false, // Off by default
    additionalScanPaths: [],
    applicationEnabled: {},
  },
  shortcut: {
    modifier: 'Alt',
    key: 'Space',
  },
  appearance: {
    theme: 'system',
    launchView: 'default',
    windowWidth: 800,
    windowHeight: 600,
    uiScale: 1,
  },
  extensions: {
    enabled: {},
    autoUpdate: true,
  },
  onboarding: {
    completed: false,
  },
  feedback: {
    promptSeen: false,
  },
  updates: DEFAULT_UPDATE_SETTINGS,
  ai: {
    providers: {
      openai: { enabled: false },
      anthropic: { enabled: false },
      google: { enabled: false },
      ollama: { enabled: false },
      openrouter: { enabled: false },
      custom: { enabled: false },
    },
    temperature: 0.7,
    maxTokens: 2048,
    defaultAgentId: null,
    tabContinuesLastThread: false,
    historyRetentionCap: 100,
    webSearch: {
      engine: 'duckduckgo',
    },
  } satisfies AISettings,
  developer: {
    enabled: false,
    showInspector: false,
    verboseLogging: false,
    tracing: false,
    allowSideloading: false,
  },
  privacy: {
    crashReportMode: 'off',
    usageShareMode: 'off',
  },
  user: {
    syncEnabled: true,
  },
  fileSearch: {
    enabled: true,
    rootSearchEnabled: true,
    includeRoots: [],
    excludePatterns: [],
    indexHidden: false,
    recentIgnorePatterns: [],
  },
  clipboardHistory: {
    retentionMs: 90 * 24 * 60 * 60 * 1000, // 90 days
  },
  scripts: { notifyOnSuccess: true, keepSuccessfulInLauncher: true },
};

/** Returns the canonical settings store path shared by every window. */
export async function settingsStorePath(): Promise<string> {
  return join(await appDataDir(), 'settings.dat');
}

// Settings service implementation
class SettingsService implements ISettingsService {
  private store: Store | null = null;
  private storeFilePath = 'settings.dat';

  // Svelte 5 reactive state
  public currentSettings = $state<AppSettings>(DEFAULT_SETTINGS);
  // Flips true once the store has loaded (or been confirmed absent). Gate any
  // UI that branches on settings so DEFAULT_SETTINGS doesn't flash through
  // before the real values arrive.
  public initialized = $state(false);

  // Guard against reacting to our own saves in the onChange callback
  private isSaving = false;
  // Tauri delivers `store://change` asynchronously, after `store.save()` has
  // resolved and `isSaving` is already false. Local writes therefore also open
  // a short window in which onChange echoes are ignored.
  private ignoreOnChangeUntil = 0;
  private static readonly SELF_ECHO_WINDOW_MS = 300;

  private markSelfWrite() {
    this.ignoreOnChangeUntil = Date.now() + SettingsService.SELF_ECHO_WINDOW_MS;
  }

  /**
   * Initialize the settings service AND the system shortcuts
   */
  async init() {
    if (this.initialized) return true;

    try {
      // path.join, not string concat: appDataDir's trailing slash isn't
      // guaranteed across Tauri versions, and without it JS silently writes
      // to `<identifier>settings.dat` at the parent dir while Rust reads the
      // canonical `<appDir>/settings.dat` — two sides, two files.
      try {
        this.storeFilePath = await settingsStorePath();
        this.store = await load(this.storeFilePath);
      } catch (storeError) {
        logService.error(`Failed to create store: ${storeError}`);
        // Try fallback with simple path
        this.store = await load('settings.dat');
        logService.info('Using fallback store path');
      }

      // Load settings from persistent storage
      const storedRaw = await this.store.get<AppSettings>('settings');
      await this.load();

      // Propagate settings changes made in other windows (e.g. the settings window)
      // into this window's reactive state without triggering a save loop.
      this.store.onChange((key, value) => {
        if (this.isSaving || Date.now() < this.ignoreOnChangeUntil) return;
        if (key === 'settings' && value) {
          this.currentSettings = this.mergeWithDefaults(value);
        }
      });

      this.initialized = true;

      // Auto-detect update channel on first launch (storedRaw is null) or when
      // upgrading from old settings that lacked the 'updates' key. Only fires once.
      if (!storedRaw || (storedRaw as Partial<AppSettings>).updates === undefined) {
        try {
          const version = await getVersion();
          if (/-/.test(version)) {
            this.currentSettings.updates = { ...DEFAULT_UPDATE_SETTINGS, channel: 'beta' };
            await this.save();
          }
        } catch {
          // Non-fatal: version detection failed, keep stable default
        }
      }

      // Ensure autostart state matches settings
      try {
        await this.syncAutostart();
      } catch (autostartError) {
        logService.error(`Autostart sync failed: ${autostartError}`);
      }

      // Initialize the system shortcut based on settings
      await this.syncShortcut();

      // Sync Dock and Tray visibility based on settings
      await this.syncDockVisibility();
      await this.syncTrayVisibility();

      return true;
    } catch (error) {
      logService.error(`Failed to initialize settings: ${error}`);
      this.currentSettings = DEFAULT_SETTINGS;
      return false;
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Load settings from persistent storage
   */
  async load() {
    try {
      if (!this.store) {
        throw new Error('Store is not initialized');
      }

      const storedSettings = await this.store.get<AppSettings>('settings');
      if (storedSettings) {
        // ── Migration: wipe old flat AI settings ──────────────────────────────
        // If the stored ai section has the old string 'provider' key, it's the
        // legacy schema. Wipe it entirely and clear conversation history.
        const storedAi = (storedSettings as any).ai;
        if (storedAi && typeof storedAi.provider === 'string') {
          logService.info('AI settings migration: wiping legacy flat schema and clearing history');
          (storedSettings as any).ai = DEFAULT_SETTINGS.ai;
          // Clear conversation history dat file
          try {
            const historyPersistence = createPersistence<unknown[]>(
              'asyar:ai-history',
              'ai-history.dat',
            );
            await historyPersistence.save([]);
          } catch (histErr) {
            logService.warn(`Failed to clear AI history during migration: ${histErr}`);
          }
        }
        // Merge with defaults to ensure all fields exist
        this.currentSettings = this.mergeWithDefaults(storedSettings);
      } else {
        await this.save();
      }
    } catch (error) {
      logService.error(`Failed to load settings: ${error}`);
      throw error;
    }
  }

  /**
   * Save current settings to persistent storage
   */
  async save() {
    this.isSaving = true;
    this.markSelfWrite();
    try {
      if (!this.store) {
        throw new Error('Store is not initialized');
      }

      await this.store.set('settings', $state.snapshot(this.currentSettings));
      await this.store.save();
      return true;
    } catch (error) {
      logService.error(`Failed to save settings: ${error}`);
      return false;
    } finally {
      this.isSaving = false;
      this.markSelfWrite();
    }
  }

  /**
   * Get the current settings
   */
  getSettings(): AppSettings {
    return this.currentSettings;
  }

  /**
   * Update a specific section of settings
   */
  async updateSettings<K extends keyof AppSettings>(
    section: K,
    values: Partial<AppSettings[K]>,
  ): Promise<boolean> {
    try {
      // Update reactive state
      this.currentSettings[section] = {
        ...this.currentSettings[section],
        ...values,
      } as AppSettings[K];

      // Special handling for certain settings
      if (section === 'general') {
        if ('startAtLogin' in values) {
          try {
            await this.syncAutostart();
          } catch (error) {
            logService.error(`Failed to sync autostart: ${error}`);
          }
        }
        if ('showDockIcon' in values) {
          await this.syncDockVisibility();
        }
        if ('showTrayIcon' in values) {
          await this.syncTrayVisibility();
        }
      }

      // Save updated settings
      return await this.save();
    } catch (error) {
      logService.error(`Failed to update ${String(section)} settings: ${error}`);
      return false;
    }
  }

  /**
   * Subscribe to settings changes.
   *
   * **Contract — eager priming:** because this is implemented over Svelte's
   * `$effect`, the callback fires once synchronously on subscribe with the
   * current settings, then again on every subsequent change. Cloud-sync
   * providers (`settingsSyncProvider`, `aiSettingsSyncProvider`,
   * `extensionsSyncProvider`) rely on this priming behavior to skip the
   * first invocation as a no-op rather than emit a phantom upsert. If this
   * implementation is ever swapped to a non-priming primitive
   * (`$effect.pre`, custom emitter, etc.), update the affected providers'
   * `subscribeToChanges` guards.
   */
  subscribe(callback: (settings: AppSettings) => void) {
    const unsub = $effect.root(() => {
      $effect(() => {
        callback(this.currentSettings);
      });
    });
    return unsub;
  }

  /**
   * Sync autostart setting with system
   */
  private async syncAutostart() {
    const shouldEnable = this.currentSettings.general.startAtLogin;

    try {
      const isCurrentlyEnabled = await commands.getAutostartStatus();
      if (shouldEnable !== isCurrentlyEnabled) {
        await commands.initializeAutostartFromSettings(shouldEnable);
      }
    } catch (error) {
      logService.error(`Failed to sync autostart setting: ${error}`);
      throw error;
    }
  }

  /**
   * Sync system shortcut with settings
   */
  private async syncShortcut() {
    try {
      const { modifier, key } = this.currentSettings.shortcut;
      await commands.initializeShortcutFromSettings(modifier, key);
    } catch (error) {
      logService.error(`Failed to sync shortcut: ${error}`);
    }
  }

  /**
   * Sync Dock visibility with system
   */
  private async syncDockVisibility() {
    try {
      await commands.setDockIconVisible(this.currentSettings.general.showDockIcon);
    } catch (error) {
      logService.error(`Failed to sync dock visibility: ${error}`);
    }
  }

  /**
   * Sync Menu Bar / System Tray visibility with system
   */
  private async syncTrayVisibility() {
    try {
      await commands.setTrayIconVisible(this.currentSettings.general.showTrayIcon);
    } catch (error) {
      logService.error(`Failed to sync tray visibility: ${error}`);
    }
  }

  private mergeWithDefaults(stored: unknown): AppSettings {
    try {
      if (!stored || typeof stored !== 'object') {
        return { ...DEFAULT_SETTINGS };
      }

      const typedStored = stored as Partial<AppSettings>;
      const storedGeneral = typedStored.general as
        (Partial<AppSettings['general']> & { restoreLastView?: boolean }) | undefined;
      const general = { ...DEFAULT_SETTINGS.general, ...storedGeneral };
      if (storedGeneral?.popToRootDelay === undefined && storedGeneral?.restoreLastView === false) {
        general.popToRootDelay = 'immediately';
      }
      delete (general as { restoreLastView?: boolean }).restoreLastView;

      return {
        general,
        search: {
          ...DEFAULT_SETTINGS.search,
          ...typedStored?.search,
          additionalScanPaths:
            typedStored?.search?.additionalScanPaths ?? DEFAULT_SETTINGS.search.additionalScanPaths,
          applicationEnabled:
            typedStored?.search?.applicationEnabled ?? DEFAULT_SETTINGS.search.applicationEnabled,
        },
        shortcut: { ...DEFAULT_SETTINGS.shortcut, ...typedStored?.shortcut },
        appearance: {
          ...DEFAULT_SETTINGS.appearance,
          ...typedStored?.appearance,
        },
        extensions: {
          ...DEFAULT_SETTINGS.extensions,
          ...typedStored?.extensions,
          enabled: {
            ...DEFAULT_SETTINGS.extensions.enabled,
            ...typedStored?.extensions?.enabled,
          },
        },
        onboarding: { ...DEFAULT_SETTINGS.onboarding, ...typedStored?.onboarding },
        feedback: typedStored?.feedback
          ? { ...DEFAULT_SETTINGS.feedback, ...typedStored.feedback }
          : DEFAULT_SETTINGS.feedback,
        updates: typedStored?.updates
          ? { ...DEFAULT_SETTINGS.updates, ...typedStored.updates }
          : DEFAULT_SETTINGS.updates,
        ai: {
          ...DEFAULT_SETTINGS.ai,
          ...typedStored?.ai,
          historyRetentionCap:
            typeof typedStored?.ai?.historyRetentionCap === 'number'
              ? typedStored.ai.historyRetentionCap
              : DEFAULT_SETTINGS.ai.historyRetentionCap,
          // Deep-merge providers map so new providers get defaults
          providers: {
            ...DEFAULT_SETTINGS.ai.providers,
            ...(typedStored?.ai as any)?.providers,
          },
        },
        user: typedStored?.user,
        developer: typedStored?.developer
          ? { ...DEFAULT_SETTINGS.developer, ...typedStored.developer }
          : DEFAULT_SETTINGS.developer,
        privacy: {
          ...DEFAULT_SETTINGS.privacy,
          ...(typedStored?.privacy ?? {}),
        },
        fileSearch: {
          ...DEFAULT_SETTINGS.fileSearch,
          ...(typedStored?.fileSearch ?? {}),
        },
        clipboardHistory: typedStored?.clipboardHistory
          ? { ...DEFAULT_SETTINGS.clipboardHistory, ...typedStored.clipboardHistory }
          : DEFAULT_SETTINGS.clipboardHistory,
        scripts: {
          ...DEFAULT_SETTINGS.scripts,
          ...(typedStored?.scripts ?? {}),
        },
      };
    } catch (error) {
      logService.error(`Error merging settings: ${error}`);
      return { ...DEFAULT_SETTINGS };
    }
  }

  /**
   * Mirror an extension's enabled flag into reactive state without persisting.
   * For callers whose backend (Rust `set_extension_enabled`) has already
   * written and saved `settings.dat`; a second `save()` would flush it twice.
   */
  syncExtensionStateInMemory(extensionName: string, enabled: boolean): void {
    if (!this.currentSettings.extensions) {
      this.currentSettings.extensions = { enabled: {} };
    } else if (!this.currentSettings.extensions.enabled) {
      this.currentSettings.extensions.enabled = {};
    }
    this.currentSettings.extensions.enabled[extensionName] = enabled;
    this.markSelfWrite();
  }

  /**
   * Toggle one application in place so Svelte only notifies the row whose key
   * changed, instead of replacing the whole `search` section.
   */
  async setApplicationEnabled(appId: string, enabled: boolean): Promise<boolean> {
    if (!this.currentSettings.search.applicationEnabled) {
      this.currentSettings.search.applicationEnabled = {};
    }
    this.currentSettings.search.applicationEnabled[appId] = enabled;
    return await this.save();
  }

  /**
   * Update extension enabled state
   */
  async updateExtensionState(extensionName: string, enabled: boolean): Promise<boolean> {
    try {
      if (!this.currentSettings.extensions) {
        this.currentSettings.extensions = { enabled: {} };
      } else if (!this.currentSettings.extensions.enabled) {
        this.currentSettings.extensions.enabled = {};
      }

      this.currentSettings.extensions.enabled[extensionName] = enabled;
      return await this.save();
    } catch (error) {
      logService.error(`Failed to update extension state: ${error}`);
      return false;
    }
  }

  /**
   * Remove an extension's state entirely
   */
  async removeExtensionState(extensionName: string): Promise<boolean> {
    try {
      if (this.currentSettings.extensions && this.currentSettings.extensions.enabled) {
        delete this.currentSettings.extensions.enabled[extensionName];
      }
      return await this.save();
    } catch (error) {
      logService.error(`Failed to remove extension state: ${error}`);
      return false;
    }
  }

  /**
   * Check if an extension is enabled
   */
  isExtensionEnabled(extensionName: string): boolean {
    return this.currentSettings.extensions?.enabled?.[extensionName] !== false;
  }

  /**
   * Get all extension states
   */
  getExtensionStates(): Record<string, boolean> {
    return this.currentSettings.extensions?.enabled || {};
  }
}

// Create and export a singleton instance
export const settingsService = new SettingsService();

// Export the "settings" store for reactive access (legacy support)
export const settings = {
  get subscribe() {
    return (fn: (v: AppSettings) => void) => {
      let isFirst = true;
      const unsub = $effect.root(() => {
        $effect(() => {
          const s = settingsService.currentSettings;
          if (isFirst) {
            fn(s);
            isFirst = false;
          } else {
            fn(s);
          }
        });
      });
      return unsub;
    };
  },
};

export default settingsService;

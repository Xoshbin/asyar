import { defineServiceRegistry, type ServiceRegistry } from './defineServiceRegistry';
import { rankItemsCommand } from '../../lib/ipc/searchAccessoryCommands';
import type {
  ConfirmAlertOptions,
  BackgroundFeedbackOptions,
  FeedbackAnnouncement,
  FeedbackProgressOptions,
  FeedbackReport,
  IExtensionManager,
  RankableItem,
} from 'asyar-sdk/contracts';
import type { ExtendedManifest } from '../../types/ExtendedManifest';
import { logService } from '../log/logService';
import { t } from '../i18n';
import { settingsService } from '../settings/settingsService.svelte';
import { clipboardHistoryService } from '../clipboard/clipboardHistoryService';
import { commandService } from './commandService.svelte';
import { actionService } from '../action/actionService.svelte';
import { statusBarService } from '../statusBar/statusBarService.svelte';
import { searchBarAccessoryService } from '../search/searchBarAccessoryService.svelte';
import type { SearchBarAccessoryDropdownOption } from 'asyar-sdk/contracts';
import { gate } from '../auth/gateService.svelte';
import { authService } from '../auth/authService.svelte';
import { extensionStorageService } from '../storage/extensionStorageService';
import { notesService } from './notesService';
import { snippetsService } from './snippetsService';
import { portalsService } from './portalsService';
import { scriptsService } from './scriptsService';
import { extBuilderService, setExtBuilderExtensionManager } from './extBuilderService';
import { raycastImportService } from '../raycastImport/raycastImportService';
import { getUsageStats, sendUsageNow } from '../../lib/ipc/usageCommands';
import { extensionPreferencesService } from './extensionPreferencesService.svelte';
import { extensionCacheService } from '../storage/extensionCacheService';
import { feedbackService } from '../feedback/feedbackService.svelte';
import { selectionService } from '../selection/selectionService';
import { extensionOAuthService } from '../oauth/extensionOAuthService.svelte';
import { shellService } from '../shell/shellService.svelte';
import { fileManagerService } from '../fileManager/fileManagerService';
import { InteropService } from '../interop/interopService.svelte';
import { applicationService } from '../application/applicationService';
import { windowManagementService } from '../windowManagement/windowManagementService';
import { openerService } from '../opener/openerService';
import { networkService } from '../network/networkService';
import { powerService } from '../power/powerService';
import { mediaService } from '../media/mediaService';
import { calendarService } from '../calendar/calendarService';
import { shortcutsService } from '../shortcuts/shortcutsService';
import { screenService } from '../screen/screenService';
import { processService } from '../process/processService';
import { systemEventsService } from '../systemEvents/systemEventsService';
import { appEventsService } from '../appEvents/appEventsService';
import { applicationIndexService } from '../applicationIndex/applicationIndexService';
import { timerService } from '../timers/timerService';
import { fsWatcherService } from '../fsWatcher/fsWatcherService';
import { browserService } from '../browser/browserService';
import { filesService } from '../files/filesService';
import { extensionStateService } from '../extensionState/extensionStateService';
import { runService } from '../run/runService.svelte';
import {
  agentsToolsRegisterTier2,
  agentsToolsList,
  environmentGetPaths,
  getSystemLocale,
} from '../../lib/ipc/commands';
import { calculatorEvaluateForExtension } from '../../lib/ipc/calculatorCommands';
import { completeExtensionOnboarding } from '../../lib/ipc/extensionLifecycleCommands';
import { aiService } from '../ai/aiService';
import { extensionMcpService } from '../mcp/extensionMcpService';
import { webPreviewService } from '../webPreview/webPreviewService';
import type { ManifestTool } from 'asyar-sdk/contracts';

export function buildServiceRegistry(deps: {
  extensionManager: IExtensionManager;
  getManifestById: (id: string) => ExtendedManifest | undefined;
  handleCommandAction: (objectId: string, args?: Record<string, unknown>) => Promise<unknown>;
}): ServiceRegistry {
  // Per-extension tool map: extensionId → current registered tools.
  // Maintained in TS so we can replace-by-id on registerTool and remove-by-id
  // on unregisterTool, then push the full set to Rust atomically.
  const toolMap = new Map<string, ManifestTool[]>();
  setExtBuilderExtensionManager(deps.extensionManager);

  return defineServiceRegistry({
    log: logService,
    extensions: deps.extensionManager,
    clipboard: clipboardHistoryService,
    commands: commandService,
    actions: actionService,
    settings: {
      get: async (section: string, key: string) => {
        const settings = settingsService.getSettings();
        return (settings as any)[section]?.[key];
      },
      set: async (section: string, key: string, value: any) => {
        return settingsService.updateSettings(section as any, { [key]: value });
      },
    },
    statusBar: statusBarService,
    searchBar: {
      // Dispatched deterministically via METHOD_PARAM_SCHEMAS['searchBar:set']
      // in ExtensionIpcRouter. The SDK proxy provides `{ opts }`, mapped
      // positionally after the injected extensionId.
      set: (
        extensionId: string,
        opts: {
          options?: SearchBarAccessoryDropdownOption[];
          value?: string;
          buttonTitle?: string;
        },
      ) => searchBarAccessoryService.set(extensionId, opts ?? {}),
      clear: (extensionId: string) => searchBarAccessoryService.clearForExtension(extensionId),
      setQuery: async (extensionId: string, query: string) => {
        const [{ viewManager }, { searchStores }] = await Promise.all([
          import('./viewManager.svelte'),
          import('../search/stores/search.svelte'),
        ]);
        if (viewManager.activeView?.startsWith(`${extensionId}/`)) {
          searchStores.query = query;
        }
      },
    },
    entitlements: {
      check: (entitlement: string) => gate.allows(entitlement as any),
      getAll: () => authService.entitlements,
    },
    storage: extensionStorageService,
    notes: notesService,
    snippets: snippetsService,
    portals: portalsService,
    scripts: scriptsService,
    extBuilder: extBuilderService,
    raycastImport: raycastImportService,
    usage: {
      getStats: () => getUsageStats(),
      sendNow: async () => {
        // An extension IPC call carries no proof of a user gesture, so when
        // usage sharing is off the host itself must obtain consent (privacy
        // egress policy). `null` means the user declined.
        if (settingsService.currentSettings.privacy?.usageShareMode === 'off') {
          const confirmed = await feedbackService.confirmAlert({
            title: t('features.usage_stats.send_confirm.title'),
            message: t('features.usage_stats.send_confirm.message'),
            confirmText: t('features.usage_stats.send_confirm.confirm'),
          });
          if (!confirmed) return null;
        }
        return sendUsageNow();
      },
    },
    preferences: {
      getAll: (extensionId: string) =>
        extensionPreferencesService.getEffectivePreferences(extensionId),
      set: (extensionId: string, scope: string, key: string, value: unknown) =>
        extensionPreferencesService.set(
          extensionId,
          scope === 'extension' ? null : scope,
          key,
          value,
        ),
      reset: (extensionId: string, scope: string) =>
        extensionPreferencesService.reset(extensionId, scope),
    },
    cache: extensionCacheService,
    // Rust engine; local TS ranking shares its membership/tier contract, enforced by
    // src-tauri/crates/asyar-search/tests/parity-fixture.json (scores/order may differ).
    // Stateless passthrough — no permission required (see permissions.rs).
    search: {
      rank: (query: string, items: RankableItem[]) => rankItemsCommand(query, items),
    },
    feedback: {
      report: (extensionId: string, feedback: FeedbackReport) =>
        feedbackService.report({ ...feedback, source: 'extension', extensionId }),
      showProgress: (extensionId: string, options: FeedbackProgressOptions) =>
        feedbackService.startProgressForExtension(extensionId, options),
      updateProgress: (_extensionId: string, feedbackId: string, update: FeedbackProgressOptions) =>
        feedbackService.updateProgressForExtension(_extensionId, feedbackId, update),
      finishProgress: (
        _extensionId: string,
        feedbackId: string,
        outcome: { severity: 'success' | 'error'; title: string; developerDetail?: string },
      ) => feedbackService.finishProgressForExtension(_extensionId, feedbackId, outcome),
      dismiss: (_extensionId: string, feedbackId: string) =>
        feedbackService.dismissForExtension(_extensionId, feedbackId),
      announce: (extensionId: string, announcement: FeedbackAnnouncement) =>
        feedbackService.announceForExtension(extensionId, announcement),
      sendBackground: (extensionId: string, options: BackgroundFeedbackOptions) =>
        feedbackService.sendBackgroundForSource(extensionId, options),
      dismissBackground: (extensionId: string, feedbackId: string) =>
        feedbackService.dismissBackgroundForSource(extensionId, feedbackId),
      showHUD: (_extensionId: string, title: string) => feedbackService.showHUD(title),
      confirmAlert: (_extensionId: string, options: ConfirmAlertOptions) =>
        feedbackService.confirmAlert(options),
    },
    selection: selectionService,
    oauth: extensionOAuthService,
    shell: {
      spawn: (
        extensionId: string,
        program: string,
        args: string[] = [],
        spawnId: string,
        stdin?: string,
        background?: boolean,
        originRole?: 'view' | 'worker',
      ) =>
        shellService.spawn(
          extensionId,
          program,
          args,
          spawnId,
          originRole,
          undefined,
          undefined,
          stdin,
          background === true,
        ),
      list: (extensionId: string) => shellService.list(extensionId),
      attach: (extensionId: string, spawnId: string, originRole?: 'view' | 'worker') =>
        shellService.attach(extensionId, spawnId, originRole),
      writeStdin: (extensionId: string, spawnId: string, data: string) =>
        shellService.writeStdin(spawnId, data, extensionId),
      closeStdin: (extensionId: string, spawnId: string) =>
        shellService.closeStdin(spawnId, extensionId),
      'write-stdin': (extensionId: string, spawnId: string, data: string) =>
        shellService.writeStdin(spawnId, data, extensionId),
      'close-stdin': (extensionId: string, spawnId: string) =>
        shellService.closeStdin(spawnId, extensionId),
    },
    fs: fileManagerService,
    interop: new InteropService({
      hasCommand: (objectId: string) => commandService.commands.has(objectId),
      getManifestById: (id: string) => deps.getManifestById(id),
      handleCommandAction: (objectId: string, args?: Record<string, unknown>) =>
        deps.handleCommandAction(objectId, args),
    }),
    application: applicationService,
    window: windowManagementService,
    opener: openerService,
    network: networkService,
    power: powerService,
    media: mediaService,
    calendar: calendarService,
    shortcuts: shortcutsService,
    screen: screenService,
    process: processService,
    systemEvents: systemEventsService,
    appEvents: appEventsService,
    applicationIndex: applicationIndexService,
    timers: timerService,
    fsWatcher: fsWatcherService,
    browser: browserService,
    files: filesService,
    state: extensionStateService,
    runs: runService,
    tools: {
      registerTool: async (extensionId: string, tool: ManifestTool) => {
        const current = toolMap.get(extensionId) ?? [];
        // Replace existing entry with same id, or append.
        const idx = current.findIndex((t) => t.id === tool.id);
        const updated =
          idx === -1 ? [...current, tool] : current.map((t, i) => (i === idx ? tool : t));
        toolMap.set(extensionId, updated);
        await agentsToolsRegisterTier2(extensionId, updated);
      },
      unregisterTool: async (extensionId: string, id: string) => {
        const current = toolMap.get(extensionId) ?? [];
        const updated = current.filter((t) => t.id !== id);
        toolMap.set(extensionId, updated);
        await agentsToolsRegisterTier2(extensionId, updated);
      },
      listTools: async () => agentsToolsList(),
    },
    onboarding: {
      complete: async (extensionId: string) => {
        await completeExtensionOnboarding(extensionId);
      },
    },
    environment: {
      getEnvironment: async (extensionId: string) => {
        const parsed = await getSystemLocale();
        const isWindows =
          typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('windows');
        const isMac =
          typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('mac');
        const platform = isMac ? 'macos' : isWindows ? 'windows' : 'linux';
        const locale =
          parsed?.raw ?? (typeof navigator !== 'undefined' ? navigator.language : 'en-US');
        const language = parsed?.language ?? locale.split(/[-_]/)[0] ?? 'en';
        const region = parsed?.region ?? null;
        const script = parsed?.script ?? null;
        const theme =
          typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
            ? 'dark'
            : 'light';
        const isDevelopment = import.meta.env?.DEV ?? false;

        return {
          locale,
          language,
          region,
          script,
          numberFormat: 'point',
          platform,
          theme,
          isDevelopment,
          extensionId: extensionId ?? '',
        };
      },
      getPaths: async (extensionId?: string) => environmentGetPaths(extensionId ?? null),
    },
    calculator: {
      evaluate: async (query: string) => calculatorEvaluateForExtension(query),
    },
    ai: aiService,
    mcp: extensionMcpService,
    webPreview: webPreviewService,
  });
}

/**
 * asyar-sdk/contracts — neutral entry point.
 *
 * Launcher-safe. No role assertion, no top-level DOM requirement. This is
 * the surface consumed by:
 *   - Tier 1 launcher host code (outside any extension iframe).
 *   - Tier 1 built-in features under `asyar-launcher/src/built-in-features/`.
 *   - SDK-internal code that needs types + IPC primitives without
 *     asserting a specific iframe role.
 *
 * For Tier 2 extension code running inside a sandboxed iframe, import
 * from `asyar-sdk/worker` or `asyar-sdk/view` instead — those entries
 * assert `window.__ASYAR_ROLE__` at module-load time and project a
 * role-appropriate proxy surface.
 */

export { ExtensionBridge, extensionBridge } from './ExtensionBridge';
export { ExtensionContext } from './ExtensionContext';
export { ExtensionContextCore } from './ExtensionContextCore';
export type { ExtensionContextRole } from './ExtensionContextCore';

// IPC namespace single source of truth
export { NAMESPACES, isNamespace } from './ipc/namespaces';
export type { Namespace, WireCommand } from './ipc/namespaces';

export { MessageBroker, messageBroker } from './ipc/MessageBroker';
export type { HostDispatcher, IPCMessage, IPCResponse } from './ipc/MessageBroker';

export type {
  IExtensionManager,
  ILogService,
  IClipboardHistoryService,
  ICommandService,
  IStatusBarService,
  IStatusBarItem,
  ISettingsService,
  IEntitlementService,
  IFeedbackService,
  BackgroundFeedbackOptions,
  Feedback,
  FeedbackAnnouncement,
  FeedbackAnnouncementAction,
  FeedbackProgressHandle,
  FeedbackProgressOptions,
  FeedbackReport,
  FeedbackSeverity,
  FeedbackSource,
  ConfirmAlertOptions,
  ISelectionService,
  SelectionError,
  SelectionErrorCode,
  IStorageService,
  INotesService,
  NoteSearchHit,
  NoteDetail,
  StoredNoteRecord,
  NoteSearchResult,
  NoteUpdateChanges,
  IPreferencesService,
  PreferenceValue,
  IOAuthService,
  OAuthConfig,
  OAuthToken,
  OAuthError,
  IShellService,
  IFileManagerService,
  IOpenerService,
  OpenPathOptions,
  IInteropService,
  IApplicationService,
  FrontmostApplication,
  AppPresenceEvent,
  AppPresenceEventKind,
  ICacheService,
  CacheSetOptions,
  ISearchService,
  RankableItem,
  IWindowManagementService,
  WindowBounds,
  AppWindowInfo,
  ShellHandle,
  ShellChunk,
  SpawnParams,
  IMediaService,
  MediaSessionInfo,
  MediaTransportAction,
  PlaybackStatus,
  ICalendarService,
  CalendarSource,
  CalendarEvent,
  CreateEventInput,
  ReminderList,
  ReminderItem,
  CreateReminderInput,
  IShortcutsService,
  ShortcutInfo,
  IPowerService,
  KeepAwakeOptions,
  ResolvedKeepAwakeOptions,
  ActiveInhibitor,
  IScreenService,
  PickedColor,
  ICalculatorService,
  CalcResult,
  CalcKind,
  IProcessService,
  ProcessSortBy,
  ProcessInfo,
  AppGroup,
  KillFailure,
  KillResult,
  ListProcessesOptions,
  KillProcessesOptions,
  ISystemEventsService,
  SystemEvent,
  SystemEventKind,
  Disposer,
  ITimerService,
  TimerDescriptor,
  ScheduleTimerOptions,
  IFileSystemWatcherService,
  FileSystemWatcherOptions,
  FileSystemChangeEvent,
  WatcherHandle,
} from './services';

export { FileSystemWatcherServiceProxy } from './services';
export { LaunchCommandError } from './services';
export { ProcessServiceProxy } from './services';
export { OpenerServiceProxy } from './services';
export { CalculatorServiceProxy } from './services';
export { AiServiceProxy, isValidAiModelRef } from './services';
export type {
  IAiService,
  AiCompletionOptions,
  AiStreamOptions,
  AiModelRef,
  AiConfiguredModel,
} from './services';
export type {
  GroundingSource,
  SearchResultEntry,
  WebSearchResult,
  WebSearchQuery,
  WebSearchHandler,
  WebSearchEngineRegistration,
  ManifestWebSearchEngine,
} from './contracts/webSearch';
export type {
  WebReaderQuery,
  WebReaderResult,
  WebReaderHandler,
  WebReaderEngineRegistration,
  ManifestWebReader,
} from './contracts/webReader';
export type {
  FileSearchResultItem,
  FileSearchQuery,
  FileSearchHandler,
  FileSearchProviderRegistration,
  ManifestFileSearchProvider,
} from './contracts/fileSearch';
export type {
  AiToolCall,
  AiMessage,
  AiToolDefinition,
  AiCompletionRequest,
  AiStreamChunk,
  AiModelInfo,
  AiProviderConfig,
  AiStreamCallback,
  AiProviderCompleteStream,
  AiProviderListModels,
  AiProviderRegistration,
  ManifestAiModel,
  ManifestAiProvider,
} from './contracts/aiProvider';
export { McpServiceProxy } from './services';
export type { IMcpService, McpServerInfo, McpToolDescriptor } from './services';

export type { ISearchBarAccessoryService } from './services/ISearchBarAccessoryService';
export type {
  SearchBarAccessoryDropdownOption,
  SearchBarAccessoryManifestDeclaration,
  SearchBarAccessorySetOptions,
  SearchBarAccessoryListener,
} from './types/SearchBarAccessoryType';
export { SearchBarAccessoryServiceProxy } from './services/SearchBarAccessoryServiceProxy';

export type {
  Run,
  RunHandle,
  RunKind,
  RunStartInput,
  RunStatus,
  IRunService,
} from './contracts/runs';
export type {
  ManifestTool,
  ToolDescriptor,
  ToolFullyQualifiedId,
  ToolHandler,
  IToolsService,
} from './contracts/tools';
export { ToolsServiceProxy } from './services/ToolsServiceProxy';

export type { CompletionRule, WalkthroughTaskDecl } from './contracts/walkthrough';

export type {
  ShortcodeMap,
  SnippetRecord,
  SnippetCreateInput,
  SnippetChanges,
  SnippetExpansionStatus,
  ISnippetsService,
} from './contracts/snippets';
export { SHORTCODE_PATTERN, isValidShortcode } from './contracts/snippets';

export type {
  PortalRecord,
  PortalCreateInput,
  PortalUpdateChanges,
  PortalImportItem,
  PortalImportResult,
  PortalImportDialogResult,
  PortalOpenOptions,
  IPortalsService,
} from './contracts/portals';

export type {
  RaycastSourceFormat,
  RaycastImportSnippet,
  RaycastImportPortal,
  RaycastShortcutTarget,
  RaycastImportShortcut,
  RaycastImportAlias,
  RaycastSkippedCounts,
  RaycastImportBundle,
  RaycastParseOutcome,
  RaycastImportSelection,
  RaycastCategorySummary,
  RaycastImportSummary,
  IRaycastImportService,
} from './contracts/raycastImport';

export type {
  ScriptMode,
  ParsedScriptHeader,
  ScannedScript,
  ScriptScanIssueReason,
  ScriptScanIssueFix,
  ScriptScanIssue,
  ScriptScanReport,
  IScriptsService,
} from './contracts/scripts';

export type { UsageTopItem, UsageStats, IUsageService } from './contracts/usage';

export type {
  ExtensionType,
  ScaffoldRequest,
  AiBuildJobStatus,
  AiBuildStep,
  AiBuildPendingQuestion,
  AiBuildResult,
  AiBuildFailure,
  AiBuildJob,
  AiBuildStartResult,
  ReadyBuilderProviderSummary,
  ReadyBuilderProvidersResponse,
  AiBuildStateSnapshot,
  CreatedExtensionInfo,
  SecretScanResult,
  IExtBuilderService,
} from './contracts/extBuilder';

export type {
  IWebPreviewService,
  WebPreviewResult,
  WebPreviewUrlOptions,
  WebPreviewHtmlOptions,
} from './types/WebPreviewType';

export type {
  IBrowserService,
  BrowserFamily,
  BrowserId,
  Bookmark,
  HistoryEntry,
  ListBookmarksFilter,
  SearchHistoryOptions,
  Tab,
  OpenUrlTarget,
  BrowserKey,
  TabsChangedEvent,
  PageMeta,
  PageSnapshot,
  PageMatch,
  PageAction,
  PageChangedEvent,
} from './services/IBrowserService';

export type {
  IFilesService,
  FileType,
  HitSource,
  FileHit,
  WorkMeter,
  FileSearchResponse,
  IndexStateKind,
  IndexStatus,
  FileSearchOptions,
  FileReadOptions,
  FileReadRangeOptions,
  ReadAlign,
  FileChunk,
  FileGlobOptions,
  FileGlobEntry,
  FileGlobEntriesOptions,
  GlobSort,
  FileThumbnailOptions,
} from './services/IFilesService';

// Launcher-brokered extension state store + RPC primitive.
// Re-exported so launcher-side wiring can reference them in type positions.
export { ExtensionStateProxy, extensionStateProxy } from './services/ExtensionStateProxy';
export { ExtensionRpc, extensionRpc } from './services/ExtensionRpc';

// Type-reference exports for Tier 1 launcher registry wiring.
export { ExtensionManagerProxy, StatusBarServiceProxy } from './services';

export { ActionContext, ActionCategory } from './types/ActionType';
export type { ActionCategoryValue } from './types/ActionType';

export { PreferencesFacade } from './PreferencesFacade';
export type { PreferencesSnapshot } from './PreferencesFacade';

export { environment } from './environment';
export { EnvironmentServiceProxy } from './services';
export type {
  IEnvironmentService,
  EnvironmentSnapshot,
  EnvironmentPaths,
} from './types/EnvironmentType';

export { injectThemeVariables, injectFontFaceCSS } from './lib/themeInjector';

export * from './types';
export * from './icons';
export * from './search';
export * from './errors';

export * from './LogService';
export * from './IClipboardHistoryService';
export * from './IExtensionManager';
export * from './ICommandService';
export * from './ISettingsService';

export * from './BaseServiceProxy';
export * from './LogServiceProxy';
export * from './ClipboardHistoryServiceProxy';
export * from './ExtensionManagerProxy';
export { CommandServiceProxy } from './CommandServiceProxy';
export { ActionServiceProxy } from './ActionServiceProxy';
export { NetworkServiceProxy } from './NetworkServiceProxy';
export { SettingsServiceProxy } from './SettingsServiceProxy';
export { StatusBarServiceProxy } from './StatusBarServiceProxy';
export type { IStatusBarService, IStatusBarItem } from './IStatusBarService';

export { SearchBarAccessoryServiceProxy } from './SearchBarAccessoryServiceProxy';
export type { ISearchBarAccessoryService } from './ISearchBarAccessoryService';

export type { IEntitlementService } from './IEntitlementService';
export { EntitlementServiceProxy } from './EntitlementServiceProxy';

export type { IStorageService } from './IStorageService';
export { StorageServiceProxy } from './StorageServiceProxy';
export type {
  INotesService,
  NoteSearchHit,
  NoteDetail,
  StoredNoteRecord,
  NoteSearchResult,
  NoteUpdateChanges,
} from './INotesService';
export { NotesServiceProxy } from './NotesServiceProxy';

export type { IPreferencesService, PreferenceValue } from './IPreferencesService';
export { PreferencesServiceProxy } from './PreferencesServiceProxy';

export type { ICacheService, CacheSetOptions } from './ICacheService';
export { CacheServiceProxy } from './CacheServiceProxy';

export type { ISearchService, RankableItem } from './ISearchService';
export { SearchServiceProxy } from './SearchServiceProxy';

export type {
  IFeedbackService,
  BackgroundFeedbackOptions,
  ConfirmAlertOptions,
  FeedbackAnnouncement,
  FeedbackAnnouncementAction,
  Feedback,
  FeedbackProgressHandle,
  FeedbackProgressOptions,
  FeedbackReport,
  FeedbackSeverity,
  FeedbackSource,
} from './IFeedbackService';
export { FeedbackServiceProxy } from './FeedbackServiceProxy';
export type { ISelectionService, SelectionError, SelectionErrorCode } from './ISelectionService';
export { SelectionServiceProxy } from './SelectionServiceProxy';

export type { IOAuthService, OAuthConfig, OAuthToken, OAuthError } from './IOAuthService';
export { OAuthServiceProxy } from './OAuthServiceProxy';

export * from './IShellService';
export { ShellServiceProxy } from './ShellServiceProxy';

export type { IFileManagerService } from './IFileManagerService';
export { FileManagerServiceProxy } from './FileManagerServiceProxy';

export type { IOpenerService, OpenPathOptions } from './IOpenerService';
export { OpenerServiceProxy } from './OpenerServiceProxy';

export type { IInteropService } from './IInteropService';
export { LaunchCommandError } from './IInteropService';
export { InteropServiceProxy } from './InteropServiceProxy';
export type {
  IApplicationService,
  FrontmostApplication,
  AppPresenceEvent,
  AppPresenceEventKind,
  Disposer as AppPresenceDisposer,
} from './ApplicationService';
export { ApplicationServiceProxy } from './ApplicationService';
export type {
  AppWindowInfo,
  IWindowManagementService,
  WindowBounds,
} from './WindowManagementService';
export { WindowManagementServiceProxy } from './WindowManagementService';

export type {
  IMediaService,
  MediaSessionInfo,
  MediaTransportAction,
  PlaybackStatus,
} from './IMediaService';
export { MediaServiceProxy } from './MediaServiceProxy';

export type {
  ICalendarService,
  CalendarSource,
  CalendarEvent,
  CreateEventInput,
  ReminderList,
  ReminderItem,
  CreateReminderInput,
} from './ICalendarService';
export { CalendarServiceProxy } from './CalendarServiceProxy';

export type { IShortcutsService, ShortcutInfo } from './IShortcutsService';
export { ShortcutsServiceProxy } from './ShortcutsServiceProxy';

export type {
  IPowerService,
  KeepAwakeOptions,
  ResolvedKeepAwakeOptions,
  ActiveInhibitor,
} from './IPowerService';
export { PowerServiceProxy } from './PowerServiceProxy';

export type { IScreenService, PickedColor } from './IScreenService';
export { ScreenServiceProxy } from './ScreenServiceProxy';

export type { ICalculatorService, CalcResult, CalcKind } from './ICalculatorService';
export { CalculatorServiceProxy } from './CalculatorServiceProxy';

export type {
  IProcessService,
  ProcessSortBy,
  ProcessInfo,
  AppGroup,
  KillFailure,
  KillResult,
  ListProcessesOptions,
  KillProcessesOptions,
} from './IProcessService';
export { ProcessServiceProxy } from './ProcessServiceProxy';

export type {
  ISystemEventsService,
  SystemEvent,
  SystemEventKind,
  Disposer,
} from './ISystemEventsService';
export { SystemEventsServiceProxy } from './SystemEventsServiceProxy';

export type { ITimerService, TimerDescriptor, ScheduleTimerOptions } from './ITimerService';
export { TimerServiceProxy } from './TimerServiceProxy';

export type {
  IFileSystemWatcherService,
  FileSystemWatcherOptions,
  FileSystemChangeEvent,
  WatcherHandle,
} from './FileSystemWatcherService';
export { FileSystemWatcherServiceProxy } from './FileSystemWatcherService';

export type {
  IEnvironmentService,
  EnvironmentSnapshot,
  EnvironmentPaths,
} from '../types/EnvironmentType';
export { EnvironmentServiceProxy } from './EnvironmentServiceProxy';

export { isValidAiModelRef } from '../contracts/IAiService';
export type {
  IAiService,
  AiCompletionOptions,
  AiStreamOptions,
  AiModelRef,
  AiConfiguredModel,
} from '../contracts/IAiService';
export { AiServiceProxy } from './AiServiceProxy';

export type { IMcpService, McpServerInfo, McpToolDescriptor } from '../contracts/IMcpService';
export { McpServiceProxy } from './McpServiceProxy';

export type {
  IRaycastImportService,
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
} from '../contracts/raycastImport';
export { RaycastImportServiceProxy } from './RaycastImportServiceProxy';

export type {
  ScriptMode,
  ParsedScriptHeader,
  ScannedScript,
  ScriptScanIssueReason,
  ScriptScanIssueFix,
  ScriptScanIssue,
  ScriptScanReport,
  IScriptsService,
} from '../contracts/scripts';
export { ScriptsServiceProxy } from './ScriptsServiceProxy';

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
} from '../contracts/extBuilder';
export { ExtBuilderServiceProxy } from './ExtBuilderServiceProxy';

import type { ExtensionContext } from '../ExtensionContext';
import type { AiModelRef } from '../contracts/IAiService';
import type { ManifestTool } from '../contracts/tools';
import type { WalkthroughTaskDecl } from '../contracts/walkthrough';
import type { ManifestWebSearchEngine } from '../contracts/webSearch';
import type { ManifestWebReader } from '../contracts/webReader';
import type { ManifestAiProvider } from '../contracts/aiProvider';
import type { ManifestFileSearchProvider } from '../contracts/fileSearch';

/**
 * The set of preference types an extension can declare in its manifest.
 * Values stored for each type:
 *   - textfield / password / file / directory → string
 *   - number → number
 *   - checkbox → boolean
 *   - dropdown → string (from the `data` array)
 *   - appPicker → { path: string; name: string; bundleId?: string }
 *   - aiModel → { providerId: string; modelId: string }
 *
 * `password` values are encrypted at rest using a device-local AES-256-GCM
 * key and are excluded from cloud sync.
 */
export type PreferenceType =
  | 'textfield'
  | 'password'
  | 'number'
  | 'checkbox'
  | 'dropdown'
  | 'appPicker'
  | 'file'
  | 'directory'
  | 'aiModel';

export interface DropdownOption {
  value: string;
  title: string;
}

/**
 * A single preference declared by an extension in its manifest.
 * Preferences can live at the extension level (apply to all commands) or
 * on a specific command (apply only to that command). Values are auto-
 * rendered into a settings panel by the launcher and injected into the
 * extension via `context.preferences`.
 */
export interface PreferenceDeclaration {
  /** Unique key for this preference. Must match /^[a-zA-Z_][a-zA-Z0-9_]*$/. */
  name: string;
  type: PreferenceType;
  /** UI label shown next to the input. */
  title: string;
  /** UI hint shown below the label. */
  description?: string;
  /** If true, commands cannot execute until the user sets a value. */
  required?: boolean;
  /** Default value used until the user saves a value. */
  default?: string | number | boolean | AiModelRef;
  /** Placeholder text for textfield / number / password. */
  placeholder?: string;
  /** Options for dropdown type. */
  data?: DropdownOption[];
}

/** Tile colours for the `{ glyph, color }` icon form. They follow the theme. */
export type IconTileColor =
  'red' | 'orange' | 'green' | 'teal' | 'blue' | 'purple' | 'pink' | 'gray';

/**
 * A manifest `icon`: the short string (`"icon:timer"`, an emoji or a bundled
 * file like `"assets/icon.png"`), or one of two objects. Use one object form
 * only; mixing their fields is an error. Requires launcher SDK 4.17.0.
 *
 * - `{ source, dark?, tint? }`: a bundled image. `dark` replaces it in the
 *   dark theme; `tint: true` draws it in one colour that follows the theme.
 * - `{ glyph, color }`: a built-in glyph on a coloured tile, like built-ins.
 */
export type ManifestIcon =
  | string
  | { source: string; dark?: string; tint?: boolean }
  | { glyph: string; color: IconTileColor };

/**
 * An action declared in manifest.json that surfaces in the launcher action drawer.
 * Extension-level actions appear when any of the extension's commands is selected.
 * Command-level actions appear only when the specific command is selected.
 */
export interface ManifestAction {
  /** Unique action identifier within the extension. Must match /^[a-zA-Z][a-zA-Z0-9_-]*$/. */
  id: string;
  /** Display label in the action drawer. */
  title: string;
  /** Subtitle text shown below the title. */
  description?: string;
  /** Icon reference (e.g. "icon:link" or an emoji). */
  icon?: ManifestIcon;
  /** Display-only keyboard shortcut hint. */
  shortcut?: string;
  /** Grouping category in the action drawer. */
  category?: string;
}

/**
 * Declares the always-on worker bundle for extensions that host background
 * work (subscriptions, schedules, timers, tray updates). Required when any
 * command declares `mode: "background"`.
 */
export interface BackgroundSpec {
  /** Path (relative to the extension root) of the compiled worker bundle. */
  main: string;
}

/**
 * Declares the lifecycle policy for the extension.
 * For built-in features, `disableable: true` allows the feature to be disabled.
 * When omitted or false for built-in features, the feature is required core infrastructure
 * and cannot be disabled. Installed extensions are always disableable.
 */
export interface LifecycleSpec {
  disableable?: boolean;
  background?: boolean;
}

export type ExtensionCategory =
  | 'ai'
  | 'developer-tools'
  | 'design-tools'
  | 'productivity'
  | 'communication'
  | 'finance'
  | 'media'
  | 'utilities'
  | 'system'
  | 'theme'
  | 'other';

export interface ExtensionManifest {
  name: string;
  id: string;
  version: string;
  description: string;
  /**
   * Top-level extension kind. Defaults to `"extension"` when absent.
   * Legal values under the Tier 2 worker/view split are only `"extension"`
   * and `"theme"`; the legacy values `"view"` and `"result"` are strictly
   * rejected by the Rust parser. Per-command `mode` now carries the
   * view/background distinction.
   */
  type?: 'extension' | 'theme';
  /**
   * Store/catalog category slug (e.g. `"ai"`, `"developer-tools"`, `"utilities"`).
   */
  category?: ExtensionCategory;
  lifecycle?: LifecycleSpec;
  /**
   * Worker bundle declaration. Present iff the extension declares at least
   * one `mode: "background"` command (or reserves a push-event subscription
   * for a future phase).
   */
  background?: BackgroundSpec;
  searchable?: boolean;
  icon?: ManifestIcon;
  commands: ExtensionCommand[];
  asyarSdk?: string;
  minAppVersion?: string;
  platforms?: string[];
  permissions?: string[];
  /**
   * Sidecar values for parameterized permissions, keyed by permission string.
   * Each key must also appear in `permissions`. Value shape is
   * permission-specific — `fs:watch` takes a `string[]` of glob patterns and
   * `network:lan` takes a `string[]` of `host-or-CIDR:port` endpoints.
   */
  permissionArgs?: Record<string, unknown>;
  /** Extension-level preferences (apply to all commands). */
  preferences?: PreferenceDeclaration[];
  /**
   * On-demand sidecar runtimes (e.g. a future `yt-dlp`/`ffmpeg`) this
   * extension needs. Downloaded once and shared across consumers; declared
   * names must be known to the launcher's runtime catalog or the extension
   * is rejected at discovery.
   */
  runtimes?: string[];
  /**
   * Extension-level actions (show when any command from this extension is selected).
   */
  actions?: ManifestAction[];
  /** Tools that this extension exposes for invocation by the launcher or other extensions. */
  tools?: ManifestTool[];
  /** Web search engines contributed by this extension. */
  webSearchEngines?: ManifestWebSearchEngine[];
  /** Web content scrapers / markdown readers contributed by this extension. */
  webReaders?: ManifestWebReader[];
  /** AI model & inference providers contributed by this extension. */
  aiProviders?: ManifestAiProvider[];
  /** Remote / cloud file search providers contributed by this extension. */
  fileSearchProviders?: ManifestFileSearchProvider[];
  /**
   * Walkthrough tasks this extension teaches. The launcher decides when each
   * is complete by watching real usage — declaring a task requires no
   * completion code in the extension itself.
   */
  walkthrough?: WalkthroughTaskDecl[];
}

export interface ExtensionCommand {
  name: string;
  description: string;
  /** Text that triggers this command. */
  trigger?: string;
  /** Unique command identifier. */
  id: string;
  /**
   * Execution mode. `"view"` commands open the on-demand view iframe and
   * render the component named by `component`. `"background"` commands
   * execute in the always-on worker context. Replaces the legacy
   * `resultType` field.
   */
  mode?: 'view' | 'background';
  icon?: ManifestIcon;
  /**
   * Name of the Svelte component exported by the extension's `view.ts`
   * entry. Required iff `mode === "view"`; forbidden when
   * `mode === "background"`.
   */
  component?: string;
  schedule?: {
    intervalSeconds: number;
  };
  /**
   * If false, the command is excluded from the launcher's root search index.
   * Useful for scheduled background tasks or internal worker commands.
   * Defaults to true.
   */
  searchable?: boolean;
  /** Command-level preferences (apply only to this command). */
  preferences?: PreferenceDeclaration[];
  /**
   * Command-level actions (show when this specific command is selected).
   */
  actions?: ManifestAction[];
  /**
   * Declarative argument fields. When present, Tab on the selected command
   * promotes it into argument-entry mode; submitted values arrive under
   * `args.arguments.<name>` in the command handler. Max 3, required args
   * must precede optional ones.
   */
  arguments?: import('./CommandType').CommandArgument[];
  /**
   * Argument names of which at least one must carry a user value before the
   * command runs. Use when a command needs SOME input but no single argument
   * can be `required` — `caffeinate-for` wants hours, minutes or seconds and
   * does not mind which. Needs two or more names, none of them `required`.
   */
  requireAnyOf?: string[];
  /**
   * Optional per-command searchbar accessory declaration. When present
   * AND `mode === "view"`, the launcher renders a dropdown in the
   * top-right of the search bar that the active view's code reacts to
   * via the `searchBarAccessory.onChange` SDK API. Validated by the
   * manifest parser at install time — must have non-empty `options[]`,
   * and `default` (when present) must be one of those options' values.
   */
  searchBarAccessory?: import('./SearchBarAccessoryType').SearchBarAccessoryManifestDeclaration;
  /**
   * Only on `mode: "view"` commands. When true, the view extends under the
   * launcher's glass footer instead of stopping above it. Pad the
   * bottom of your scroller with `var(--shell-safe-bottom, 0px)` so the last
   * item can scroll clear; the variable is 0px wherever nothing overlays.
   */
  footerUnderlay?: boolean;
}

export interface ExtensionResultAction {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  shortcut?: string;
  actionId: string;
  actionPayload?: unknown;
}

export interface ExtensionResult {
  /** Optional stable identifier for this result (e.g. for dynamic or addressable commands). */
  id?: string;
  score: number;
  title: string;
  subtitle?: string;
  type: 'result' | 'view';
  action: () => void | Promise<void>;
  viewPath?: string;
  icon?: string;
  style?: 'default' | 'large';
  /**
   * Optional: when set, pressing Enter on this result dispatches a registered
   * action handler in the extension (instead of opening a view). Register the
   * handler with `context.proxies.actions.registerActionHandler(actionId, fn)`.
   * The handler receives `actionPayload` as its argument.
   */
  actionId?: string;
  /** Serializable payload delivered to the action handler. Must survive JSON. */
  actionPayload?: unknown;
  /** Optional label for the primary Enter action in the launcher footer (e.g. 'Open'). */
  primaryActionLabel?: string;
  /** Optional ⌘K panel actions contributed by the extension for this search result. */
  actions?: ExtensionResultAction[];
  /**
   * @internal Reserved for built-in features (Calculator, Currency, etc.) that
   * compute synthetic answers from the user's query. Third-party extensions
   * may set this field, but the launcher silently strips it before ranking.
   * Pin-to-top is not part of the public extension API.
   */
  priority?: 'top';
}

/**
 * An extension manifest enriched with runtime state, as returned by
 * `getAllExtensionsWithState()`. Matches the shape built by the
 * launcher's `extensionStateManager`.
 */
export interface ExtensionWithState {
  id: string;
  title: string;
  subtitle: string;
  type: string;
  keywords: string;
  enabled: boolean;
  version: string;
  isBuiltIn: boolean;
  compatibility: string | null;
  commands: ExtensionCommand[];
  preferences: PreferenceDeclaration[];
}

// Extension interface only contains functionality methods, no metadata
export interface Extension {
  initialize?(context: ExtensionContext): Promise<void> | void;
  activate?(): Promise<void> | void;
  deactivate?(): Promise<void> | void;
  onUnload?: () => void | Promise<void>;
  viewActivated?(viewId: string): Promise<void>;
  viewDeactivated?(viewId: string): Promise<void>;

  /**
   * Performs a complex search operation.
   *
   * @remarks
   * The search method should be used with caution due to its potential impact on performance and resource consumption.
   * It's designed for search queries that cannot be implemented using the standard command registration system.
   * For typical search functionalities, please utilize the command registration mechanism for better efficiency.
   */
  search?: (query: string) => Promise<ExtensionResult[]>;

  onViewSearch?: (query: string) => Promise<void>;
  onViewSubmit?: (query: string) => Promise<void>;
  onViewKeydown?: (event: {
    key: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
  }) => Promise<void>;

  // Required command handling method
  executeCommand: (commandId: string, args?: Record<string, unknown>) => Promise<unknown>;
}

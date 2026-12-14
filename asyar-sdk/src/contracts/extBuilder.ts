export type ExtensionType = 'view' | 'result' | 'logic' | 'theme';

export interface ScaffoldRequest {
  name: string;
  id: string;
  description: string;
  location: string;
  extensionType: ExtensionType;
}

export type AiBuildJobStatus = 'working' | 'waiting' | 'done' | 'failed';

export interface AiBuildStep {
  label: string;
  detail?: string;
}

export interface AiBuildPendingQuestion {
  questionId: string;
  prompt: string;
  inputKind: 'text' | 'confirm' | 'secret';
  placeholder?: string;
}

export interface AiBuildResult {
  extensionId: string;
  path: string;
  smokeSummary: string;
}

export interface AiBuildFailure {
  step: string;
  error: string;
  log: string;
}

export interface AiBuildJob {
  prompt: string;
  dir: string;
  status: AiBuildJobStatus;
  steps: AiBuildStep[];
  pendingQuestion: AiBuildPendingQuestion | null;
  result: AiBuildResult | null;
  failure: AiBuildFailure | null;
}

export interface AiBuildStartResult {
  ok: boolean;
  reason?: string;
}

export interface ReadyBuilderProviderSummary {
  id: string;
  label: string;
  needsClaudeRuntime: boolean;
}

export interface ReadyBuilderProvidersResponse {
  providers: ReadyBuilderProviderSummary[];
  defaultProviderId: string | null;
}

export interface AiBuildStateSnapshot {
  job: AiBuildJob | null;
  startingLabel: string;
}

export interface CreatedExtensionInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  path: string;
}

export interface SecretScanResult {
  leaked: boolean;
  path?: string;
}

/**
 * Host extension builder & developer tools service for scaffolding extensions,
 * running AI-assisted extension builds, and managing created extensions.
 */
export interface IExtBuilderService {
  /** Open the native folder picker for selecting a scaffold destination. Requires `extBuilder:manage`. */
  pickDirectory(): Promise<string | null>;
  /** Scaffold a new extension project from the built-in templates. Requires `extBuilder:manage`. */
  scaffold(request: ScaffoldRequest): Promise<void>;
  /** Subscribe to scaffold progress status messages. Returns disposer. Requires `extBuilder:read`. */
  onScaffoldProgress(callback: (status: string) => void): () => void;
  /** Return the current AI build job snapshot and runtime download label. Requires `extBuilder:read`. */
  getBuildState(): Promise<AiBuildStateSnapshot>;
  /** Subscribe to AI build state updates. Returns disposer. Requires `extBuilder:read`. */
  subscribeBuildState(callback: (state: AiBuildStateSnapshot) => void): () => void;
  /** Return configured AI providers ready for building extensions. Requires `extBuilder:read`. */
  listReadyProviders(): Promise<ReadyBuilderProvidersResponse>;
  /** Start an AI-assisted extension build. Requires `extBuilder:manage`. */
  startAiBuild(prompt: string, providerId?: string): Promise<AiBuildStartResult>;
  /** Answer a pending AI builder question. Requires `extBuilder:manage`. */
  answerQuestion(value: string): Promise<void>;
  /** Cancel the active AI build. Requires `extBuilder:manage`. */
  cancelBuild(): Promise<void>;
  /** Reset the current AI build job state. Requires `extBuilder:manage`. */
  resetBuild(): Promise<void>;
  /** Request host consent for missing builder runtimes. Requires `extBuilder:manage`. */
  approveRuntimes(runtimes: string[]): Promise<boolean>;
  /** List extensions created by the user / AI builder. Requires `extBuilder:read`. */
  listCreatedExtensions(): Promise<CreatedExtensionInfo[]>;
  /** Search created extensions using the host Rust search filter. Requires `extBuilder:read`. */
  searchCreatedExtensions(query: string): Promise<CreatedExtensionInfo[]>;
  /** Open an extension directory in the user's configured editor or file manager. Requires `extBuilder:manage`. */
  openInEditor(path: string): Promise<void>;
  /** Open a terminal at the extension directory, optionally running a command. Requires `extBuilder:manage`. */
  openTerminal(path: string, command?: string): Promise<void>;
  /** Prompt confirmation and open terminal to publish the extension. Requires `extBuilder:manage`. */
  publishExtension(path: string): Promise<void>;
  /** Scan an extension directory for hardcoded secrets. Requires `extBuilder:read`. */
  scanSecrets(path: string): Promise<SecretScanResult>;
}

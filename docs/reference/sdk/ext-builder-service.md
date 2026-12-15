# ExtBuilderService

Provides access to the host extension scaffolder, AI extension builder, and created-extension management for Developer Tools (`org.asyar.create-extension`).

Available in view contexts (`asyar-sdk/view`) via `context.getService<IExtBuilderService>('extBuilder')`.

## Permissions

- `extBuilder:read`: Required to read build state, ready providers, scaffold progress, created extensions, and scan secrets.
- `extBuilder:manage`: Required to pick destination folders, scaffold projects, start/answer/cancel/reset AI builds, approve runtime downloads, open projects in an editor or terminal, and publish extensions.

## API

### Scaffolding

- `pickDirectory(): Promise<string | null>` — Open the native folder picker for selecting a scaffold destination.
- `scaffold(request: ScaffoldRequest): Promise<void>` — Scaffold a new extension project from built-in templates, install/build, register it as a dev extension, and open it in the editor.
- `onScaffoldProgress(callback: (status: string) => void): () => void` — Subscribe to scaffold progress status messages.

### AI Extension Builder

- `getBuildState(): Promise<AiBuildStateSnapshot>` — Return the current AI build job and runtime download status label.
- `subscribeBuildState(callback: (state: AiBuildStateSnapshot) => void): () => void` — Subscribe to live AI build state updates.
- `listReadyProviders(): Promise<ReadyBuilderProvidersResponse>` — List configured AI providers ready for building extensions.
- `startAiBuild(prompt: string, providerId?: string): Promise<AiBuildStartResult>` — Start an AI-assisted extension build.
- `answerQuestion(value: string): Promise<void>` — Answer a pending AI builder question.
- `cancelBuild(): Promise<void>` — Cancel the active AI build.
- `resetBuild(): Promise<void>` — Reset the current AI build job state.
- `approveRuntimes(runtimes: string[]): Promise<boolean>` — Prompt the user for host consent to download missing builder runtimes.

### Created Extensions

- `listCreatedExtensions(): Promise<CreatedExtensionInfo[]>` — List extensions created in `~/AsyarExtensions`.
- `searchCreatedExtensions(query: string): Promise<CreatedExtensionInfo[]>` — Search created extensions via the host Rust filter.
- `openInEditor(path: string): Promise<void>` — Open an extension directory in the configured editor or file manager.
- `openTerminal(path: string, command?: string): Promise<void>` — Open a terminal at the extension directory, optionally running a command.
- `publishExtension(path: string): Promise<void>` — Prompt confirmation and open a terminal running `pnpm exec asyar publish`.
- `scanSecrets(path: string): Promise<SecretScanResult>` — Scan an extension directory for hardcoded secrets.

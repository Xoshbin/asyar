---
order: 1
---

## 6. The Manifest — Complete Reference

`manifest.json` lives in the project root alongside your build output. All
fields are listed below.

### Root-level fields

| Field            | Type                      | Required    | Constraints                                                                                                                                                | Description                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`             | `string`                  | ✅          | Regex: `/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/`                                                                                                             | Reverse-domain unique identifier. **Must exactly match the directory name on disk.** Example: `com.yourname.my-extension`                                                                                                                                                                                                                                                           |
| `name`           | `string`                  | ✅          | 2–50 characters                                                                                                                                            | Human-readable display name shown in the launcher.                                                                                                                                                                                                                                                                                                                                  |
| `version`        | `string`                  | ✅          | Valid semver                                                                                                                                               | Used by `asyar publish` for GitHub Release tagging. Increment before each `publish`.                                                                                                                                                                                                                                                                                                |
| `description`    | `string`                  | ✅          | 10–200 characters                                                                                                                                          | Short description shown in the store and launcher.                                                                                                                                                                                                                                                                                                                                  |
| `author`         | `string`                  | ✅          | —                                                                                                                                                          | Your name or organization. Shown in the store.                                                                                                                                                                                                                                                                                                                                      |
| `type`           | `"extension" \| "theme"`  | ❌          | Defaults to `"extension"`                                                                                                                                  | The top-level type. `"extension"` is the unified Tier 2 type — its commands choose `mode` independently. `"theme"` is a CSS-only restyle (see [Theme](./extension-types/theme.md)). The legacy values `"view"` and `"result"` are rejected at parse time.                                                                                                                           |
| `commands`       | `array`                   | conditional | At least one entry, OR `searchable: true`, OR a `background.main` entry                                                                                    | See [per-command fields](#the-commands-array--per-command-fields). Empty / absent only allowed for themes or pure-searchable extensions.                                                                                                                                                                                                                                            |
| `background`     | `object`                  | conditional | `{ "main": "<path>" }`                                                                                                                                     | Path to the compiled worker bundle. Required when any command has `mode: "background"`, or when `searchable: true`. Optional otherwise. See [extension runtime](../explanation/extension-runtime.md).                                                                                                                                                                               |
| `searchable`     | `boolean`                 | ❌          | —                                                                                                                                                          | When `true`, the launcher forwards global search queries to your worker's `search()` method and in-view input to `onViewSearch()` / `onViewSubmit()`. Requires `background.main`.                                                                                                                                                                                                   |
| `permissions`    | `string[]`                | ❌          | Known strings only                                                                                                                                         | Declare every permission your extension needs. See [permissions reference](./permissions.md).                                                                                                                                                                                                                                                                                       |
| `permissionArgs` | `object`                  | ❌          | Each key must also appear in `permissions`                                                                                                                 | Sidecar for parameterized permissions. Shape is permission-specific: glob arrays for `fs:watch` and `files:read`, optional program/scheme arrays for shell permissions, and reference objects for `network:secrets` (see below).                                                                                                                                                    |
| `runtimes`       | `string[]`                | ❌          | Known runtime names only: `bun`, `claude`, `uv`                                                                                                            | On-demand sidecar runtimes your extension needs at execution time. Nothing is bundled with the app — a declared runtime is downloaded once on first use (behind a consent dialog that shows its download size alongside your permissions) and shared across every extension that requests it. Unknown names are rejected at parse time.                                             |
| `icon`           | `string \| object`        | ❌          | Emoji, `"icon:<name>"`, relative image path (e.g. `"icon.png"`), or an object (see [Icons](design-system/icons.md))                                        | Default icon for the extension and its commands. Built-in icons use the `icon:` prefix (e.g. `"icon:calculator"`), emojis are used as-is (e.g. `"🧪"`), and relative image paths are resolved via `asyar-extension://`. **Remote URLs are not allowed here** — manifest icons must be bundled or emoji.                                                                             |
| `minAppVersion`  | `string`                  | ❌          | Valid semver                                                                                                                                               | Minimum Asyar app version. Extension will be marked incompatible if the app is older.                                                                                                                                                                                                                                                                                               |
| `asyarSdk`       | `string`                  | ❌          | Semver range                                                                                                                                               | SDK version requirement (e.g. `"^2.7.0"`). Extension will not load if the bundled SDK is older.                                                                                                                                                                                                                                                                                     |
| `platforms`      | `string[]`                | ❌          | `"macos"`, `"windows"`, `"linux"`                                                                                                                          | Restrict the extension to specific operating systems. Omit entirely for a universal extension. Extensions that don't support the current OS are hidden in the store and blocked from loading.                                                                                                                                                                                       |
| `preferences`    | `PreferenceDeclaration[]` | ❌          | See [Preferences reference](./sdk/preferences.md) (`textfield`, `password`, `number`, `checkbox`, `dropdown`, `aiModel`, `appPicker`, `file`, `directory`) | Extension-level user-configurable settings. Auto-rendered as a settings panel in the launcher's Extensions tab, injected into `context.preferences` at extension boot, and synced across devices (except `password` type, which stays on-device).                                                                                                                                   |
| `tools`          | `ManifestTool[]`          | ❌          | Each `id` must be unique within the extension and must not contain `:`. Requires `tools:register` permission.                                              | Tools your extension exports to the agent runtime. See [Built-in Tools Reference](./builtin-tools.md) for Tier 1 tools and [Register extension tools](../how-to/register-extension-tools.md) for the authoring guide. Runtime API documented at [ToolsService](./sdk/tools-service.md).                                                                                             |
| `lifecycle`      | `LifecycleSpec`           | ❌          | `{ "disableable"?: boolean, "background"?: boolean }`                                                                                                      | Lifecycle policy declaration. Tier 2 extensions default to `disableable: true`. Only required core platform infrastructure (`system` and `settings`) is locked with `disableable: false`; all 16 user-facing bundled features explicitly declare `disableable: true` and can be toggled off by users in Settings → Extensions without disabling their underlying platform services. |
| `walkthrough`    | `WalkthroughTask[]`       | ❌          | Each `id` must be unique within the extension and match `/^[A-Za-z0-9._-]+$/`.                                                                             | Tasks that teach your extension's features, shown in the launcher's **Walkthrough** command. See [the walkthrough section](#walkthrough--teaching-your-features) below. No permission required and no runtime code — the launcher decides when each task is complete by watching real usage.                                                                                        |

### Removed fields (rejected at parse time)

The manifest schema is closed (`#[serde(deny_unknown_fields)]`). The
following legacy fields are no longer accepted; they will cause the
extension to fail discovery with an unknown-field error:

| Field                    | Replacement                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Top-level `defaultView`  | Each `mode: "view"` command declares its own `component`.                                                              |
| Top-level `main`         | Worker entry is declared via `background.main`; the view iframe loads `view.html` from the package root by convention. |
| Per-command `resultType` | Per-command `mode` (`"view"` ↔ `"view"`; `"no-view"` ↔ `"background"`).                                                |
| Per-command `view`       | Per-command `component` (required iff `mode: "view"`).                                                                 |

### ID naming rules

- Format: `reverse.domain.extensionname` — dot-separated segments, each starting with a lowercase letter, followed only by lowercase letters and digits.
- Regex: `/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/`
- **The directory on disk must be named exactly the same as `id`.** Asyar discovers extensions by directory name.
- ✅ Valid: `com.acme.mytool`, `io.github.username.extension`, `org.myteam.util`
- ❌ Invalid: `MyExtension`, `com.acme.my-tool` (hyphens), `com.ACME.tool`

### The `commands` array — per-command fields

| Field                | Type                            | Required    | Description                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`                        | ✅          | Unique within the extension. Used as the command's programmatic key.                                                                                                                                                                                                                                                                                                                                       |
| `name`               | `string`                        | ✅          | Display name shown in the launcher when the user searches.                                                                                                                                                                                                                                                                                                                                                 |
| `description`        | `string`                        | ✅          | One-line description shown as subtitle.                                                                                                                                                                                                                                                                                                                                                                    |
| `mode`               | `"view" \| "background"`        | ✅          | `"view"` opens a panel in the view iframe. `"background"` runs the command headlessly in the worker iframe.                                                                                                                                                                                                                                                                                                |
| `component`          | `string`                        | conditional | Required when `mode === "view"`. Forbidden when `mode === "background"`. The Svelte component your `view.ts` exports under that name.                                                                                                                                                                                                                                                                      |
| `icon`               | `string \| object`              | ❌          | Emoji, `"icon:<name>"`, relative image path (e.g. `"icons/run.png"`), or an object (see [Icons](design-system/icons.md)). Relative paths point at a file bundled with the extension and are served via `asyar-extension://`. Remote URLs are rejected. Overrides the extension-level icon.                                                                                                                 |
| `trigger`            | `string`                        | ❌          | Keyword that triggers this command (legacy field).                                                                                                                                                                                                                                                                                                                                                         |
| `schedule`           | `{ intervalSeconds: number }`   | ❌          | Declares a recurring background timer. The command is dispatched to the worker every `intervalSeconds` seconds. Requires `mode: "background"`. Range: 10–86400 seconds. See [Background scheduling](./background-scheduling.md).                                                                                                                                                                           |
| `searchable`         | `boolean`                       | ❌          | If `false`, the command is excluded from the launcher's root search index. Useful for scheduled background tasks or internal worker commands. Defaults to `true`.                                                                                                                                                                                                                                          |
| `preferences`        | `PreferenceDeclaration[]`       | ❌          | Command-scoped preferences (as opposed to the extension-level ones on the root). At runtime, a command sees the union of extension-level and command-level preferences, with command-level shadowing extension-level on name collision. Reached via `context.preferences.commands[commandId][name]`. See [Preferences reference](./sdk/preferences.md).                                                    |
| `arguments`          | `CommandArgument[]`             | ❌          | Inline chip-row inputs collected in the search bar before the command runs. Max 3 per command; required args must precede optional ones. Values arrive at the handler under `args.arguments.<name>`. See [Command arguments reference](./command-arguments.md).                                                                                                                                            |
| `searchBarAccessory` | `SearchBarAccessoryDeclaration` | ❌          | Per-command dropdown the launcher renders in the top-right of the search bar while the view is active. Only valid when `mode === "view"`. See [Search bar accessory reference](./searchbar-accessory.md).                                                                                                                                                                                                  |
| `footerUnderlay`     | `boolean`                       | ❌          | Only valid when `mode === "view"`. When `true`, the view extends under the launcher's glass footer instead of stopping above it. Pad the bottom of your scroller with `var(--shell-safe-bottom, 0px)` so the last item scrolls clear of the footer; the variable is `0px` with the classic footer style and for views that don't opt in. Launchers older than this field reject manifests that declare it. |

> **Deeplink triggering:** Every command in an enabled extension is automatically reachable via `asyar://extensions/{id}/{commandId}?args` URLs. No manifest declaration needed. See [Deeplink triggering](./deeplink-triggering.md).

> **Removed: `actions`.** The root-level and per-command `actions` fields no longer do anything. Manifests that still declare them keep loading (ignored, with a logged notice) until launcher 0.2.0, after which they are rejected. See [Actions](./actions.md).

### The `tools` array — per-tool fields (ManifestTool)

The root-level `tools` field declares the tools your extension contributes to the agent runtime. Each entry is a `ManifestTool`:

| Field         | Type                      | Required | Constraints                                        | Description                                                                                                                                                                          |
| ------------- | ------------------------- | -------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`          | `string`                  | ✅       | Unique within the extension. Must NOT contain `:`. | Short programmatic identifier (e.g. `lookup-contact`). The Rust registry builds the fully-qualified id as `<extensionId>:<id>`, so the colon character is reserved as the separator. |
| `name`        | `string`                  | ✅       | Non-empty                                          | Human-readable label shown to the agent and in the tool-picker UI.                                                                                                                   |
| `description` | `string`                  | ✅       | Non-empty                                          | What the tool does. The agent LLM reads this when deciding whether to invoke the tool — write it as a clear, concise imperative sentence.                                            |
| `parameters`  | `Record<string, unknown>` | ✅       | Valid JSON Schema object                           | Describes the tool's input arguments. The agent passes an object conforming to this schema when it invokes your tool; your handler receives it as `args`.                            |

The `tools:register` permission must also be declared in `permissions`. Without it, the launcher rejects the manifest.

See [ToolsService](./sdk/tools-service.md) for the runtime API (`registerTool`, `unregisterTool`, `listTools`) and the [Register extension tools](../how-to/register-extension-tools.md) guide for the end-to-end authoring flow.

### The `webSearchEngines` array — per-engine fields (ManifestWebSearchEngine)

The root-level `webSearchEngines` field declares web search providers contributed by your extension to ground AI queries. Each entry is a `ManifestWebSearchEngine`:

| Field                | Type      | Required | Constraints                                   | Description                                                                                                       |
| -------------------- | --------- | -------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`  | ✅       | Unique within extension, `^[a-z0-9_-]{1,64}$` | Short programmatic identifier. Fully qualified in the host as `ext:<extensionId>:<id>`.                           |
| `name`               | `string`  | ✅       | Non-empty                                     | Human-readable label shown in **Settings → AI → Web Search**.                                                     |
| `description`        | `string`  | ❌       | —                                             | Short summary displayed in Settings under the engine selector.                                                    |
| `homepage`           | `string`  | ❌       | Starts with `http://` or `https://`           | Product or provider homepage linked in Settings.                                                                  |
| `requiresApiKey`     | `boolean` | ❌       | Defaults to `false`                           | If `true`, Asyar renders a secure API key field in Settings and stores the credential encrypted in local storage. |
| `apiKeyOptional`     | `boolean` | ❌       | Defaults to `false`                           | If `true`, the engine supports an optional API key (e.g. for higher rate limits).                                 |
| `apiKeyPlaceholder`  | `string`  | ❌       | —                                             | Custom placeholder text for the API key input field.                                                              |
| `apiKeyHelpUrl`      | `string`  | ❌       | Starts with `http://` or `https://`           | Link to provider documentation or console where the user can obtain an API key.                                   |
| `requiresBaseUrl`    | `boolean` | ❌       | Defaults to `false`                           | If `true`, Asyar prompts for a custom endpoint / base URL in Settings.                                            |
| `baseUrlPlaceholder` | `string`  | ❌       | —                                             | Custom placeholder text for the endpoint URL field.                                                               |

**Requirements:**

- The extension must declare `"permissions": ["network", "ai:web-search"]`.
- The extension must declare a headless worker bundle via `background.main`.
- Theme extensions (`type === "theme"`) cannot declare `webSearchEngines`.

See [AiService](./sdk/ai-service.md#web-search-engine-spi) for the runtime registration API and the [Contribute a Web Search Engine](../how-to/contribute-web-search-engine.md) guide.

### The `aiProviders` array — per-provider fields (ManifestAiProvider)

The root-level `aiProviders` field declares custom AI model and inference providers contributed by your extension. Each entry is a `ManifestAiProvider`:

| Field                | Type                | Required | Constraints                                   | Description                                                                                              |
| -------------------- | ------------------- | -------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`            | ✅       | Unique within extension, `^[a-z0-9_-]{1,64}$` | Short programmatic identifier. Fully qualified in the host as `ext:<extensionId>:<id>`.                  |
| `name`               | `string`            | ✅       | Non-empty                                     | Human-readable label shown in **Settings → AI** and the provider selector.                               |
| `description`        | `string`            | ❌       | —                                             | Short summary displayed in Settings under the provider row.                                              |
| `homepage`           | `string`            | ❌       | Starts with `http://` or `https://`           | Product or provider homepage linked in Settings.                                                         |
| `requiresApiKey`     | `boolean`           | ❌       | Defaults to `true` (unless `apiKeyOptional`)  | If `true`, Asyar prompts for an API key in Settings and stores the credential encrypted on disk.         |
| `apiKeyOptional`     | `boolean`           | ❌       | Defaults to `false`                           | If `true`, the provider supports an optional API key (e.g. for free tiers or local servers).             |
| `apiKeyPlaceholder`  | `string`            | ❌       | —                                             | Custom placeholder text for the API key input field.                                                     |
| `apiKeyHelpUrl`      | `string`            | ❌       | Starts with `http://` or `https://`           | Link to provider documentation or console where the user can obtain an API key.                          |
| `requiresBaseUrl`    | `boolean`           | ❌       | Defaults to `false`                           | If `true`, Asyar prompts for a custom endpoint / base URL in Settings.                                   |
| `baseUrlPlaceholder` | `string`            | ❌       | —                                             | Custom placeholder text for the endpoint URL field.                                                      |
| `models`             | `ManifestAiModel[]` | ❌       | Static model list                             | Array of static model definitions (`id`, `name`, optional `contextWindow`, optional `reasoningEfforts`). |

**Per-model fields (`ManifestAiModel`):**

| Field              | Type       | Required | Constraints              | Description                                                                        |
| ------------------ | ---------- | -------- | ------------------------ | ---------------------------------------------------------------------------------- |
| `id`               | `string`   | ✅       | Unique within provider   | Programmatic model identifier sent to inference requests.                          |
| `name`             | `string`   | ✅       | Non-empty                | Human-readable model label displayed in the model selector.                        |
| `contextWindow`    | `number`   | ❌       | Integer > 0              | Maximum context window size in tokens.                                             |
| `reasoningEfforts` | `string[]` | ❌       | e.g. `["low", "medium"]` | Supported reasoning effort levels for models that support reasoning configuration. |

**Requirements:**

- The extension must declare `"permissions": ["network", "ai:provider"]`.
- The extension must declare a headless worker bundle via `background.main`.
- Theme extensions (`type === "theme"`) cannot declare `aiProviders`.

See [AiService](./sdk/ai-service.md#ai-model--inference-providers-spi) for the runtime registration API and the [Contribute an AI Provider](../how-to/contribute-ai-provider.md) guide.

### The `webReaders` array — per-reader fields (ManifestWebReader)

The root-level `webReaders` field declares web content scraping and Markdown extraction readers contributed by your extension for AI agent tools. Each entry is a `ManifestWebReader`:

| Field                | Type      | Required | Constraints                                   | Description                                                                                                       |
| -------------------- | --------- | -------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`  | ✅       | Unique within extension, `^[a-z0-9_-]{1,64}$` | Short programmatic identifier. Fully qualified in the host as `ext:<extensionId>:<id>`.                           |
| `name`               | `string`  | ✅       | Non-empty                                     | Human-readable label shown in **Settings → AI → Web Reader**.                                                     |
| `description`        | `string`  | ❌       | —                                             | Short summary displayed in Settings under the reader selector.                                                    |
| `homepage`           | `string`  | ❌       | Starts with `http://` or `https://`           | Product or provider homepage linked in Settings.                                                                  |
| `requiresApiKey`     | `boolean` | ❌       | Defaults to `false`                           | If `true`, Asyar renders a secure API key field in Settings and stores the credential encrypted in local storage. |
| `apiKeyOptional`     | `boolean` | ❌       | Defaults to `false`                           | If `true`, the reader supports an optional API key (e.g. for higher rate limits).                                 |
| `apiKeyPlaceholder`  | `string`  | ❌       | —                                             | Custom placeholder text for the API key input field.                                                              |
| `apiKeyHelpUrl`      | `string`  | ❌       | Starts with `http://` or `https://`           | Link to provider documentation or console where the user can obtain an API key.                                   |
| `requiresBaseUrl`    | `boolean` | ❌       | Defaults to `false`                           | If `true`, Asyar prompts for a custom endpoint / base URL in Settings.                                            |
| `baseUrlPlaceholder` | `string`  | ❌       | —                                             | Custom placeholder text for the endpoint URL field.                                                               |

**Requirements:**

- The extension must declare `"permissions": ["network", "ai:web-reader"]`.
- The extension must declare a headless worker bundle via `background.main`.
- Theme extensions (`type === "theme"`) cannot declare `webReaders`.

See [AiService](./sdk/ai-service.md#web-reader-spi) for the runtime registration API and the [Contribute a Web Reader](../how-to/contribute-web-reader.md) guide.

### The `fileSearchProviders` array — per-provider fields (ManifestFileSearchProvider)

The root-level `fileSearchProviders` field declares remote and cloud drive file search providers contributed by your extension. Each entry is a `ManifestFileSearchProvider`:

| Field            | Type      | Required | Constraints                                   | Description                                                                                |
| ---------------- | --------- | -------- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`             | `string`  | ✅       | Unique within extension, `^[a-z0-9_-]{1,64}$` | Short programmatic identifier. Fully qualified in the host as `<extensionId>:<id>`.        |
| `name`           | `string`  | ✅       | Non-empty                                     | Display label shown in **Settings → Built-in Features → File Search** and result badges.   |
| `description`    | `string`  | ❌       | —                                             | Short summary displayed in Settings under the provider toggle.                             |
| `icon`           | `string`  | ❌       | —                                             | Icon name (e.g. `icon:google-drive`, `icon:folder`) or bundle asset.                       |
| `requiresAuth`   | `boolean` | ❌       | Defaults to `false`                           | If `true`, indicates the provider searches authenticated cloud documents.                  |
| `defaultEnabled` | `boolean` | ❌       | Defaults to `true`                            | Whether the provider is enabled upon installation. Can be toggled in File Search Settings. |

**Requirements:**

- The extension must declare `"permissions": ["network", "files:search-provider"]`.
- The extension must declare a headless worker bundle via `background.main`.
- Theme extensions (`type === "theme"`) cannot declare `fileSearchProviders`.

See the [Contribute a File Search Provider](../how-to/contribute-file-search-provider.md) guide.

### `walkthrough` — teaching your features

The **Walkthrough** command in the launcher is a task list that teaches Asyar
over time. Your extension contributes tasks to it the same way it contributes
commands — declaratively, in `manifest.json`.

You write no code for this. A task declares _what counts as having learned
it_, and the launcher decides when that happened by watching what the user
actually launches. There is no API to call and no completion event to emit.

Two consequences worth designing around:

- **Completion is retroactive.** The launcher measures a task against the
  user's whole usage history, not the history since the task shipped. A task
  you add in v2 of your extension opens already complete for someone who has
  been using that feature since v1.
- **Completion latches.** Once a task is done it stays done, even if the user
  later clears their usage history.

#### Per-task fields (WalkthroughTask)

| Field        | Type             | Required | Constraints                                    | Description                                                                                                                              |
| ------------ | ---------------- | -------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`         | `string`         | ✅       | Unique within the extension, `[A-Za-z0-9._-]+` | Short identifier. The launcher qualifies it as `wt_<extensionId>_<id>`, the same way commands become `cmd_<extensionId>_<commandId>`.    |
| `title`      | `string`         | ✅       | Non-empty                                      | The one line shown in the task list. Write the benefit, not the mechanism — "Never lose what you copied" beats "Use clipboard history".  |
| `summary`    | `string`         | ❌       | —                                              | Subtitle in the list. Defaults to a description generated from the completion rule.                                                      |
| `body`       | `string`         | ❌       | Markdown                                       | The detail page. Convention is a short "why this matters", then a `## To complete the task` section with numbered steps.                 |
| `icon`       | `string`         | ❌       | Emoji or `"icon:<name>"`                       | Shown beside the task in the list.                                                                                                       |
| `image`      | `string`         | ❌       | Local asset path                               | Preview image on the detail page. Must ship inside your extension — remote URLs are not fetched, so the walkthrough still works offline. |
| `order`      | `number`         | ❌       | Defaults to `0`                                | Ascending sort key across the whole combined list, not just your tasks. Ties break on id.                                                |
| `completion` | `CompletionRule` | ✅       | See below                                      | How the task decides it is done.                                                                                                         |

#### Completion rules

| Rule     | Shape                                                                    | Completes when                                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch` | `{ "type": "launch", "target": "<glob>" }`                               | Any launch matches `target`. Globs match against object ids — `cmd_<extensionId>_<commandId>` for commands, `app_<name>` for applications.                                                                      |
| `count`  | `{ "type": "count", "target": "<glob>", "times": n, "distinctDays": n }` | `times` matching launches have happened **and** they span `distinctDays` separate days. Both default to 1. Counts sum and days union across every id the glob matches.                                          |
| `state`  | `{ "type": "state", "probe": "<name>", "atLeast": n }`                   | A launcher-reported counter reaches `atLeast` (default 1). For facts no launch can express — `snippets.count`, `portals.count`, `notes.count`, `aliases.count`, `shortcuts.count`, `extensions.installedCount`. |
| `manual` | `{ "type": "manual" }`                                                   | Never automatically. The user ticks it themselves. Use this only when nothing observable corresponds to the task.                                                                                               |

Use `distinctDays` when the point of the feature is the habit rather than the
visit. "Opened clipboard history once" teaches nobody anything; "reached for
it on three separate days" means it stuck.

```json
{
  "walkthrough": [
    {
      "id": "first-search",
      "title": "Find a track without leaving the keyboard",
      "summary": "Search your library straight from Asyar",
      "icon": "icon:store",
      "order": 50,
      "body": "Type an artist and hit Enter.\n\n## To complete the task\n\nRun **Search Library** and open a result.",
      "completion": { "type": "launch", "target": "cmd_com.you.music_search" }
    }
  ]
}
```

### Validation rules

The Rust discovery parser enforces:

- `type` defaults to `"extension"`. Only `"extension"` and `"theme"` are legal — `"view"` / `"result"` are rejected.
- `type === "theme"` requires an empty / absent `commands` array, forbids `background`, and requires a sibling `theme.json`.
- `type === "extension"` requires at least one of: a non-empty `commands` array, `searchable: true`, or `background.main`. A fully empty extension is rejected.
- `mode === "view"` requires a non-empty `component` string.
- `mode === "background"` forbids `component`.
- At least one `mode === "background"` command — or `searchable: true` — requires `background.main`.
- `background.main` without any background commands and without `searchable` is permitted (push-event-only extensions).
- `webSearchEngines` requires `background.main` and both `network` and `ai:web-search` permissions. It is forbidden on `type === "theme"`. Each engine id must match `^[a-z0-9_-]{1,64}$`, names must be non-empty, and `homepage` / `apiKeyHelpUrl` must start with `http://` or `https://`.
- `aiProviders` requires `background.main` and both `network` and `ai:provider` permissions. It is forbidden on `type === "theme"`. Each provider id must match `^[a-z0-9_-]{1,64}$`, names must be non-empty, `homepage` / `apiKeyHelpUrl` must start with `http://` or `https://`, and model declarations must have non-empty unique `id`s and non-empty `name`s.
- `webReaders` requires `background.main` and both `network` and `ai:web-reader` permissions. It is forbidden on `type === "theme"`. Each reader id must match `^[a-z0-9_-]{1,64}$`, names must be non-empty, and `homepage` / `apiKeyHelpUrl` must start with `http://` or `https://`.
- `fileSearchProviders` requires `background.main` and both `network` and `files:search-provider` permissions. It is forbidden on `type === "theme"`. Each provider id must match `^[a-z0-9_-]{1,64}$` and names must be non-empty.
- Unknown fields are rejected via `#[serde(deny_unknown_fields)]`. Old manifests with `defaultView` / `resultType` / etc. fail discovery.

**Icon resolution (not discovery validation).** Discovery accepts any `icon` string; the icon resolver then ignores `https://` URLs because manifest and command icons must be bundled or emoji. An unresolved command icon falls back to the resolved extension icon, if available; an unresolved root icon has no resolved icon. Remote icons are only accepted at runtime from search results and registered actions (see [Remote icons](design-system/icons.md#remote-icons)).

### Parameterized permissions — `permissionArgs`

Some permissions need a value in addition to being declared. Those values live in the `permissionArgs` object, keyed by the permission name:

```json
{
  "permissions": ["fs:watch"],
  "permissionArgs": {
    "fs:watch": ["~/Library/Shortcuts/**", "~/.ssh/config"]
  }
}
```

**Rules enforced at manifest load time:**

- Every key in `permissionArgs` must also appear in `permissions`. Declaring `permissionArgs.fs:watch` without `"fs:watch"` in `permissions` is rejected.
- The reverse is also enforced for `fs:watch` — declaring the permission without providing the patterns is rejected (you'd have no scope to watch).
- `fs:watch` value must be `string[]`. Each entry is a [`globset`](https://docs.rs/globset/)-compatible pattern (`*`, `**`, `?`, `[abc]`, `{a,b}`).
- Leading `~/` is expanded to the user's home directory at load time.
- Every pattern must resolve **under `$HOME` or `/tmp`**. Patterns resolving to `/etc`, `/usr`, another user's home, or absolute system paths are rejected.

#### LAN endpoint schema

Declare both `network` and `network:lan`. The `permissionArgs["network:lan"]`
entry is optional: omit it when users will manage the allowlist in Settings →
Extensions → Local network devices or when the extension prompts for devices in-flow
using `network.requestLanDevice()` or `network.requestLanHost()`. When present, it must be
a non-empty array of exact LAN endpoints. Entries use `host:port` or canonical `CIDR:port`;
bracket IPv6 and IPv6 CIDRs, for example `[fd00::/8]:8123`.

```json
{
  "permissions": ["network", "network:lan"]
}
```

```json
{
  "permissions": ["network", "network:lan"],
  "permissionArgs": {
    "network:lan": ["speaker.local:1400", "192.168.0.0/16:1400"]
  }
}
```

The Rust host resolves and pins the destination on every request and redirect.
All DNS answers must match the declared endpoint. Loopback, link-local, and
cloud metadata targets remain unavailable even if listed. `network:lan` applies
to HTTP and WebSocket connections. It does not grant raw UDP/multicast
sockets directly to the extension sandbox; discovery is user-mediated through
the launcher's in-flow device picker dialog (`network.requestLanDevice()`) or Settings UI.

See [`NetworkService`](./sdk/network-service.md#local-network-access) for the runtime surface.

#### Secret reference schema

`permissionArgs["network:secrets"]` is an array of named reference objects.
Declare both `network` and `network:secrets` in `permissions`.

```json
{
  "permissions": ["network", "network:secrets"],
  "permissionArgs": {
    "network:secrets": [
      {
        "name": "cli-token",
        "sources": [
          {
            "type": "keychain",
            "service": "Some-CLI-credentials",
            "account": null,
            "pointer": "/oauth/accessToken"
          },
          {
            "type": "jsonFile",
            "path": "~/.somecli/.credentials.json",
            "pointer": "/oauth/accessToken"
          }
        ],
        "hosts": ["api.example.com"],
        "methods": ["GET"],
        "pathPrefixes": ["/api/usage"],
        "header": "Authorization",
        "template": "Bearer {secret}"
      }
    ]
  }
}
```

| Field                          | Shape                        | Meaning                                                                       |
| ------------------------------ | ---------------------------- | ----------------------------------------------------------------------------- |
| `name`                         | `string`                     | Reference name passed in `RequestOptions.secretRefs`.                         |
| `sources`                      | source object array          | Declared alternative sources for the login token.                             |
| `sources[].type`               | `"keychain"` or `"jsonFile"` | Generic source kind, not a provider identifier.                               |
| `sources[].service`, `account` | `string`, `string \| null`   | Keychain service and optional account.                                        |
| `sources[].path`               | `string`                     | JSON file path; `~/` denotes the user's home directory.                       |
| `sources[].pointer`            | `string`                     | JSON Pointer to the token in the source JSON.                                 |
| `hosts`                        | `string[]`                   | Exact ASCII/punycode hosts, optionally `host:port`; HTTPS only, no wildcards. |
| `methods`                      | `string[]`, optional         | Allowed methods; defaults to `["GET"]`.                                       |
| `pathPrefixes`                 | `string[]`, optional         | Restrict destinations to the declared path prefixes.                          |
| `header`                       | `string`                     | Header into which the host injects the secret.                                |
| `template`                     | `string`                     | Header value template containing `{secret}`, e.g. `Bearer {secret}`.          |

The permission review displays source locations and destinations, not token
values. See [NetworkService](./sdk/network-service.md#secret-references) for
redaction, timeout/response limits, and expired-token handling.

### Permission Consent and Review

When an extension declares permissions or updates its declared permission set:

- **Initial Linking / Installation / Updates:** Extensions that declare permissions require user consent before those permissions are registered in the Rust security registry.
- **Proactive Prompt on Command Launch:** If an extension has unreviewed permissions (e.g. freshly linked via `asyar link` or updated), launching any command of that extension from the launcher automatically triggers the permission consent review dialog before opening the view or dispatching the background command.
- **Consent Decision Flow:**
  - If the user accepts, the consent record is persisted, permissions are registered immediately (and running background workers are remounted), and the command execution proceeds normally.
  - If the user declines or cancels, command execution aborts cleanly without navigating or dispatching.

### Complete manifest example

```json
{
  "id": "com.yourname.note-search",
  "name": "Note Search",
  "version": "2.2.0",
  "description": "Search and preview your local Markdown notes.",
  "author": "Jane Dev",
  "icon": "📝",
  "type": "extension",
  "background": { "main": "dist/worker.js" },
  "searchable": true,
  "asyarSdk": "^2.7.0",
  "minAppVersion": "1.0.0",
  "platforms": ["macos", "linux"],
  "permissions": ["network", "notifications:send"],
  "preferences": [
    {
      "name": "notesDirectory",
      "type": "directory",
      "title": "Notes directory",
      "description": "Root folder to index.",
      "required": true
    },
    {
      "name": "previewFontSize",
      "type": "number",
      "title": "Preview font size",
      "default": 14
    }
  ],
  "commands": [
    {
      "id": "search",
      "name": "Search Notes",
      "description": "Live search your local notes as you type",
      "mode": "view",
      "component": "DetailView",
      "icon": "🔍"
    },
    {
      "id": "new-note",
      "name": "New Note",
      "description": "Create a new blank note",
      "mode": "background",
      "icon": "✏️"
    },
    {
      "id": "sync-notes",
      "name": "Sync Notes",
      "description": "Periodically sync notes from remote",
      "mode": "background",
      "searchable": false,
      "schedule": { "intervalSeconds": 300 },
      "preferences": [
        {
          "name": "remoteUrl",
          "type": "textfield",
          "title": "Remote sync URL"
        }
      ]
    }
  ]
}
```

---

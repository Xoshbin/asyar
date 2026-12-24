# Contributing to Asyar

Thank you for your interest in contributing to Asyar! Whether you're fixing a bug, improving documentation, building an extension, or proposing a new feature, we're excited to have you in our community.

---

## Community & Questions

- **Discord**: Join our [Discord Server](https://discord.gg/vvYRXrs7Xa) for live discussions, brainstorming, and developer support.
- **GitHub Discussions**: Use [Discussions](https://github.com/Xoshbin/asyar/discussions) for Q&A, general inquiries, and feature proposals.
- **GitHub Issues**: Use [Issues](https://github.com/Xoshbin/asyar/issues) to report bugs and track roadmap items.
- **Code of Conduct**: We expect all community members to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

---

## Getting Started & Development Setup

### Prerequisites

- **Node.js**: >= 20
- **pnpm**: >= 10.26
- **Rust toolchain**: Latest stable (via `rustup`)
- **Platform dependencies**:
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux**: Standard Tauri/WebKitGTK dependencies (`libwebkit2gtk-4.1-dev`, `build-essential`, `libssl-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`)
  - **Windows**: Visual Studio C++ Build Tools & WebView2

### Initial Setup

Clone the repository and run the setup script:

```bash
git clone https://github.com/Xoshbin/asyar.git
cd asyar
node setup.mjs
```

`node setup.mjs` handles the full bootstrapping process:

1. Installs workspace dependencies with `pnpm install`
2. Generates required code artifacts and type definitions
3. Builds the `asyar-sdk` package
4. Runs `asyar doctor` to verify system requirements

> First-party, default bundled, theme, and community extensions live in a separate monorepo: [`Xoshbin/asyar-extensions`](https://github.com/Xoshbin/asyar-extensions).

---

## Repository Structure

Asyar is organized as a pnpm monorepo:

- **`asyar-launcher/`**: The core desktop launcher application.
  - `src/`: Svelte 5 frontend UI, services, and built-in features.
  - `src-tauri/`: Rust backend (window management, search indexing, native OS integration, usage DB).
- **`asyar-sdk/`**: The developer SDK and contracts used by extensions (`view`, `worker`, `contracts`, and `cli`).
- **`asyar-ext-builder/`**: The extension packaging and build toolchain.
- **`docs/`**: Full developer documentation organized under the [Diátaxis framework](https://diataxis.fr/).

First-party, default bundled, theme, and community extensions are maintained in the separate [`Xoshbin/asyar-extensions`](https://github.com/Xoshbin/asyar-extensions) monorepo.

---

## Common Development Commands

All commands can be run from the root directory:

```bash
# Run the desktop launcher in development mode
pnpm dev

# Run unit tests across the launcher
pnpm --filter asyar test:run

# Run i18n static analysis & translation enforcement tests
pnpm --dir asyar-launcher test:run src/services/i18n/noHardcodedStrings.test.ts

# Run Rust unit tests
cd asyar-launcher/src-tauri && cargo test

# Verify design system token usage
pnpm check:design

# Format all files with Prettier
pnpm format

# Run the complete local CI verification matrix
pnpm check:ci
```

---

## Internationalization (i18n) & Translations

Asyar enforces a strict **Zero-Hardcoded-Strings** policy across the entire launcher frontend UI.

1. **User-Facing Strings**:
   - Never write raw text literals in Svelte templates (`<p>`, `<span>`, `<button>`, etc.), component props or attributes (`label`, `title`, `description`, `placeholder`, `hint`, `subtitle`, `message`, `aria-label`, `alt`), or in `.ts` code that produces user-visible text (action labels, dialogs, toasts, notifications).
   - Always import and call `t('namespace.key')` from `src/services/i18n`. Use `{name}`-style placeholders instead of template literals.
   - In Svelte 5 runes: For arrays containing translated strings, use `$derived([...])` to maintain reactivity when the active locale changes. For module-level constants, expose translated text as getters (a constant is otherwise evaluated once, before the system locale resolves).
   - Don't translate strings the code matches against, internal ids, or seed data stored in the user's database.
2. **Translation Catalogs**:
   - Base English translations live in [`asyar-launcher/src/locales/en.json`](asyar-launcher/src/locales/en.json).
   - When adding new keys, append them under the appropriate namespace (`search`, `actions`, `settings`, `features.<feature>`, `common`, or `components`).
   - Never delete or reorder existing keys in `en.json`.
3. **AST Static Analysis Enforcement**:
   - Svelte files are statically analyzed by an AST test suite ([`noHardcodedStrings.test.ts`](asyar-launcher/src/services/i18n/noHardcodedStrings.test.ts)), and `catalogs.test.ts` requires every locale to have exactly the keys and placeholders of `en.json`.
   - An invalid `t()` key, a missing or extra catalog key, or a hardcoded literal in a covered position fails local CI and pull request checks.
   - The suite does not scan `.ts` files, every attribute, or plain text in non-interactive elements, so review your diff for literals there yourself. See [Static AST Translation Enforcement](docs/explanation/locale-and-internationalization.md#8-static-ast-translation-enforcement).
4. **Contributing New Language Translations (Step-by-Step)**:
   - **Step 1 (Create file)**: Copy [`asyar-launcher/src/locales/en.json`](asyar-launcher/src/locales/en.json) to `asyar-launcher/src/locales/<locale>.json` using your language's ISO / BCP-47 code (e.g. `ckb.json` for Central Kurdish, `de.json` for German, `fr.json` for French, `ar.json` for Arabic, `es.json` for Spanish, `ja.json` for Japanese).
   - **Step 2 (Translate)**: Translate the string values into your target language. Keep the JSON object keys and hierarchy identical to `en.json`.
   - **Step 3 (Verify)**: Run the catalog verification test to ensure all keys and structures match:
     ```bash
     pnpm --dir asyar-launcher test:run src/services/i18n/
     ```
   - **Step 4 (Native strings)**: The tray menu and a few window titles are rendered by Rust, not the frontend. Add your language to [`asyar-launcher/src-tauri/src/locale/native.rs`](asyar-launcher/src-tauri/src/locale/native.rs) (the `match` is exhaustive, so the compiler lists what is missing) and run `cargo test --lib locale` from `asyar-launcher/src-tauri`.
   - For complete documentation on candidate fallbacks, manifest localization, and UI reactivity, see **[How to Add and Maintain Translations](docs/how-to/add-translations.md)**.

---

## Developer Documentation

Before diving deep into code, explore the developer documentation in [`docs/`](docs/):

- **[Tutorials](docs/tutorials/)**: Step-by-step guides to building extensions.
- **[How-To Guides](docs/how-to/)**: Focused instructions for specific developer tasks (e.g. [Adding Translations](docs/how-to/add-translations.md), publishing, debugging).
- **[Reference](docs/reference/)**: Manifest schemas, SDK APIs, CLI commands, design tokens, and icons.
- **[Explanation](docs/explanation/)**: Architecture deep-dives (two-tier extension model, IPC bridge, locale subsystem, and security isolation).

---

## Finding a Starter Task

If you want to contribute but aren't sure where to start:

1. **Translate Asyar into Your Language**:
   - Help make Asyar accessible worldwide by contributing locale catalogs for your native language in `asyar-launcher/src/locales/`.
2. **Build or Improve an Extension**:
   - Creating a new extension or improving an existing one in [`Xoshbin/asyar-extensions`](https://github.com/Xoshbin/asyar-extensions) (under `extensions/<name>/`) is the fastest, safest way to contribute without modifying core launcher internals.
   - See [`asyar-extensions/CONTRIBUTING.md`](https://github.com/Xoshbin/asyar-extensions/blob/main/CONTRIBUTING.md) for the monorepo PR workflow, or test locally with `asyar link --dev` / `asyar dev --dev`.
3. **Documentation & Polish**:
   - Clarify developer guides or tutorials in `docs/`.
   - Improve error messages or help text.
4. **Check Open Issues & Discussions**:
   - Browse [open issues](https://github.com/Xoshbin/asyar/issues) and [discussions](https://github.com/Xoshbin/asyar/discussions).
   - If an issue seems interesting, leave a comment asking for context or confirmation before starting significant work.

---

## Proposing Features & UI Changes

1. **Discuss Before Implementing**:
   - For any new feature, major architectural change, or cross-cutting functionality, open a [GitHub Issue](https://github.com/Xoshbin/asyar/issues) or [Discussion](https://github.com/Xoshbin/asyar/discussions) first to agree on scope and direction.
2. **Prototype-First for UI & View Changes**:
   - If you are proposing a redesign, new layout, or visual change to an existing view, share a mockup, wireframe, or prototype first. Aligning on UX upfront ensures the design fits Asyar's design system before anyone spends time writing code.

---

## Guidelines for Pull Requests

1. **Keep PRs Small & Single-Topic**:
   - Every pull request must address **exactly one feature or bug fix**.
   - Do not bundle unrelated changes together (e.g., pairing a UI redesign with search ranking tweaks and action service modifications). Small, focused PRs are much easier to review, test, and merge quickly. Large, multi-concern PRs will be asked to be split.
2. **Branching**: Create a feature branch off `main` (e.g. `feat/my-feature` or `fix/issue-description`).
3. **Testing & Manual Smoke Test**:
   - Write automated unit tests for new logic or bug fixes and run `pnpm check:ci` (ensures Prettier formatting, design token compliance, frontend tests, i18n enforcement, `cargo fmt`, `clippy`, and Rust tests all pass).
   - **Manual Smoke Test**: Automated tests do not replace running the app. For code changes, manually smoke-test your fix or feature in `pnpm dev`, visually verify it works, and check the smoke-test confirmation in the PR template. Screenshots or screen recordings are optional (encouraged for UI changes, never required). Docs-only and locale-only PRs don't need a smoke test.
4. **Code Style & Formatting**:
   - Run `pnpm format` before opening a pull request.
   - Use Svelte 5 runes (`$state`, `$derived`, `$props`, `$effect`) exclusively. Svelte 4 syntax (`export let`, `$:`) is not accepted.
5. **Pull Request Description**:
   - Fill out [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) so a reviewer can understand the PR quickly without reading every diff:
     - **What changed**: Explain the change from the user's or extension developer's POV using **Before** (steps to reproduce / current behavior) and **After** (new behavior / how to see the fix).
     - **Affected areas**: Check all applicable areas (`Launcher UI / UX`, `SDK / Extensions`, `Rust Backend / Platform`, `Docs / Tooling / Other`).
     - **Manual smoke test & Validation**: Confirm your visual smoke test and list the checks you ran.
   - Link related issue numbers (e.g., `Fixes #123`).
   - The **PR Checks** workflow only fails when `What changed` is left empty or the `AI usage` section is missing or inconsistent. The other sections help the reviewer and are not CI gates: if something doesn't apply or you couldn't verify it, leave the box unchecked and add a short note.
   - You can validate your PR description locally before pushing:
     ```bash
     node scripts/check-pr.mjs --body-file <path-to-pr-body.md>
     ```

---

## AI-Assisted Contributions

You are welcome to use AI coding tools when contributing to Asyar, provided you remain responsible for understanding, validating, and explaining everything you submit:

1. **Use the Contribution Skill**: Any change an AI tool helped produce should follow the [`asyar-contribution` skill](.agents/skills/asyar-contribution/SKILL.md), which walks through scope classification, `pnpm check:ci`, manual smoke-test confirmation, and drafting a clean PR description.
2. **Declare AI Usage**: The PR template includes an `AI usage` section with two checkboxes (`AI tools helped produce this change.` and `I ran the asyar-contribution skill...`). Leave both empty for human-only PRs; if AI tools helped, check **both** boxes after reviewing every generated line. The **PR Checks** workflow fails if the first box is checked without the second.

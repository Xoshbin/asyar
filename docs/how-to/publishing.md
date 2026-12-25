---
order: 2
---

## 13. Publishing — `asyar-extensions` PR, GitHub & the Asyar Store

### Choose your workflow

| Workflow                                                                                                        | Best for                                                                                                                             | Who publishes?                                            |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| **PR to [`asyar-extensions`](https://github.com/Xoshbin/asyar-extensions)** _(recommended for most extensions)_ | Adding a new community extension or modifying an existing first-party, bundled, or theme extension without maintaining your own repo | Maintainers tag `<id>@v<version>` and publish after merge |
| **Standalone GitHub repo (`asyar publish`)**                                                                    | Authors who want full ownership, their own release cadence, and direct CLI publishing                                                | You run `asyar publish`                                   |
| **Local `.asyar` package (`asyar pack`)**                                                                       | Private extensions, beta testing, or themes installed from disk                                                                      | No Store submission                                       |

See [Submitting to the community `asyar-extensions` repository](#submitting-to-the-community-asyar-extensions-repository) below for the PR checklist, or continue to [The full publish pipeline](#the-full-publish-pipeline) if you are publishing from your own repository.

### The full publish pipeline

```bash
asyar publish
```

The publish command is a **resumable multi-step pipeline**. Each step is idempotent — if a step already completed in a previous run, the command detects this and skips forward.

#### Step 1 — Validate

Runs `asyar validate`. Exits immediately on failure before touching GitHub or the Store.

Validation errors identify the field to fix in `manifest.json`. Array indexes start at zero: `commands[0].trigger` refers to the first command's `trigger`.

Common corrections:

- **Text preferences:** use `"type": "textfield"` in `preferences`. Command arguments use `"type": "text"` instead.
- **Command triggers:** use one non-empty keyword such as `"trigger": "search-cep"`. Only ASCII letters, digits, underscores, and hyphens are accepted; a space-separated keyword list such as `"cep endereco"` is invalid.

Run `asyar validate` to check the corrected manifest locally, then retry `asyar publish`.

#### Step 2 — Build

Runs `vite build` automatically. Verifies `dist/index.html` was produced.

#### Step 3 — Authenticate with the Asyar Store

Sign in via **GitHub OAuth device flow**. Your browser opens to `github.com/login/device` with a code shown in the terminal. After authorization, a store token is stored locally and reused in future runs.

#### Step 4 — Resolve the GitHub repository

The command finds your repository in this priority order:

1. `--repo <url>` flag (explicit override).
2. `git remote get-url origin` (if git remote exists in working directory).
3. `~/.asyar/config.json` (stored from a previous publish run).
4. **Auto-creates a new public GitHub repository** named `asyar-<last-segment-of-id>-extension`.

#### Step 5 — Check that GitHub has your files

The release tag must point at the same commit your zip is built from. When your extension folder is in a git repository (either its own standalone repo or an unignored monorepo subdirectory) and `origin` is the repository being published, the command stops if:

- you have changes that are not committed (files ignored by `.gitignore`, like `dist/`, don't count; in a monorepo this check is scoped to the extension's subdirectory), or
- your current commit is not pushed to GitHub yet.

Commit and push, then run `asyar publish` again. When the folder is not in a git repository (for example with `--repo` from a plain folder, or inside a gitignored directory), the command can't check this, so it warns and continues.

#### Step 6 — Check for existing release

Queries GitHub for a release with tag `v<version>` (or `<id>@v<version>` in a monorepo). If the tag already exists, it must point at your current commit; otherwise the command stops and asks you to bump the version. If both the release and its zip asset already exist, the command jumps directly to Step 9.

#### Step 7 — Package

Creates a zip from `dist/` and `manifest.json`. Computes a **SHA-256 checksum** for integrity verification.

Your `README.md` goes into the zip too. Relative links in it are made absolute and pinned to the release tag (including the extension's subdirectory path in a monorepo), the same way `vsce` does for VS Code extensions, so they work in the Store:

- images such as `docs/screenshot.png` become `https://raw.githubusercontent.com/<owner>/<repo>/v<version>/docs/screenshot.png` (or `.../<id>@v<version>/extensions/<name>/docs/screenshot.png` in a monorepo)
- links such as `LICENSE` become `https://github.com/<owner>/<repo>/blob/v<version>/LICENSE`

Code blocks are left alone. If the README shows an image that doesn't exist in your project, the command stops and lists it.

The Store also takes your **icon** out of the zip, like the VS Code Marketplace does. If `icon` in `manifest.json` points to an image file (for example `assets/icon.png`, which Vite copies from `public/assets/` into `dist/`), that file must be in the package or the command stops. Use PNG (or JPEG, WebP, GIF): the Store never shows SVG icons, so an SVG icon still works in the launcher but the Store shows your initials instead. Emoji and `icon:` names are shown as before.

#### Step 8 — Create GitHub Release

Creates a GitHub Release tagged `v<version>` (or `<id>@v<version>` in a monorepo) on your current commit and uploads the zip as a release asset.

#### Step 9 — Submit to the Asyar Store

Sends to the Store API: repo URL, extension ID, version, release tag, download URL, and checksum. The Store downloads the zip, checks the checksum, and reads `manifest.json` and `README.md` from inside it, so the Store page always describes exactly what users install.

#### Step 10 — Review

Your extension enters a review queue. When approved, it appears in the Asyar Store for users to discover and install.

---

### Publishing a new version

1. Bump the version in `manifest.json` (must be a higher semver than the current published version):

```json
{ "version": "1.2.0" }
```

2. Run `asyar publish`. The command creates a new GitHub Release with tag `v1.2.0` and submits a new store entry.

---

### Using a specific GitHub repository

```bash
asyar publish --repo https://github.com/yourusername/your-extension-repo
```

---

### What store reviewers check

- Manifest completeness and valid permissions.
- The extension does what its description says.
- No malicious code, unexpected data collection, or unnecessary permissions.
- Extension builds cleanly from the published source.
- No undeclared or excessive permissions.
- Description and name comply with store guidelines.

---

### Submitting to the community `asyar-extensions` repository

If you prefer not to host and maintain a standalone GitHub repository for your extension, you can submit it via Pull Request to the shared [`asyar-extensions`](https://github.com/Xoshbin/asyar-extensions) repository (similar to `raycast/extensions`):

1. Fork [`Xoshbin/asyar-extensions`](https://github.com/Xoshbin/asyar-extensions) and place your extension under `extensions/<name>/` (with a unique reverse-DNS `id` in `manifest.json`, `package.json`, `README.md`, and tests).
2. Run `pnpm format`, `pnpm --filter <package-name> typecheck`, `pnpm --filter <package-name> test:run`, and `pnpm --filter <package-name> build` from the repo root.
3. Open a Pull Request — see [`asyar-extensions/CONTRIBUTING.md`](https://github.com/Xoshbin/asyar-extensions/blob/main/CONTRIBUTING.md) for the full checklist.

---

### Publishing to GitHub without the Store

You can distribute extensions directly via GitHub without going through the Store. Users can install from a direct URL:

```
https://github.com/<user>/<repo>/releases/download/v1.0.0/<extension-id>.zip
```

### Installing a local `.asyar` file

Users can also install extensions directly from a local file — no internet connection or store submission required. This is the primary distribution method for theme extensions and useful for beta testing any extension type.

**To install:**

1. Package your extension as a `.asyar` file (a renamed ZIP archive — see [Type 3: Theme Extension](#type-3-theme-extension-theme) for the packaging command; view/result extensions use the same format with `index.html` instead of `theme.json`).
2. Open Asyar → Settings → Extensions.
3. Click **Install from File...** and select the `.asyar` file.

**Supported in `.asyar` packages:** all extension types (`view`, `result`, `theme`).

**Version conflict behaviour:** Installing a higher version upgrades the existing installation. Installing the same or lower version is rejected with an error.

---

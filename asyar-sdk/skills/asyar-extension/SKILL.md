---
name: asyar-extension
description: Build, validate, debug, and publish Asyar Tier-2 extensions using the asyar CLI and official authoring spec. Use when creating or modifying an Asyar extension (manifest.json, view/background commands, permissions, preferences, AI tools, or publishing).
---

# Asyar Extension Development

Use this skill when developing or iterating on an Asyar Tier-2 extension in an external editor or coding agent (Claude Code, Codex, Antigravity, Cursor, etc.).

## Workflow & CLI Commands

Run these from the extension root directory:

- `asyar validate` — Check `manifest.json` and project structure (always run after manifest edits).
- `asyar build` — Produce the production build in `dist/`.
- `asyar dev` — Watch mode: rebuilds on changes in `src/` and links to the launcher.
- `asyar dev --dev` — Same watch mode, targeting the dev flavor (`org.asyar.dev`).
- `asyar link` / `asyar unlink` — Link or unlink the extension in Asyar's extensions folder.
- `asyar attach .` / `asyar detach` — Register or unregister a local extension directory for dev loading.
- `asyar doctor` — Diagnose local extension setup and environment issues.
- `asyar pack` — Package the extension into a `.asyar` archive without publishing.
- `asyar publish` — Validate, build, and publish to the Asyar Store.

## Authoring Rules (Read Before Editing)

Read the bundled reference files for the exact, current contract:

- **Complete CLI-accepted permissions list:** [references/valid-permissions.json](references/valid-permissions.json)
- **Manifest & architecture rules:** [references/asyar-authoring.md](references/asyar-authoring.md)
- **AI-builder capability subset & hard limits:** [references/capabilities.json](references/capabilities.json)

Note: `references/capabilities.json` and `references/asyar-authoring.md` are synced from the in-app AI builder, which uses a narrower permission subset. When developing externally, check `references/valid-permissions.json` for every permission the `asyar` CLI validator accepts — do **not** treat a permission as unsupported just because it is omitted from `capabilities.json` (for example `shell:open-path`, `calculator:evaluate`, `network:lan`, `network:loopback`).

Key pitfalls to avoid:

- Text input preferences use `"type": "textfield"`, **not** `"text"`.
- Every `mode: "view"` command MUST set a non-empty `component`.
- Every `mode: "background"` command MUST NOT set `component`, and `manifest.json` MUST set `background.main`.
- Any extension that declares `tools[]` MUST also declare the `tools:register` permission.
- Use `storage:read` / `storage:write` (not legacy `store:read` / `store:write`).
- Never hardcode API keys or secrets. Use a `password` preference or declared `network:secrets` references.
- Only declare permissions listed in `references/valid-permissions.json`.
- Do not modify external CLI configs (`~/.claude.json`, `~/.codex/config.toml`, etc.) or Asyar host internals.

## Verification Loop

1. Make your changes in `src/` and/or `manifest.json`.
2. Run `asyar validate`.
3. Run the extension's build (`pnpm run build` or `asyar build`).
4. Fix any validation or TypeScript/Vite errors before finishing.

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncWriteExt, BufWriter};
use tokio::process::{ChildStdin, Command};
use tokio::sync::Mutex;
use tokio_util::codec::{FramedRead, LinesCodec};

pub const BUILDER_EVENT: &str = "asyar:ext-builder:event";

/// Build the ordered candidate paths for a bundled binary: next-to-exe first,
/// then the resource dir, then the `tauri dev` fallback. Missing dirs are
/// skipped. Pure + injectable so resolution priority is unit-testable.
fn binary_candidates(
    exe_dir: Option<&std::path::Path>,
    resource_dir: Option<&std::path::Path>,
    dev_path: PathBuf,
    name: &str,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(dir) = exe_dir {
        out.push(dir.join(name));
    }
    if let Some(dir) = resource_dir {
        out.push(dir.join(name));
    }
    out.push(dev_path);
    out
}

/// Build the ordered candidate paths for the staged `ext-builder/sidecar.js`:
/// resource dir first, then the `tauri dev` fallback.
fn sidecar_candidates(resource_dir: Option<&std::path::Path>, dev_path: PathBuf) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(dir) = resource_dir {
        out.push(dir.join("ext-builder").join("sidecar.js"));
        out.push(dir.join("resources").join("ext-builder").join("sidecar.js"));
    }
    out.push(dev_path);
    out
}

/// Return the first candidate that passes `accept`. Injectable acceptance test
/// so binaries (exists) and the sidecar (exists && non-empty) share one path.
fn resolve_first<F: Fn(&std::path::Path) -> bool>(
    candidates: &[PathBuf],
    accept: F,
) -> Option<PathBuf> {
    candidates.iter().find(|p| accept(p)).cloned()
}

/// Tries the exe/resource/dev candidates first (via `resolve_first`), and
/// only if none match, falls back to a caller-supplied runtime lookup.
/// Injectable so this priority ordering — bundled tiers before the
/// downloaded-runtime tier — is unit-testable without a real AppHandle.
fn resolve_first_or_runtime<F: Fn(&std::path::Path) -> bool>(
    candidates: &[PathBuf],
    accept: F,
    runtime_fallback: impl Fn() -> Option<PathBuf>,
) -> Option<PathBuf> {
    resolve_first(candidates, accept).or_else(runtime_fallback)
}

/// True when `line` is a terminal builder event (`done`, `fail`, or `verdict` with `possible: false`).
/// Parses the JSON rather than substring-matching so a payload that merely
/// mentions the word in another field can't be mistaken for a terminal event.
fn is_terminal_event(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line)
        .ok()
        .and_then(|v| {
            let kind = v.get("kind").and_then(|k| k.as_str())?;
            if kind == "done" || kind == "fail" {
                Some(true)
            } else if kind == "verdict" {
                Some(v.get("possible").and_then(|p| p.as_bool()) == Some(false))
            } else {
                Some(false)
            }
        })
        .unwrap_or(false)
}

/// Handle to a running build: lets us write answers/cancel to the sidecar stdin.
pub struct BuildHandle {
    stdin: BufWriter<ChildStdin>,
    child: Arc<Mutex<Option<tokio::process::Child>>>,
}

#[derive(Default)]
pub struct ExtBuilderState {
    pub current: Arc<Mutex<Option<BuildHandle>>>,
}

/// Locate the bundled `bun` runtime binary next to the exe, in the resource
/// dir, or (last resort) via the on-demand `RuntimeManager` download tier.
/// The ext-builder sidecar is a plain JS file executed by this `bun` runtime —
/// unlike a `bun --compile` binary, this allows the Agent SDK to spawn subprocess
/// `claude` and host its in-process MCP server.
fn resolve_bun(app: &AppHandle) -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) { "bun.exe" } else { "bun" };
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_path_buf()));
    let resource_dir = app.path().resource_dir().ok();
    // Dev fallback (`tauri dev`): sidecars live at
    // `<manifest>/binaries/bun-<triple>` (with `.exe` on Windows).
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(format!(
            "bun-{}{}",
            env!("TARGET_TRIPLE"),
            if cfg!(windows) { ".exe" } else { "" }
        ));
    let candidates = binary_candidates(exe_dir.as_deref(), resource_dir.as_deref(), dev, name);
    resolve_first_or_runtime(
        &candidates,
        |p| p.exists(),
        || {
            app.try_state::<crate::runtimes::RuntimeManager>()
                .and_then(|rm| rm.resolve(app, "bun"))
        },
    )
}

/// Locate the staged `ext-builder/sidecar.js` in the bundled resource dir.
/// The file is produced by `pnpm build:js` in asyar-ext-builder and staged into
/// `src-tauri/resources/ext-builder/sidecar.js` by build.rs at compile time.
fn resolve_sidecar_js(app: &AppHandle) -> Option<std::path::PathBuf> {
    let resource_dir = app.path().resource_dir().ok();
    // Dev fallback (`tauri dev`): build.rs stages the bundle at
    // `<manifest>/resources/ext-builder/sidecar.js`.
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("ext-builder")
        .join("sidecar.js");
    let candidates = sidecar_candidates(resource_dir.as_deref(), dev);
    resolve_first(&candidates, |p| {
        p.exists() && p.metadata().map(|m| m.len() > 0).unwrap_or(false)
    })
}

/// Locate the bundled `claude` runtime binary next to the exe, in the
/// resource dir, or (last resort) via the on-demand `RuntimeManager`
/// download tier. Mirrors `resolve_bun` — same search order, bare name
/// `claude` (or `claude.exe` on Windows).
fn resolve_claude(app: &AppHandle) -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    };
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_path_buf()));
    let resource_dir = app.path().resource_dir().ok();
    // Dev fallback (`tauri dev`): sidecars live at
    // `<manifest>/binaries/claude-<triple>` (with `.exe` on Windows).
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(format!(
            "claude-{}{}",
            env!("TARGET_TRIPLE"),
            if cfg!(windows) { ".exe" } else { "" }
        ));
    let candidates = binary_candidates(exe_dir.as_deref(), resource_dir.as_deref(), dev, name);
    resolve_first_or_runtime(
        &candidates,
        |p| p.exists(),
        || {
            app.try_state::<crate::runtimes::RuntimeManager>()
                .and_then(|rm| rm.resolve(app, "claude"))
        },
    )
}

// ── Combined pre-flight runtime check ───────────────────────────────────────
//
// Delegates to the shared `runtimes::missing_of_with` core (same "cheap
// local resolve, pay network cost only for what's actually missing"
// pattern used for an extension manifest's arbitrary `runtimes` list) —
// this module only supplies its own bundled-binary-tier resolve closures
// for the fixed `["bun", "claude"]` build-tool pair.

pub(crate) use crate::runtimes::{MissingRuntime, RuntimeSizeLookup};

/// Testable core: given already-resolved lookups for bun/claude and an
/// injected size lookup, returns the list of runtimes that still need
/// downloading. `size_lookup` is only ever consulted for a name whose
/// resolve closure returned `None` — never pay the network cost for a
/// runtime that's already resolvable.
pub(crate) async fn missing_runtimes_with(
    resolve_bun: impl Fn() -> Option<PathBuf>,
    resolve_claude: impl Fn() -> Option<PathBuf>,
    size_lookup: &dyn RuntimeSizeLookup,
) -> Result<Vec<MissingRuntime>, crate::error::AppError> {
    let names = vec!["bun".to_string(), "claude".to_string()];
    crate::runtimes::missing_of_with(
        &names,
        |name| match name {
            "bun" => resolve_bun(),
            "claude" => resolve_claude(),
            _ => None,
        },
        size_lookup,
    )
    .await
}

/// Resolved AI provider settings and credentials passed to the sidecar process.
#[derive(Debug, Clone)]
pub struct ResolvedBuilderProvider {
    pub engine: String,
    pub mode: String, // "api" | "cli"
    pub api_key: Option<zeroize::Zeroizing<String>>,
    pub model: Option<String>,
    pub base_url: Option<String>,
    pub cli_path: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
}

/// Checks `bun` (always required for the sidecar) and optionally `claude`
/// (only required when using Anthropic/Claude without a system CLI binary).
pub(crate) async fn missing_runtimes_for(
    app: &AppHandle,
    manager: &crate::runtimes::RuntimeManager,
    needs_claude: bool,
) -> Result<Vec<MissingRuntime>, crate::error::AppError> {
    let lookup = crate::runtimes::RuntimeManagerSizeLookup { app, manager };
    if needs_claude {
        missing_runtimes_with(|| resolve_bun(app), || resolve_claude(app), &lookup).await
    } else {
        let names = vec!["bun".to_string()];
        crate::runtimes::missing_of_with(&names, |_| resolve_bun(app), &lookup).await
    }
}

/// Joins `extra_dirs` with `current_path` (deduplicated, preserving order) so
/// GUI-launched macOS/Linux apps can locate `node`, `pnpm`, `npm`, and CLI shims.
pub(crate) fn merge_path_entries(
    current_path: Option<&std::ffi::OsStr>,
    extra_dirs: &[PathBuf],
) -> Option<std::ffi::OsString> {
    let mut seen: Vec<PathBuf> = Vec::new();
    for dir in extra_dirs {
        if !dir.as_os_str().is_empty() && !seen.contains(dir) {
            seen.push(dir.clone());
        }
    }
    if let Some(existing) = current_path {
        for dir in std::env::split_paths(existing) {
            if !dir.as_os_str().is_empty() && !seen.contains(&dir) {
                seen.push(dir);
            }
        }
    }
    std::env::join_paths(seen).ok()
}

fn builder_extra_path_dirs(
    bun: &std::path::Path,
    cli_path: Option<&std::path::Path>,
) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(p) = bun.parent() {
        dirs.push(p.to_path_buf());
    }
    if let Some(p) = cli_path.and_then(|c| c.parent()) {
        dirs.push(p.to_path_buf());
    }
    #[cfg(unix)]
    {
        if let Some(home) = crate::ai::cli::resolve_home_dir() {
            for rel in [
                ".local/bin",
                ".bun/bin",
                ".volta/bin",
                "Library/pnpm",
                ".local/share/pnpm",
                ".cargo/bin",
                ".npm-global/bin",
            ] {
                let candidate = home.join(rel);
                if candidate.is_dir() {
                    dirs.push(candidate);
                }
            }
        }
        for sys in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let candidate = PathBuf::from(sys);
            if candidate.is_dir() {
                dirs.push(candidate);
            }
        }
    }
    dirs
}

fn describe_exit_status(status: std::process::ExitStatus) -> String {
    if let Some(code) = status.code() {
        return format!("exit code {code}");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(sig) = status.signal() {
            return format!("killed by signal {sig}");
        }
    }
    status.to_string()
}

/// Formats the synthetic `fail` event emitted when the sidecar closes stdout
/// without sending a terminal event, surfacing captured stderr and exit details.
pub(crate) fn format_unexpected_exit_event(stderr: &str, exit_detail: Option<&str>) -> String {
    let trimmed = stderr.trim();
    let log = match (
        trimmed.is_empty(),
        exit_detail.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (false, Some(detail)) => format!("{trimmed}\n({detail})"),
        (false, None) => trimmed.to_string(),
        (true, Some(detail)) => format!("sidecar stdout closed ({detail})"),
        (true, None) => "sidecar stdout closed".to_string(),
    };
    serde_json::json!({
        "kind": "fail",
        "step": "process",
        "error": "builder exited",
        "log": log,
    })
    .to_string()
}

/// Spawn the sidecar; stream stdout lines as Tauri events; store stdin for answers.
/// Runs as `bun <sidecar.js> --prompt ... --target-dir ... --capability-spec ...`.
pub async fn spawn_build(
    app: AppHandle,
    state: Arc<Mutex<Option<BuildHandle>>>,
    prompt: String,
    target_dir: String,
    capability_spec_dir: String,
    provider: ResolvedBuilderProvider,
) -> Result<(), String> {
    let bun = resolve_bun(&app).ok_or_else(|| "bundled bun runtime not found".to_string())?;
    let sidecar_js = resolve_sidecar_js(&app).ok_or_else(|| {
        "ext-builder sidecar.js not found (run `pnpm build:js` in asyar-ext-builder)".to_string()
    })?;

    let claude_path = if provider.engine == "anthropic" {
        provider.cli_path.clone().or_else(|| resolve_claude(&app))
    } else {
        None
    };
    if provider.engine == "anthropic" && claude_path.is_none() {
        log::warn!("resolve_claude: bundled claude runtime not found; the build will fail at SDK binary resolution");
    }

    let mut cmd = Command::new(&bun);
    crate::ai::cli::hide_console_window(&mut cmd);
    let extra_path_dirs = builder_extra_path_dirs(&bun, provider.cli_path.as_deref());
    if let Some(enriched_path) =
        merge_path_entries(std::env::var_os("PATH").as_deref(), &extra_path_dirs)
    {
        cmd.env("PATH", enriched_path);
    }
    cmd.arg(&sidecar_js)
        .arg("--prompt")
        .arg(&prompt)
        .arg("--target-dir")
        .arg(&target_dir)
        .arg("--capability-spec")
        .arg(&capability_spec_dir)
        .env("ASYAR_BUILDER_ENGINE", &provider.engine)
        .env("ASYAR_BUILDER_MODE", &provider.mode);

    // Clear any inherited builder env vars before applying this build's provider config.
    cmd.env_remove("ASYAR_BUILDER_MODEL")
        .env_remove("ASYAR_BUILDER_BASE_URL")
        .env_remove("ASYAR_BUILDER_CLI_PATH")
        .env_remove("ASYAR_BUILDER_API_KEY")
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("CLAUDE_CODE_EXECUTABLE_PATH");

    if let Some(ref model) = provider.model {
        if !model.trim().is_empty() {
            cmd.env("ASYAR_BUILDER_MODEL", model.trim());
        }
    }
    if let Some(ref base_url) = provider.base_url {
        if !base_url.trim().is_empty() {
            cmd.env("ASYAR_BUILDER_BASE_URL", base_url.trim());
        }
    }
    if let Some(ref cli_path) = provider.cli_path {
        cmd.env("ASYAR_BUILDER_CLI_PATH", cli_path);
    }
    if let Some(ref codex_home) = provider.codex_home {
        cmd.env("CODEX_HOME", codex_home);
    }

    if provider.mode != "cli" {
        if let Some(ref api_key) = provider.api_key {
            cmd.env("ASYAR_BUILDER_API_KEY", api_key.as_str());
            if provider.engine == "anthropic" {
                cmd.env("ANTHROPIC_API_KEY", api_key.as_str());
            }
        }
    }

    if let Some(ref claude) = claude_path {
        cmd.env("CLAUDE_CODE_EXECUTABLE_PATH", claude);
    }

    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd.spawn().map_err(|e| format!("spawn failed: {e}"))?;
    let stdin = child.stdin.take().ok_or("no stdin")?;

    // Drain stderr in its own task so a full pipe buffer can't block the
    // sidecar; capture the tail so an unexpected exit surfaces the real error.
    let stderr_handle = child.stderr.take().map(|stderr| {
        tauri::async_runtime::spawn(async move {
            use futures_util::StreamExt;
            let mut err_lines =
                FramedRead::new(tokio::io::BufReader::new(stderr), LinesCodec::new());
            let mut captured = String::new();
            while let Some(Ok(line)) = err_lines.next().await {
                log::debug!("[ext-builder stderr] {line}");
                if !captured.is_empty() {
                    captured.push('\n');
                }
                captured.push_str(&line);
                if captured.len() > 4096 {
                    let excess = captured.len() - 4096;
                    let drain_to = captured
                        .char_indices()
                        .map(|(idx, _)| idx)
                        .find(|&idx| idx >= excess)
                        .unwrap_or(captured.len());
                    captured.drain(..drain_to);
                }
            }
            captured
        })
    });

    let stdout = child.stdout.take().ok_or("no stdout")?;
    let shared_child = Arc::new(Mutex::new(Some(child)));
    let child_for_stream = shared_child.clone();
    let engine_label = provider.engine.clone();
    let mode_label = provider.mode.clone();

    // Stream stdout lines -> frontend events.
    let app_for_stream = app.clone();
    tauri::async_runtime::spawn(async move {
        use futures_util::StreamExt;
        let mut lines = FramedRead::new(tokio::io::BufReader::new(stdout), LinesCodec::new());
        let mut terminal_seen = false;
        while let Some(next) = lines.next().await {
            match next {
                Ok(line) => {
                    if is_terminal_event(&line) {
                        terminal_seen = true;
                    }
                    // Forward the raw JSON line; the frontend parses it with parseSidecarEvent.
                    let _ = app_for_stream.emit(BUILDER_EVENT, line);
                }
                Err(_) => break,
            }
        }
        // Stdout closed: emit a terminal fail only if the job never reported a
        // terminal event, so a successful build doesn't fire a spurious failure.
        if !terminal_seen {
            let captured_stderr = match stderr_handle {
                Some(h) => h.await.unwrap_or_default(),
                None => String::new(),
            };
            let exit_status = {
                let mut guard = child_for_stream.lock().await;
                if let Some(ref mut proc) = *guard {
                    match tokio::time::timeout(std::time::Duration::from_secs(2), proc.wait()).await
                    {
                        Ok(Ok(status)) => Some(describe_exit_status(status)),
                        _ => None,
                    }
                } else {
                    None
                }
            };
            let detail = match exit_status {
                Some(st) => format!("{st}; engine={engine_label}, mode={mode_label}"),
                None => format!("engine={engine_label}, mode={mode_label}"),
            };
            let _ = app_for_stream.emit(
                BUILDER_EVENT,
                format_unexpected_exit_event(&captured_stderr, Some(&detail)),
            );
        }
    });

    let mut guard = state.lock().await;
    if let Some(previous) = guard.as_mut() {
        previous.kill().await;
    }
    *guard = Some(BuildHandle {
        stdin: BufWriter::new(stdin),
        child: shared_child,
    });
    Ok(())
}

// ── Command-layer decision logic (kept out of the #[tauri::command] body) ──

/// Outcome of the `ext_builder_start` command's core decision.
#[derive(Debug)]
pub(crate) enum StartOutcome {
    NeedsRuntimes(Vec<MissingRuntime>),
    Started,
}

/// Testable core of `ext_builder_start`: given an already-computed missing-
/// runtime list, either short-circuits with `NeedsRuntimes` (build state
/// untouched, nothing spawned) or kills any in-flight build and delegates to
/// `spawn`. `spawn` is injectable so tests never launch a real `bun`
/// subprocess — production passes a closure wrapping `spawn_build`.
///
/// Once both runtimes are confirmed resolvable (`missing` is empty),
/// registers `"builtin:ext-builder"` as a permanent consumer of both `bun`
/// and `claude` — there's no "uninstall the builder" event to release it
/// later, so once used, Settings should always warn before removing either
/// runtime. Registered here (decoupled from whether `spawn` itself
/// succeeds) rather than in `start_checking_runtimes_ensuring`, since
/// `RuntimeManager` needs no `AppHandle` and this keeps the registration
/// unit-testable without spawning a real subprocess.
#[cfg(test)]
pub(crate) async fn start_checking_runtimes<F, Fut>(
    state: Arc<Mutex<Option<BuildHandle>>>,
    missing: Vec<MissingRuntime>,
    runtime_manager: &crate::runtimes::RuntimeManager,
    spawn: F,
) -> Result<StartOutcome, String>
where
    F: FnOnce(Arc<Mutex<Option<BuildHandle>>>) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    start_checking_runtimes_for(state, missing, true, runtime_manager, spawn).await
}

pub(crate) async fn start_checking_runtimes_for<F, Fut>(
    state: Arc<Mutex<Option<BuildHandle>>>,
    missing: Vec<MissingRuntime>,
    needs_claude: bool,
    runtime_manager: &crate::runtimes::RuntimeManager,
    spawn: F,
) -> Result<StartOutcome, String>
where
    F: FnOnce(Arc<Mutex<Option<BuildHandle>>>) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    if !missing.is_empty() {
        return Ok(StartOutcome::NeedsRuntimes(missing));
    }

    runtime_manager.add_consumer("bun", "builtin:ext-builder");
    if needs_claude {
        runtime_manager.add_consumer("claude", "builtin:ext-builder");
    }

    {
        let mut guard = state.lock().await;
        if let Some(h) = guard.as_mut() {
            h.kill().await;
        }
        *guard = None;
    }

    spawn(state).await?;
    Ok(StartOutcome::Started)
}

/// Production entry point for the `ext_builder_start` command: computes the
/// missing-runtime list (the one network-backed call) then delegates to
/// `start_checking_runtimes` with the real `spawn_build`. Business logic
/// lives here so the Tauri command body stays a thin wrapper.
pub(crate) async fn start_checking_runtimes_ensuring(
    app: AppHandle,
    runtime_manager: &crate::runtimes::RuntimeManager,
    state: Arc<Mutex<Option<BuildHandle>>>,
    prompt: String,
    target_dir: String,
    capability_spec_dir: String,
    provider: ResolvedBuilderProvider,
) -> Result<StartOutcome, String> {
    let needs_claude = provider.engine == "anthropic" && provider.cli_path.is_none();
    let missing = missing_runtimes_for(&app, runtime_manager, needs_claude)
        .await
        .map_err(|e| e.to_string())?;
    start_checking_runtimes_for(
        state,
        missing,
        needs_claude,
        runtime_manager,
        move |state| {
            spawn_build(
                app,
                state,
                prompt,
                target_dir,
                capability_spec_dir,
                provider,
            )
        },
    )
    .await
}

impl BuildHandle {
    pub async fn write_line(&mut self, line: &str) -> Result<(), String> {
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        self.stdin
            .write_all(b"\n")
            .await
            .map_err(|e| e.to_string())?;
        self.stdin.flush().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn kill(&mut self) {
        let mut guard = self.child.lock().await;
        if let Some(ref mut proc) = *guard {
            let _ = proc.start_kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_first_returns_first_accepted_candidate() {
        let a = PathBuf::from("/exe/bun");
        let b = PathBuf::from("/resource/bun");
        let c = PathBuf::from("/dev/bun");
        let candidates = vec![a.clone(), b.clone(), c.clone()];
        // Only the resource + dev candidates "exist"; first existing wins.
        let got = resolve_first(&candidates, |p| p == b || p == c);
        assert_eq!(got, Some(b));
    }

    #[test]
    fn resolve_first_returns_none_when_nothing_accepted() {
        let candidates = vec![PathBuf::from("/x/bun"), PathBuf::from("/y/bun")];
        assert_eq!(resolve_first(&candidates, |_| false), None);
    }

    #[test]
    fn binary_candidates_are_ordered_exe_then_resource_then_dev() {
        let exe = PathBuf::from("/exe");
        let res = PathBuf::from("/res");
        let dev = PathBuf::from("/dev/bun-triple");
        let got = binary_candidates(Some(&exe), Some(&res), dev.clone(), "bun");
        assert_eq!(
            got,
            vec![PathBuf::from("/exe/bun"), PathBuf::from("/res/bun"), dev]
        );
    }

    #[test]
    fn binary_candidates_skip_missing_dirs() {
        let dev = PathBuf::from("/dev/bun-triple");
        // No exe dir, no resource dir: only the dev fallback remains.
        let got = binary_candidates(None, None, dev.clone(), "bun");
        assert_eq!(got, vec![dev]);
    }

    #[test]
    fn sidecar_candidates_are_ordered_resource_then_dev() {
        let res = PathBuf::from("/res");
        let dev = PathBuf::from("/dev/resources/ext-builder/sidecar.js");
        let got = sidecar_candidates(Some(&res), dev.clone());
        assert_eq!(
            got,
            vec![
                PathBuf::from("/res").join("ext-builder").join("sidecar.js"),
                PathBuf::from("/res")
                    .join("resources")
                    .join("ext-builder")
                    .join("sidecar.js"),
                dev
            ]
        );
    }

    #[test]
    fn is_terminal_event_true_for_done_and_fail() {
        assert!(is_terminal_event(r#"{"kind":"done","extensionId":"x"}"#));
        assert!(is_terminal_event(
            r#"{"kind":"fail","step":"build","error":"boom"}"#
        ));
        assert!(is_terminal_event(
            r#"{"kind":"verdict","possible":false,"reason":"not possible"}"#
        ));
        assert!(!is_terminal_event(
            r#"{"kind":"verdict","possible":true,"reason":"ok"}"#
        ));
    }

    #[test]
    fn is_terminal_event_false_for_progress_and_non_json() {
        assert!(!is_terminal_event(
            r#"{"kind":"step","label":"Scaffolding"}"#
        ));
        assert!(!is_terminal_event("not json at all"));
        assert!(!is_terminal_event(""));
    }

    #[test]
    fn is_terminal_event_ignores_done_mentioned_in_a_string_field() {
        // Substring matching on `"kind":"done"` would mis-fire here; JSON parsing
        // correctly reads kind = "log" and returns false.
        let line = r#"{"kind":"log","message":"emitted \"kind\":\"done\" earlier"}"#;
        assert!(!is_terminal_event(line));
    }

    #[test]
    fn clean_close_after_done_suppresses_synthetic_failure() {
        // The stdout loop sets terminal_seen via is_terminal_event; a clean close
        // then emits a synthetic failure only when no terminal event was seen.
        let lines = [
            r#"{"kind":"step","label":"Scaffolding"}"#,
            r#"{"kind":"done","extensionId":"x"}"#,
        ];
        let terminal_seen = lines.iter().any(|l| is_terminal_event(l));
        assert!(terminal_seen, "done event must mark the stream terminal");
        // The synthetic "builder exited" failure fires only when !terminal_seen.
        let emits_synthetic_failure = !terminal_seen;
        assert!(!emits_synthetic_failure);
    }

    #[test]
    fn clean_close_without_terminal_event_requires_synthetic_failure() {
        let lines = [r#"{"kind":"step","label":"Scaffolding"}"#];
        let terminal_seen = lines.iter().any(|l| is_terminal_event(l));
        assert!(!terminal_seen);
    }

    // ── RED: resolve_first_or_runtime doesn't exist yet — production
    // code must add it. The crate fails to compile until then; that is the
    // expected RED state for these three tests.

    #[test]
    fn resolve_first_or_runtime_falls_back_when_no_candidate_accepted() {
        let candidates = vec![PathBuf::from("/a/bun"), PathBuf::from("/b/bun")];
        let got = resolve_first_or_runtime(
            &candidates,
            |_| false,
            || Some(PathBuf::from("/runtimes/bun/1.2.0/bun")),
        );
        assert_eq!(got, Some(PathBuf::from("/runtimes/bun/1.2.0/bun")));
    }

    #[test]
    fn resolve_first_or_runtime_returns_none_when_fallback_also_none() {
        let candidates = vec![PathBuf::from("/a/bun")];
        let got = resolve_first_or_runtime(&candidates, |_| false, || None);
        assert_eq!(got, None);
    }

    #[test]
    fn resolve_first_or_runtime_never_calls_fallback_when_a_candidate_is_accepted() {
        let a = PathBuf::from("/a/bun");
        let b = PathBuf::from("/b/bun");
        let candidates = vec![a.clone(), b.clone()];
        let fallback_called = std::cell::Cell::new(false);
        let got = resolve_first_or_runtime(
            &candidates,
            |p| p == a,
            || {
                fallback_called.set(true);
                Some(PathBuf::from("/should/not/be/used"))
            },
        );
        assert_eq!(got, Some(a));
        assert!(
            !fallback_called.get(),
            "runtime_fallback must not be invoked when a bundled candidate resolves"
        );
    }

    // ── RED: MissingRuntime / RuntimeSizeLookup / missing_runtimes_with
    // don't exist yet — production code must add them. The crate fails to
    // compile until then; that is the expected RED state for these tests.

    struct RecordingSizeLookup {
        calls: std::sync::Mutex<Vec<String>>,
        sizes: std::collections::HashMap<&'static str, Option<u64>>,
    }

    impl RecordingSizeLookup {
        fn new(sizes: &[(&'static str, Option<u64>)]) -> Self {
            Self {
                calls: std::sync::Mutex::new(Vec::new()),
                sizes: sizes.iter().cloned().collect(),
            }
        }
    }

    #[async_trait::async_trait]
    impl super::RuntimeSizeLookup for RecordingSizeLookup {
        async fn needs_download(&self, name: &str) -> Result<Option<u64>, crate::error::AppError> {
            self.calls.lock().unwrap().push(name.to_string());
            Ok(self.sizes.get(name).copied().flatten())
        }
    }

    #[tokio::test]
    async fn missing_runtimes_with_reports_both_when_both_unresolved() {
        let lookup = RecordingSizeLookup::new(&[("bun", Some(10)), ("claude", Some(20))]);
        let result = missing_runtimes_with(|| None, || None, &lookup)
            .await
            .unwrap();
        assert_eq!(
            result,
            vec![
                MissingRuntime {
                    name: "bun".to_string(),
                    size_bytes: 10
                },
                MissingRuntime {
                    name: "claude".to_string(),
                    size_bytes: 20
                },
            ]
        );
    }

    #[tokio::test]
    async fn missing_runtimes_with_reports_only_the_unresolved_one() {
        let lookup = RecordingSizeLookup::new(&[("claude", Some(20))]);
        let result = missing_runtimes_with(|| Some(PathBuf::from("/bin/bun")), || None, &lookup)
            .await
            .unwrap();
        assert_eq!(
            result,
            vec![MissingRuntime {
                name: "claude".to_string(),
                size_bytes: 20
            }]
        );
    }

    #[tokio::test]
    async fn missing_runtimes_with_never_queries_size_lookup_when_both_resolved() {
        let lookup = RecordingSizeLookup::new(&[]);
        let result = missing_runtimes_with(
            || Some(PathBuf::from("/bin/bun")),
            || Some(PathBuf::from("/bin/claude")),
            &lookup,
        )
        .await
        .unwrap();
        assert_eq!(result, Vec::new());
        assert_eq!(
            lookup.calls.lock().unwrap().len(),
            0,
            "size lookup must never be consulted when nothing is missing"
        );
    }

    #[tokio::test]
    async fn missing_runtimes_with_excludes_a_name_the_size_lookup_reports_as_already_installed() {
        // resolve closure says missing, but the network-backed size lookup
        // finds it's actually already installed (Ok(None)) — must be excluded.
        let lookup = RecordingSizeLookup::new(&[("bun", None), ("claude", Some(5))]);
        let result = missing_runtimes_with(|| None, || None, &lookup)
            .await
            .unwrap();
        assert_eq!(
            result,
            vec![MissingRuntime {
                name: "claude".to_string(),
                size_bytes: 5
            }]
        );
    }

    // ── RED: StartOutcome / start_checking_runtimes don't exist yet —
    // production code must add them. The crate fails to compile until then;
    // that is the expected RED state for these two tests. `spawn` is
    // injected so neither test launches a real `bun` subprocess even though
    // this dev machine has real bundled binaries on disk.

    #[tokio::test]
    async fn start_checking_runtimes_short_circuits_when_missing_is_non_empty() {
        let state: Arc<Mutex<Option<BuildHandle>>> = Arc::new(Mutex::new(None));
        let runtime_manager = crate::runtimes::RuntimeManager::new();
        let missing = vec![MissingRuntime {
            name: "bun".to_string(),
            size_bytes: 10,
        }];
        let spawn_called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let spawn_called_inner = spawn_called.clone();

        let outcome = start_checking_runtimes(
            state.clone(),
            missing.clone(),
            &runtime_manager,
            move |_state| {
                spawn_called_inner.store(true, std::sync::atomic::Ordering::SeqCst);
                async { Ok(()) }
            },
        )
        .await
        .expect("must produce a success-shaped outcome, not a hard error");

        match outcome {
            StartOutcome::NeedsRuntimes(got) => assert_eq!(got, missing),
            StartOutcome::Started => panic!("must not spawn when runtimes are missing"),
        }
        assert!(
            !spawn_called.load(std::sync::atomic::Ordering::SeqCst),
            "spawn must never be invoked when runtimes are missing"
        );
        assert!(
            state.lock().await.is_none(),
            "build state must be untouched when short-circuiting"
        );
    }

    #[tokio::test]
    async fn start_checking_runtimes_kills_old_handle_and_spawns_when_nothing_is_missing() {
        let state: Arc<Mutex<Option<BuildHandle>>> = Arc::new(Mutex::new(None));
        let runtime_manager = crate::runtimes::RuntimeManager::new();
        let spawn_called = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let spawn_called_inner = spawn_called.clone();

        let outcome = start_checking_runtimes(state, Vec::new(), &runtime_manager, move |_state| {
            spawn_called_inner.store(true, std::sync::atomic::Ordering::SeqCst);
            async { Ok(()) }
        })
        .await
        .expect("must succeed when nothing is missing");

        assert!(matches!(outcome, StartOutcome::Started));
        assert!(
            spawn_called.load(std::sync::atomic::Ordering::SeqCst),
            "spawn must be attempted when nothing is missing"
        );
    }

    // ── RED: once both runtimes resolve (missing is empty), the AI Extension
    // Builder must register "builtin:ext-builder" as a permanent consumer of
    // both bun and claude — there's no "uninstall the builder" lifecycle
    // event to release it later (by design: the builder can be reused, so
    // Settings should always warn before removing either runtime once it's
    // been used).

    #[tokio::test]
    async fn start_checking_runtimes_registers_builtin_ext_builder_consumer_for_bun_and_claude_when_nothing_missing(
    ) {
        let state: Arc<Mutex<Option<BuildHandle>>> = Arc::new(Mutex::new(None));
        let runtime_manager = crate::runtimes::RuntimeManager::new();

        let outcome =
            start_checking_runtimes(state, Vec::new(), &runtime_manager, |_state| async {
                Ok(())
            })
            .await
            .expect("must succeed when nothing is missing");

        assert!(matches!(outcome, StartOutcome::Started));
        assert_eq!(
            runtime_manager.consumers_of("bun"),
            vec!["builtin:ext-builder".to_string()]
        );
        assert_eq!(
            runtime_manager.consumers_of("claude"),
            vec!["builtin:ext-builder".to_string()]
        );
    }

    #[tokio::test]
    async fn start_checking_runtimes_for_non_claude_does_not_register_claude_consumer() {
        let state: Arc<Mutex<Option<BuildHandle>>> = Arc::new(Mutex::new(None));
        let runtime_manager = crate::runtimes::RuntimeManager::new();

        let outcome = start_checking_runtimes_for(
            state,
            Vec::new(),
            false,
            &runtime_manager,
            |_state| async { Ok(()) },
        )
        .await
        .expect("must succeed when nothing is missing");

        assert!(matches!(outcome, StartOutcome::Started));
        assert_eq!(
            runtime_manager.consumers_of("bun"),
            vec!["builtin:ext-builder".to_string()]
        );
        assert!(runtime_manager.consumers_of("claude").is_empty());
    }

    #[tokio::test]
    async fn start_checking_runtimes_does_not_register_consumer_when_runtimes_are_missing() {
        let state: Arc<Mutex<Option<BuildHandle>>> = Arc::new(Mutex::new(None));
        let runtime_manager = crate::runtimes::RuntimeManager::new();
        let missing = vec![MissingRuntime {
            name: "bun".to_string(),
            size_bytes: 10,
        }];

        let _ =
            start_checking_runtimes(state, missing, &runtime_manager, |_state| async { Ok(()) })
                .await;

        assert!(
            runtime_manager.consumers_of("bun").is_empty(),
            "must not register a consumer while short-circuiting on missing runtimes"
        );
        assert!(runtime_manager.consumers_of("claude").is_empty());
    }

    #[test]
    fn format_unexpected_exit_event_surfaces_stderr_and_exit_detail() {
        let with_err = format_unexpected_exit_event(
            "  bun: command crashed\nline 2  ",
            Some("exit code 1; engine=google, mode=cli"),
        );
        let parsed: serde_json::Value = serde_json::from_str(&with_err).unwrap();
        assert_eq!(parsed["kind"], "fail");
        assert_eq!(parsed["step"], "process");
        assert_eq!(parsed["error"], "builder exited");
        assert_eq!(
            parsed["log"],
            "bun: command crashed\nline 2\n(exit code 1; engine=google, mode=cli)"
        );

        let empty_with_detail = format_unexpected_exit_event("   \n", Some("killed by signal 9"));
        let parsed_detail: serde_json::Value = serde_json::from_str(&empty_with_detail).unwrap();
        assert_eq!(
            parsed_detail["log"],
            "sidecar stdout closed (killed by signal 9)"
        );

        let empty = format_unexpected_exit_event("   \n", None);
        let parsed_empty: serde_json::Value = serde_json::from_str(&empty).unwrap();
        assert_eq!(parsed_empty["log"], "sidecar stdout closed");
    }

    #[test]
    fn merge_path_entries_prepends_extra_dirs_and_deduplicates() {
        let existing =
            std::env::join_paths([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]).unwrap();
        let merged = merge_path_entries(
            Some(existing.as_os_str()),
            &[
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/bin"),
            ],
        )
        .unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&merged).collect();
        assert_eq!(
            parts,
            vec![
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
            ]
        );
    }
}

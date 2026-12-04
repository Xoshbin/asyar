use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

use crate::ai::types::ProviderConfig;
use crate::runtimes::RuntimeManager;
use serde::Serialize;

use super::process::{ResolvedBuilderProvider, StartOutcome};
use super::ExtBuilderState;

/// Same `{name, sizeBytes}` IPC shape as `commands::runtimes::RuntimeDownloadWire`
/// (also `From<runtimes::MissingRuntime>`, which `super::process::MissingRuntime`
/// is a re-export of) — reused rather than redefined so there's one wire type
/// for "a runtime that still needs downloading", not two identical twins.
pub type MissingRuntimeWire = crate::commands::runtimes::RuntimeDownloadWire;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ExtBuilderStartResponse {
    Started,
    NeedsRuntimes { runtimes: Vec<MissingRuntimeWire> },
}

#[tauri::command]
pub async fn ext_builder_check_runtimes(
    app: AppHandle,
    runtime_manager: State<'_, RuntimeManager>,
    needs_claude: Option<bool>,
) -> Result<Vec<MissingRuntimeWire>, String> {
    super::process::missing_runtimes_for(&app, &runtime_manager, needs_claude.unwrap_or(true))
        .await
        .map(|v| v.into_iter().map(Into::into).collect())
        .map_err(|e| e.to_string())
}

pub(crate) fn normalize_builder_engine(provider_id: &str, config: &ProviderConfig) -> String {
    let raw = config
        .provider_type
        .as_deref()
        .unwrap_or(provider_id)
        .trim()
        .to_lowercase();
    if raw.starts_with("anthropic") || raw.starts_with("claude") {
        "anthropic".to_string()
    } else if raw.starts_with("openai") || raw.starts_with("codex") {
        "openai".to_string()
    } else if raw.starts_with("google") || raw.starts_with("agy") || raw.starts_with("gemini") {
        "google".to_string()
    } else if raw.starts_with("openrouter") {
        "openrouter".to_string()
    } else if raw.starts_with("ollama") {
        "ollama".to_string()
    } else {
        "custom".to_string()
    }
}

pub(crate) fn engine_requires_api_key(engine: &str) -> bool {
    matches!(engine, "anthropic" | "openai" | "google" | "openrouter")
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ext_builder_start(
    app: AppHandle,
    state: State<'_, ExtBuilderState>,
    runtime_manager: State<'_, RuntimeManager>,
    prompt: String,
    target_dir: String,
    capability_spec_dir: String,
    provider_id: Option<String>,
    provider_config: Option<ProviderConfig>,
) -> Result<ExtBuilderStartResponse, String> {
    let pid = provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("anthropic")
        .to_string();
    let config = provider_config.unwrap_or_default();
    let engine = normalize_builder_engine(&pid, &config);
    let mode = if config.connection_mode.as_deref() == Some("cli") {
        "cli".to_string()
    } else {
        "api".to_string()
    };

    let mut api_key: Option<zeroize::Zeroizing<String>> = None;
    let mut cli_path: Option<PathBuf> = None;
    let mut codex_home: Option<PathBuf> = None;

    if mode == "cli" {
        let cli_engine = if engine == "anthropic" {
            "claude"
        } else {
            engine.as_str()
        };
        cli_path =
            crate::ai::cli::resolve_cli_binary(cli_engine, config.cli_binary_path.as_deref());
        if engine != "anthropic" && cli_path.is_none() {
            return Err(format!(
                "CLI binary for '{cli_engine}' could not be found. Check Settings → AI."
            ));
        }
        if engine == "openai" {
            let app_data = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let codex_dir = app_data.join("codex-home");
            codex_home = Some(
                crate::ai::codex_client::prepare_codex_home_in(&codex_dir, None)
                    .map_err(|e| e.to_string())?,
            );
        }
    } else {
        let db = app.state::<crate::storage::DataStore>();
        let ks = app.state::<crate::crypto::keystore::KeystoreState>();
        let conn = db.conn().map_err(|e| e.to_string())?;
        let master_key = ks.master_key().map_err(|e| e.to_string())?;
        let cred_id = format!("provider:{pid}");
        match crate::storage::ai_credentials::get(&conn, &cred_id, &master_key) {
            Ok(Some(k)) => api_key = Some(k),
            Ok(None) => {
                if engine_requires_api_key(&engine) {
                    return Err(format!(
                        "API key for '{pid}' is not configured. Please set your API key in Settings → AI."
                    ));
                }
            }
            Err(_) => {
                return Err(format!(
                    "API key for '{pid}' cannot be decrypted (keychain master key changed). Please re-enter your key in Settings → AI."
                ));
            }
        }
    }

    let resolved = ResolvedBuilderProvider {
        engine,
        mode,
        api_key,
        model: config.last_model_id,
        base_url: config.base_url,
        open_ai_api_mode: config.open_ai_api_mode,
        cli_path,
        codex_home,
    };

    let current = state.current.clone();
    let outcome = super::process::start_checking_runtimes_ensuring(
        app,
        &runtime_manager,
        current,
        prompt,
        target_dir,
        capability_spec_dir,
        resolved,
    )
    .await?;
    Ok(match outcome {
        StartOutcome::NeedsRuntimes(missing) => ExtBuilderStartResponse::NeedsRuntimes {
            runtimes: missing.into_iter().map(Into::into).collect(),
        },
        StartOutcome::Started => ExtBuilderStartResponse::Started,
    })
}

#[tauri::command]
pub async fn ext_builder_answer(
    state: State<'_, ExtBuilderState>,
    line: String, // pre-serialized BuilderCommand JSON
) -> Result<(), String> {
    let mut guard = state.current.lock().await;
    match guard.as_mut() {
        Some(h) => h.write_line(&line).await,
        None => Err("no active build".into()),
    }
}

#[tauri::command]
pub async fn ext_builder_cancel(state: State<'_, ExtBuilderState>) -> Result<(), String> {
    let mut guard = state.current.lock().await;
    if let Some(h) = guard.as_mut() {
        h.kill().await;
    }
    *guard = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_builder_engine_maps_provider_ids_and_types() {
        let default_cfg = ProviderConfig::default();
        assert_eq!(
            normalize_builder_engine("anthropic", &default_cfg),
            "anthropic"
        );
        assert_eq!(
            normalize_builder_engine("openai_8f12b", &default_cfg),
            "openai"
        );
        assert_eq!(
            normalize_builder_engine("google_d50", &default_cfg),
            "google"
        );
        assert_eq!(
            normalize_builder_engine("openrouter", &default_cfg),
            "openrouter"
        );
        assert_eq!(normalize_builder_engine("ollama", &default_cfg), "ollama");

        let custom_cfg = ProviderConfig {
            provider_type: Some("custom".to_string()),
            ..Default::default()
        };
        assert_eq!(
            normalize_builder_engine("my_deepseek", &custom_cfg),
            "custom"
        );
    }

    #[test]
    fn engine_requires_api_key_allows_ollama_and_custom_without_key() {
        assert!(engine_requires_api_key("anthropic"));
        assert!(engine_requires_api_key("openai"));
        assert!(engine_requires_api_key("google"));
        assert!(engine_requires_api_key("openrouter"));
        assert!(!engine_requires_api_key("ollama"));
        assert!(!engine_requires_api_key("custom"));
    }
}

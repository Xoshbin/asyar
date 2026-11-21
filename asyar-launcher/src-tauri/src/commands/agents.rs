use crate::agents::runner::{
    AgentRunConfig, AgentRunnerState, AgentStreamEvent, ExternalToolRequest, McpPermissionChoice,
};
use crate::agents::tool_executor::{execute_agent_tool, TauriAgentToolRuntime};
use crate::agents::tools::ToolRegistryState;
use crate::error::AppError;
use crate::mcp::McpSupervisor;
use crate::storage::agents::{
    backfill_thread_titles, delete_agent, delete_thread, find_run_origin, get_agent, get_thread,
    insert_agent, insert_message, insert_thread, list_agents, list_messages_for_thread,
    list_threads_for_agent, update_agent, update_thread_title, AgentRow, MessageRole, MessageRow,
    RunOrigin, SilentInputSource, SilentOutputAction, ThreadRow,
};
use crate::storage::DataStore;
use rusqlite::Connection;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn require_non_empty(value: &str, field: &str) -> Result<String, AppError> {
    let trimmed = value.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::Validation(format!("{field} must not be empty")));
    }
    Ok(trimmed)
}

// ── Input structs ─────────────────────────────────────────────────────────────

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentCreateInput {
    pub name: String,
    pub description: Option<String>,
    pub system_prompt: String,
    pub provider_id: String,
    pub model_id: String,
    pub tool_selection: Vec<String>,
    /// Optional silent-AI command settings. Defaults: `silent=false`,
    /// `input_source=argument`, `output_action=replaceSelection`. The three
    /// fields are stored regardless of `silent` — the agent editor flips
    /// the toggle without re-validating the other two.
    #[serde(default)]
    pub silent: Option<bool>,
    #[serde(default)]
    pub input_source: Option<SilentInputSource>,
    #[serde(default)]
    pub output_action: Option<SilentOutputAction>,
    #[serde(default)]
    pub cache_responses: Option<bool>,
    #[serde(default)]
    pub shortcode_trigger: Option<String>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentUpdateInput {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub system_prompt: String,
    pub provider_id: String,
    pub model_id: String,
    pub tool_selection: Vec<String>,
    #[serde(default)]
    pub silent: Option<bool>,
    #[serde(default)]
    pub input_source: Option<SilentInputSource>,
    #[serde(default)]
    pub output_action: Option<SilentOutputAction>,
    #[serde(default)]
    pub cache_responses: Option<bool>,
    #[serde(default)]
    pub shortcode_trigger: Option<String>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadCreateInput {
    pub agent_id: String,
    pub title: Option<String>,
    #[serde(default)]
    pub is_pinned: Option<bool>,
    #[serde(default)]
    pub retention_cap: Option<usize>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageInsertInput {
    pub thread_id: String,
    pub role: MessageRole,
    pub content: serde_json::Value,
    pub run_id: Option<String>,
}

// ── Inner functions (testable without Tauri runtime) ─────────────────────────

pub fn agents_create_impl(
    conn: &Connection,
    input: AgentCreateInput,
) -> Result<AgentRow, AppError> {
    let name = require_non_empty(&input.name, "name")?;
    let system_prompt = require_non_empty(&input.system_prompt, "system_prompt")?;
    let provider_id = require_non_empty(&input.provider_id, "provider_id")?;
    let model_id = require_non_empty(&input.model_id, "model_id")?;
    let now = now_ms();
    let row = AgentRow {
        id: new_id(),
        name,
        description: input.description,
        system_prompt,
        provider_id,
        model_id,
        tool_selection: input.tool_selection,
        silent: input.silent.unwrap_or(false),
        input_source: input.input_source.unwrap_or(SilentInputSource::Argument),
        output_action: input
            .output_action
            .unwrap_or(SilentOutputAction::ReplaceSelection),
        cache_responses: input.cache_responses.unwrap_or(false),
        shortcode_trigger: input.shortcode_trigger.unwrap_or_else(|| ":".to_string()),
        created_at: Some(now),
        updated_at: Some(now),
    };
    insert_agent(conn, &row)?;
    Ok(row)
}

pub fn agents_update_impl(
    conn: &Connection,
    input: AgentUpdateInput,
) -> Result<AgentRow, AppError> {
    let name = require_non_empty(&input.name, "name")?;
    let system_prompt = require_non_empty(&input.system_prompt, "system_prompt")?;
    let provider_id = require_non_empty(&input.provider_id, "provider_id")?;
    let model_id = require_non_empty(&input.model_id, "model_id")?;

    let existing = get_agent(conn, &input.id)?
        .ok_or_else(|| AppError::NotFound(format!("agent {}", input.id)))?;

    let row = AgentRow {
        id: input.id,
        name,
        description: input.description,
        system_prompt,
        provider_id,
        model_id,
        tool_selection: input.tool_selection,
        // For silent fields, fall back to the existing row's values when the
        // input omits them — lets clients PATCH-style update without sending
        // every field every time, while still allowing explicit overrides.
        silent: input.silent.unwrap_or(existing.silent),
        input_source: input.input_source.unwrap_or(existing.input_source),
        output_action: input.output_action.unwrap_or(existing.output_action),
        cache_responses: input.cache_responses.unwrap_or(existing.cache_responses),
        shortcode_trigger: input
            .shortcode_trigger
            .unwrap_or(existing.shortcode_trigger),
        created_at: existing.created_at,
        updated_at: Some(now_ms()),
    };
    update_agent(conn, &row)?;
    Ok(row)
}

pub fn agents_delete_impl(conn: &Connection, id: String) -> Result<(), AppError> {
    Ok(delete_agent(conn, &id)?)
}

pub fn agents_list_impl(conn: &Connection) -> Result<Vec<AgentRow>, AppError> {
    Ok(list_agents(conn)?)
}

pub fn agents_get_impl(conn: &Connection, id: String) -> Result<Option<AgentRow>, AppError> {
    Ok(get_agent(conn, &id)?)
}

pub fn agents_thread_create_impl(
    conn: &Connection,
    input: ThreadCreateInput,
) -> Result<ThreadRow, AppError> {
    get_agent(conn, &input.agent_id)?
        .ok_or_else(|| AppError::NotFound(format!("agent {}", input.agent_id)))?;
    let now = now_ms();
    let row = ThreadRow {
        id: new_id(),
        agent_id: input.agent_id,
        title: input.title,
        is_pinned: input.is_pinned.unwrap_or(false),
        provider_id: None,
        model_id: None,
        created_at: Some(now),
        updated_at: Some(now),
    };
    insert_thread(conn, &row)?;
    if let Some(cap) = input.retention_cap {
        if cap > 0 {
            let _ = crate::storage::agents::prune_sessions_with_active(conn, cap, Some(&row.id));
        }
    }
    Ok(row)
}

pub fn agents_thread_set_pinned_impl(
    conn: &Connection,
    id: String,
    pinned: bool,
) -> Result<(), AppError> {
    Ok(crate::storage::agents::set_thread_pinned(
        conn, &id, pinned,
    )?)
}

/// Point a thread at another provider/model, or back at its agent with both
/// `None`. They come as a pair: a provider without a model cannot run.
pub fn agents_thread_set_provider_impl(
    conn: &Connection,
    id: String,
    provider_id: Option<String>,
    model_id: Option<String>,
) -> Result<(), AppError> {
    let blank = |value: &Option<String>| value.as_deref().is_some_and(|v| v.trim().is_empty());
    if provider_id.is_some() != model_id.is_some() || blank(&provider_id) || blank(&model_id) {
        return Err(AppError::Validation(
            "a thread override needs both a provider and a model, or neither".to_string(),
        ));
    }
    Ok(crate::storage::agents::set_thread_provider(
        conn,
        &id,
        provider_id.as_deref(),
        model_id.as_deref(),
    )?)
}

pub fn agents_threads_prune_impl(
    conn: &Connection,
    max_retained: usize,
    active_thread_id: Option<String>,
) -> Result<usize, AppError> {
    Ok(crate::storage::agents::prune_sessions_with_active(
        conn,
        max_retained,
        active_thread_id.as_deref(),
    )?)
}

pub fn agents_thread_delete_impl(conn: &Connection, id: String) -> Result<(), AppError> {
    Ok(delete_thread(conn, &id)?)
}

pub fn agents_thread_update_title_impl(
    conn: &Connection,
    id: String,
    title: String,
) -> Result<(), AppError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation(
            "thread title must not be empty".to_string(),
        ));
    }
    Ok(update_thread_title(conn, &id, trimmed, now_ms())?)
}

pub fn agents_find_run_origin_impl(
    conn: &Connection,
    run_id: String,
) -> Result<Option<RunOrigin>, AppError> {
    Ok(find_run_origin(conn, &run_id)?)
}

pub fn agents_backfill_thread_titles_impl(conn: &Connection) -> Result<usize, AppError> {
    Ok(backfill_thread_titles(conn)?)
}

pub fn agents_threads_list_impl(
    conn: &Connection,
    agent_id: String,
) -> Result<Vec<ThreadRow>, AppError> {
    Ok(list_threads_for_agent(conn, &agent_id)?)
}

pub fn agents_message_insert_impl(
    conn: &Connection,
    input: MessageInsertInput,
) -> Result<MessageRow, AppError> {
    get_thread(conn, &input.thread_id)?
        .ok_or_else(|| AppError::NotFound(format!("thread {}", input.thread_id)))?;
    let row = MessageRow {
        id: new_id(),
        thread_id: input.thread_id,
        role: input.role,
        content: input.content,
        created_at: now_ms(),
        run_id: input.run_id,
    };
    insert_message(conn, &row)?;
    Ok(row)
}

pub fn agents_messages_list_impl(
    conn: &Connection,
    thread_id: String,
) -> Result<Vec<MessageRow>, AppError> {
    Ok(list_messages_for_thread(conn, &thread_id)?)
}

// ── Tauri command wrappers ────────────────────────────────────────────────────

#[tauri::command]
pub async fn agents_create(
    app: AppHandle,
    db: State<'_, DataStore>,
    input: AgentCreateInput,
) -> Result<AgentRow, AppError> {
    let row = {
        let conn = db.conn()?;
        agents_create_impl(&conn, input)?
    };
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(row)
}

#[tauri::command]
pub async fn agents_update(
    app: AppHandle,
    db: State<'_, DataStore>,
    input: AgentUpdateInput,
) -> Result<AgentRow, AppError> {
    let row = {
        let conn = db.conn()?;
        agents_update_impl(&conn, input)?
    };
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(row)
}

#[tauri::command]
pub async fn agents_delete(
    app: AppHandle,
    db: State<'_, DataStore>,
    id: String,
) -> Result<(), AppError> {
    {
        let conn = db.conn()?;
        agents_delete_impl(&conn, id)?;
    }
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(())
}

#[tauri::command]
pub async fn agents_list(db: State<'_, DataStore>) -> Result<Vec<AgentRow>, AppError> {
    let conn = db.conn()?;
    agents_list_impl(&conn)
}

#[tauri::command]
pub async fn agents_get(
    db: State<'_, DataStore>,
    id: String,
) -> Result<Option<AgentRow>, AppError> {
    let conn = db.conn()?;
    agents_get_impl(&conn, id)
}

#[tauri::command]
pub async fn agents_resolve_default(
    db: State<'_, DataStore>,
    default_agent_id: Option<String>,
) -> Result<Option<AgentRow>, AppError> {
    let conn = db.conn()?;
    crate::agents::lifecycle::resolve_default_agent(&conn, default_agent_id.as_deref())
}

#[tauri::command]
pub async fn agents_upsert_default(
    app: AppHandle,
    db: State<'_, DataStore>,
    default_agent_id: Option<String>,
    provider_id: String,
    model_id: String,
) -> Result<AgentRow, AppError> {
    let row = {
        let conn = db.conn()?;
        crate::agents::lifecycle::upsert_default_agent(
            &conn,
            default_agent_id.as_deref(),
            &provider_id,
            &model_id,
        )?
    };
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(row)
}

#[tauri::command]
pub async fn agents_seed_grammar_fix(
    app: AppHandle,
    db: State<'_, DataStore>,
    provider_id: String,
    model_id: String,
) -> Result<AgentRow, AppError> {
    let row = {
        let conn = db.conn()?;
        crate::agents::lifecycle::seed_grammar_fix_agent(&conn, &provider_id, &model_id)?
    };
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(row)
}

#[tauri::command]
pub async fn agents_seed_emoji_fallback(
    app: AppHandle,
    db: State<'_, DataStore>,
    provider_id: String,
    model_id: String,
) -> Result<AgentRow, AppError> {
    let row = {
        let conn = db.conn()?;
        crate::agents::lifecycle::seed_emoji_fallback_agent(&conn, &provider_id, &model_id)?
    };
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(row)
}

#[tauri::command]
pub async fn agents_thread_create(
    app: AppHandle,
    db: State<'_, DataStore>,
    input: ThreadCreateInput,
) -> Result<ThreadRow, AppError> {
    let row = {
        let conn = db.conn()?;
        agents_thread_create_impl(&conn, input)?
    };
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(row)
}

#[tauri::command]
pub async fn agents_thread_set_pinned(
    app: AppHandle,
    db: State<'_, DataStore>,
    id: String,
    pinned: bool,
) -> Result<(), AppError> {
    {
        let conn = db.conn()?;
        agents_thread_set_pinned_impl(&conn, id, pinned)?;
    }
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(())
}

#[tauri::command]
pub async fn agents_thread_set_provider(
    app: AppHandle,
    db: State<'_, DataStore>,
    id: String,
    provider_id: Option<String>,
    model_id: Option<String>,
) -> Result<(), AppError> {
    {
        let conn = db.conn()?;
        agents_thread_set_provider_impl(&conn, id, provider_id, model_id)?;
    }
    crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    Ok(())
}

#[tauri::command]
pub async fn agents_threads_prune(
    app: AppHandle,
    db: State<'_, DataStore>,
    max_retained: usize,
    active_thread_id: Option<String>,
) -> Result<usize, AppError> {
    let pruned = {
        let conn = db.conn()?;
        agents_threads_prune_impl(&conn, max_retained, active_thread_id)?
    };
    if pruned > 0 {
        crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    }
    Ok(pruned)
}

#[tauri::command]
pub async fn agents_thread_delete(db: State<'_, DataStore>, id: String) -> Result<(), AppError> {
    let conn = db.conn()?;
    agents_thread_delete_impl(&conn, id)
}

#[tauri::command]
pub async fn agents_thread_update_title(
    db: State<'_, DataStore>,
    id: String,
    title: String,
) -> Result<(), AppError> {
    let conn = db.conn()?;
    agents_thread_update_title_impl(&conn, id, title)
}

#[tauri::command]
pub async fn agents_find_run_origin(
    db: State<'_, DataStore>,
    run_id: String,
) -> Result<Option<RunOrigin>, AppError> {
    let conn = db.conn()?;
    agents_find_run_origin_impl(&conn, run_id)
}

#[tauri::command]
pub async fn agents_backfill_thread_titles(db: State<'_, DataStore>) -> Result<usize, AppError> {
    let conn = db.conn()?;
    agents_backfill_thread_titles_impl(&conn)
}

#[tauri::command]
pub async fn agents_threads_list(
    db: State<'_, DataStore>,
    agent_id: String,
) -> Result<Vec<ThreadRow>, AppError> {
    let conn = db.conn()?;
    agents_threads_list_impl(&conn, agent_id)
}

#[tauri::command]
pub async fn agents_message_insert(
    db: State<'_, DataStore>,
    input: MessageInsertInput,
) -> Result<MessageRow, AppError> {
    let conn = db.conn()?;
    agents_message_insert_impl(&conn, input)
}

#[tauri::command]
pub async fn agents_messages_list(
    db: State<'_, DataStore>,
    thread_id: String,
) -> Result<Vec<MessageRow>, AppError> {
    let conn = db.conn()?;
    agents_messages_list_impl(&conn, thread_id)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri injects state alongside the typed wire arguments.
pub async fn agents_run_thread(
    app: AppHandle,
    store: State<'_, DataStore>,
    registry: State<'_, ToolRegistryState>,
    runner_state: State<'_, AgentRunnerState>,
    supervisor: State<'_, Arc<McpSupervisor>>,
    agent_id: String,
    thread_id: String,
    user_text: String,
    run_id: Option<String>,
    config: AgentRunConfig,
    stream_id: String,
    on_event: Channel<AgentStreamEvent>,
) -> Result<(), AppError> {
    // Resolve every fallible path before `begin_run`: a `?` after it would skip `finish_run`
    // and leak the run entry.
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(format!("Failed to resolve app data directory: {e}")))?;
    let workspace_dir = crate::ai::cli::resolve_cli_workspace_dir(&app_data_dir)?;
    let codex_home_dir = crate::ai::cli::resolve_codex_home_dir(&app_data_dir)?;

    let keystore = app.state::<crate::crypto::keystore::KeystoreState>();
    let master_key = keystore.master_key_async().await?;

    let cancellation = runner_state.begin_run(&stream_id)?;

    // Per-caller event sink: the channel is scoped to the invoking view,
    // replacing the broadcast "agent-stream-event" bus + streamId filter.
    let events = on_event.clone();
    let emit_event = move |event: AgentStreamEvent| {
        let _ = events.send(event);
    };
    let tool_runtime = TauriAgentToolRuntime::new(
        runner_state.inner().clone(),
        stream_id.clone(),
        on_event,
        supervisor.inner().clone(),
        store.inner().clone(),
    );
    let dispatch_registry = registry.inner().clone();
    let dispatch_agent_id = agent_id.clone();
    let dispatch_external = move |request: ExternalToolRequest| {
        let runtime = tool_runtime.clone();
        let registry = dispatch_registry.clone();
        let agent_id = dispatch_agent_id.clone();
        async move { execute_agent_tool(&registry, &runtime, &agent_id, &request).await }
    };

    let result = crate::agents::runner::run_thread_loop_impl(
        &store,
        &registry,
        &agent_id,
        &thread_id,
        user_text,
        run_id,
        config,
        emit_event,
        dispatch_external,
        Some(cancellation),
        Some(&workspace_dir),
        Some(&codex_home_dir),
        &master_key,
        Some(runner_state.inner()),
        Some(&stream_id),
    )
    .await;
    if matches!(&result, Ok(true)) {
        crate::event_bridge::bridge_emit(&app, "agents:changed", ());
    }
    let cleanup = runner_state.finish_run(&stream_id);
    result.map(|_healed| ()).and(cleanup)
}

fn should_use_response_cache(agent: &AgentRow, config: &AgentRunConfig) -> bool {
    agent.cache_responses
        && config.provider_override_id.is_none()
        && config.model_override_id.is_none()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri injects state alongside the typed wire arguments.
pub async fn agents_run_silent(
    app: AppHandle,
    store: State<'_, DataStore>,
    registry: State<'_, ToolRegistryState>,
    runner_state: State<'_, AgentRunnerState>,
    supervisor: State<'_, Arc<McpSupervisor>>,
    agent_id: String,
    user_text: String,
    config: AgentRunConfig,
    stream_id: String,
    on_event: Channel<AgentStreamEvent>,
) -> Result<String, AppError> {
    let keystore = app.state::<crate::crypto::keystore::KeystoreState>();
    let master_key = keystore.master_key_async().await?;

    let agent = {
        let conn = store.conn()?;
        let (agent, healed) = crate::agents::lifecycle::resolve_silent_run_agent(
            &conn,
            &master_key,
            &agent_id,
            config.default_agent_id.as_deref(),
            (
                config.provider_override_id.as_deref(),
                config.model_override_id.as_deref(),
            ),
            &config.providers,
            &config.configs,
        )?;
        if healed {
            crate::event_bridge::bridge_emit(&app, "agents:changed", ());
        }
        agent
    };

    // Bypass the agent's snippet response cache when an explicit per-request
    // model override is active so overridden calls never collide with default
    // cache hits or surface synthetic cache keys in the agent cache UI.
    let use_response_cache = should_use_response_cache(&agent, &config);
    if use_response_cache {
        if let Some(cache) = app.try_state::<crate::agents::cache::AgentResponseCache>() {
            if let Some(cached_output) = cache.get(&agent.id, &user_text) {
                return Ok(cached_output);
            }
        }
    }
    let cache_key = user_text.clone();
    // Resolve every fallible path before `begin_run`: a `?` after it would skip `finish_run`
    // and leak the run entry.
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Other(format!("Failed to resolve app data directory: {e}")))?;
    let workspace_dir = crate::ai::cli::resolve_cli_workspace_dir(&app_data_dir)?;
    let codex_home_dir = crate::ai::cli::resolve_codex_home_dir(&app_data_dir)?;

    let cancellation = runner_state.begin_run(&stream_id)?;

    // Per-caller event sink (see agents_run_thread).
    let events = on_event.clone();
    let emit_event = move |event: AgentStreamEvent| {
        let _ = events.send(event);
    };

    let tool_runtime = TauriAgentToolRuntime::new(
        runner_state.inner().clone(),
        stream_id.clone(),
        on_event,
        supervisor.inner().clone(),
        store.inner().clone(),
    );
    let dispatch_registry = registry.inner().clone();
    let dispatch_agent_id = agent.id.clone();
    let dispatch_external = move |request: ExternalToolRequest| {
        let runtime = tool_runtime.clone();
        let registry = dispatch_registry.clone();
        let agent_id = dispatch_agent_id.clone();
        async move { execute_agent_tool(&registry, &runtime, &agent_id, &request).await }
    };

    let result = crate::agents::runner::run_silent_agent_loop_impl(
        &agent,
        &registry,
        user_text,
        config,
        emit_event,
        dispatch_external,
        Some(cancellation),
        Some(&workspace_dir),
        Some(&codex_home_dir),
        &store,
        &master_key,
        Some(runner_state.inner()),
        Some(&stream_id),
    )
    .await;
    let cleanup = runner_state.finish_run(&stream_id);

    if let Ok(ref text) = result {
        if use_response_cache {
            if let Some(cache) = app.try_state::<crate::agents::cache::AgentResponseCache>() {
                cache.set(&agent.id, &cache_key, text);
            }
        }
    }

    match (result, cleanup) {
        (Err(error), _) | (Ok(_), Err(error)) => Err(error),
        (Ok(text), Ok(())) => Ok(text),
    }
}

#[tauri::command]
pub async fn agents_report_tool_result(
    runner_state: State<'_, AgentRunnerState>,
    stream_id: String,
    tool_call_id: String,
    result: serde_json::Value,
    error: Option<String>,
) -> Result<(), AppError> {
    runner_state.report_tool_result(&stream_id, &tool_call_id, result, error)
}

#[tauri::command]
pub async fn agents_report_ai_chunk(
    runner_state: State<'_, AgentRunnerState>,
    stream_id: String,
    request_id: String,
    chunk: crate::ai::types::ChatStreamEventPayload,
) -> Result<(), AppError> {
    runner_state.report_ai_chunk(&stream_id, &request_id, chunk)
}

#[tauri::command]
pub async fn agents_report_mcp_permission(
    runner_state: State<'_, AgentRunnerState>,
    stream_id: String,
    tool_call_id: String,
    decision: McpPermissionChoice,
) -> Result<(), AppError> {
    runner_state.report_mcp_permission(&stream_id, &tool_call_id, decision)
}

#[tauri::command]
pub async fn agents_cancel_run(
    runner_state: State<'_, AgentRunnerState>,
    stream_id: String,
) -> Result<(), AppError> {
    runner_state.cancel_run(&stream_id)
}

#[tauri::command]
pub fn agents_list_cached(
    agent_id: String,
    cache: State<'_, crate::agents::cache::AgentResponseCache>,
) -> Vec<(String, String)> {
    cache.list(&agent_id)
}

#[tauri::command]
pub fn agents_forget_cached(
    agent_id: String,
    input: String,
    cache: State<'_, crate::agents::cache::AgentResponseCache>,
) {
    cache.forget(&agent_id, &input);
}

#[tauri::command]
pub fn agents_clear_cached(
    agent_id: String,
    cache: State<'_, crate::agents::cache::AgentResponseCache>,
) {
    cache.clear(&agent_id);
}

#[tauri::command]
pub fn agents_promote_cached(
    agent_id: String,
    input: String,
    cache: State<'_, crate::agents::cache::AgentResponseCache>,
    app_handle: tauri::AppHandle,
) -> Result<(), AppError> {
    let output = cache.get(&agent_id, &input).ok_or_else(|| {
        AppError::Platform(format!(
            "Input \"{}\" is not in the cache for agent \"{}\"",
            input, agent_id
        ))
    })?;

    cache.forget(&agent_id, &input);

    let _ = app_handle.emit_to(
        crate::SPOTLIGHT_LABEL,
        "snippet:promote-from-cache",
        serde_json::json!({
            "keyword": input,
            "expansion": output,
        }),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::should_use_response_cache;
    use crate::agents::runner::AgentRunConfig;
    use crate::storage::agents::{AgentRow, SilentInputSource, SilentOutputAction};
    use std::collections::HashMap;

    fn sample_agent(cache_responses: bool) -> AgentRow {
        AgentRow {
            id: "agent-1".to_string(),
            name: "Silent".to_string(),
            description: None,
            system_prompt: String::new(),
            provider_id: "openai".to_string(),
            model_id: "gpt-4o".to_string(),
            tool_selection: vec![],
            silent: true,
            input_source: SilentInputSource::Argument,
            output_action: SilentOutputAction::Paste,
            cache_responses,
            shortcode_trigger: ":".to_string(),
            created_at: None,
            updated_at: None,
        }
    }

    fn sample_config(
        provider_override_id: Option<&str>,
        model_override_id: Option<&str>,
    ) -> AgentRunConfig {
        AgentRunConfig {
            providers: vec![],
            configs: HashMap::new(),
            default_agent_id: None,
            temperature: None,
            max_tokens: 1024,
            provider_override_id: provider_override_id.map(str::to_string),
            model_override_id: model_override_id.map(str::to_string),
            web_search: None,
            web_reader: None,
        }
    }

    #[test]
    fn response_cache_is_bypassed_when_model_override_is_active() {
        let cached_agent = sample_agent(true);
        let uncached_agent = sample_agent(false);

        assert!(should_use_response_cache(
            &cached_agent,
            &sample_config(None, None)
        ));
        assert!(!should_use_response_cache(
            &uncached_agent,
            &sample_config(None, None)
        ));
        assert!(!should_use_response_cache(
            &cached_agent,
            &sample_config(Some("anthropic"), Some("claude-sonnet-4-6")),
        ));
        assert!(!should_use_response_cache(
            &cached_agent,
            &sample_config(Some("anthropic"), None),
        ));
    }
}

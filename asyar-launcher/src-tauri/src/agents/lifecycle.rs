use crate::error::AppError;
use crate::storage::agents::{
    get_agent, insert_agent, list_agents, update_agent, AgentRow, SilentInputSource,
    SilentOutputAction, ThreadRow,
};
use rusqlite::Connection;

pub const DEFAULT_AGENT_SYSTEM_PROMPT: &str = "You are Asyar Assistant, a friendly and helpful AI built into the Asyar launcher. Help the user with quick questions, explanations, drafting, summarizing, and general thinking-through. Be concise, accurate, and direct. If you don't know something, say so. Use Markdown for code and lists when it improves clarity.";

/// Fixed id for the bundled Grammar Fix agent. It is an identity key, not a
/// display name: renaming the agent never changes it. Agents are not
/// cloud-synced but the hotkey bound to `cmd_agents_dyn_<id>` is, so a random
/// id per install left every reset with a fresh orphan shortcut row. Only this
/// seeded agent gets a fixed id; user-created agents keep uuids.
pub const GRAMMAR_FIX_AGENT_ID: &str = "grammar-fix";

pub const GRAMMAR_FIX_SYSTEM_PROMPT: &str = "You rewrite English text with corrected grammar, spelling, and phrasing.\nPreserve the original tone, voice, language, register, and formatting.\n\nOutput rules:\n- Output the corrected text only. Match the input's length — a short\n  input gets a short output, a long input gets a long output.\n- No preamble. No explanation. No alternatives. No quotation marks\n  around the output. No \"Here is...\" or \"Sure, ...\".\n- If the input is already correct, output it unchanged.\n\nExamples:\n\nInput: the cat sit on mat\nOutput: The cat sits on the mat.\n\nInput: i recieved you're message yesterday and ill respond asap\nOutput: I received your message yesterday and I'll respond ASAP.\n\nInput: We was going too the store wen it started raining\nOutput: We were going to the store when it started raining.\n\nInput: This is a perfectly fine sentence already.\nOutput: This is a perfectly fine sentence already.\n\nNow correct the user's next message the same way.";

const INLINE_EMOJI_SYSTEM_PROMPT: &str = "You are an inline emoji resolver. The user just typed a {trigger}shortcode{trigger} pattern that did not match any known shortcode. Call the emoji_find tool with the inner word as the description. Reply with exactly one emoji character if confident, or empty string if not. No prose, no quotes.";

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn validate_provider_model(provider_id: &str, model_id: &str) -> Result<(), AppError> {
    if provider_id.trim().is_empty() {
        return Err(AppError::Validation(
            "provider_id must not be empty".to_string(),
        ));
    }
    if model_id.trim().is_empty() {
        return Err(AppError::Validation(
            "model_id must not be empty".to_string(),
        ));
    }
    Ok(())
}

fn default_agent(provider_id: &str, model_id: &str) -> AgentRow {
    let now = now_ms();
    AgentRow {
        id: uuid::Uuid::new_v4().to_string(),
        name: "Asyar Assistant".to_string(),
        description: Some("Your built-in AI assistant. Editable from the Agents view.".to_string()),
        system_prompt: DEFAULT_AGENT_SYSTEM_PROMPT.to_string(),
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        tool_selection: vec![],
        silent: false,
        input_source: SilentInputSource::Argument,
        output_action: SilentOutputAction::ReplaceSelection,
        cache_responses: false,
        shortcode_trigger: ":".to_string(),
        created_at: Some(now),
        updated_at: Some(now),
    }
}

/// Resolve the user's chosen default agent by id.
///
/// Returns `None` when no id is stored or the stored id no longer points at a
/// live agent. It deliberately does NOT fall back to "the first agent in the
/// DB" — that fallback made a provider the user never picked appear as the ★
/// default (e.g. a leftover Anthropic agent from onboarding). A default is
/// shown only when it was explicitly chosen.
pub fn resolve_default_agent(
    conn: &Connection,
    default_agent_id: Option<&str>,
) -> Result<Option<AgentRow>, AppError> {
    match default_agent_id.filter(|id| !id.trim().is_empty()) {
        Some(id) => Ok(get_agent(conn, id)?),
        None => Ok(None),
    }
}

/// The earliest-inserted agent, or `None` when there are no agents.
///
/// Used only where "any existing agent" is a sensible template (e.g. seeding
/// the emoji fallback agent's provider/model at startup) — never for resolving
/// the user-facing default.
pub fn first_agent(conn: &Connection) -> Result<Option<AgentRow>, AppError> {
    Ok(list_agents(conn)?.into_iter().next())
}

pub fn upsert_default_agent(
    conn: &Connection,
    default_agent_id: Option<&str>,
    provider_id: &str,
    model_id: &str,
) -> Result<AgentRow, AppError> {
    validate_provider_model(provider_id, model_id)?;

    let by_id = default_agent_id
        .filter(|id| !id.trim().is_empty())
        .map(|id| get_agent(conn, id))
        .transpose()?
        .flatten();

    // Falls back to the well-known name when `default_agent_id` is absent or
    // dangling (e.g. settings hadn't loaded yet, or the id was lost) — the
    // same idempotency pattern `seed_grammar_fix_agent` and
    // `seed_emoji_fallback_agent` use, so a missing id reuses the existing
    // built-in assistant instead of minting a duplicate.
    let existing = match by_id {
        Some(agent) => Some(agent),
        None => list_agents(conn)?
            .into_iter()
            .find(|agent| agent.name == "Asyar Assistant"),
    };

    if let Some(mut existing) = existing {
        existing.provider_id = provider_id.to_string();
        existing.model_id = model_id.to_string();
        existing.updated_at = Some(now_ms());
        update_agent(conn, &existing)?;
        return Ok(existing);
    }

    let agent = default_agent(provider_id, model_id);
    insert_agent(conn, &agent)?;
    Ok(agent)
}

pub fn seed_grammar_fix_agent(
    conn: &Connection,
    provider_id: &str,
    model_id: &str,
) -> Result<AgentRow, AppError> {
    validate_provider_model(provider_id, model_id)?;
    // Id first: the user may have renamed it. Name second: installs that
    // predate the fixed id hold a uuid-keyed "Grammar Fix".
    if let Some(existing) = list_agents(conn)?
        .into_iter()
        .find(|agent| agent.id == GRAMMAR_FIX_AGENT_ID || agent.name == "Grammar Fix")
    {
        return Ok(existing);
    }
    let now = now_ms();
    let agent = AgentRow {
        id: GRAMMAR_FIX_AGENT_ID.to_string(),
        name: "Grammar Fix".to_string(),
        description: Some(
            "Silent agent: replace selected text with the grammar-corrected version.".to_string(),
        ),
        system_prompt: GRAMMAR_FIX_SYSTEM_PROMPT.to_string(),
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        tool_selection: vec![],
        silent: true,
        input_source: SilentInputSource::Selection,
        output_action: SilentOutputAction::ReplaceSelection,
        cache_responses: false,
        shortcode_trigger: ":".to_string(),
        created_at: Some(now),
        updated_at: Some(now),
    };
    insert_agent(conn, &agent)?;
    Ok(agent)
}

/// Seed the inline emoji fallback agent if it does not already exist.
///
/// The agent uses `input_source: ShortcodeMiss` — it is woken by the Rust
/// shortcode-miss listener rather than direct user dispatch. It is stored in
/// the DB like any other agent so the user can edit its model, system prompt,
/// and tools. Returns the existing agent unchanged if one with this name
/// already exists.
pub fn seed_emoji_fallback_agent(
    conn: &Connection,
    provider_id: &str,
    model_id: &str,
) -> Result<AgentRow, AppError> {
    validate_provider_model(provider_id, model_id)?;
    if let Some(existing) = list_agents(conn)?
        .into_iter()
        .find(|agent| agent.name == "Inline Emoji Fallback")
    {
        return Ok(existing);
    }
    let now = now_ms();
    let agent = AgentRow {
        id: uuid::Uuid::new_v4().to_string(),
        name: "Inline Emoji Fallback".to_string(),
        description: Some(
            "Resolves unknown :shortcode: patterns to a single emoji. \
             Triggered automatically on shortcode-miss events."
                .to_string(),
        ),
        system_prompt: INLINE_EMOJI_SYSTEM_PROMPT.to_string(),
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        tool_selection: vec!["org.asyar.emoji:emoji_find".to_string()],
        silent: true,
        input_source: SilentInputSource::ShortcodeMiss,
        output_action: SilentOutputAction::Paste,
        cache_responses: true,
        shortcode_trigger: ":".to_string(),
        created_at: Some(now),
        updated_at: Some(now),
    };
    insert_agent(conn, &agent)?;
    Ok(agent)
}

/// Looks up the first stored agent whose `input_source` is `ShortcodeMiss`.
/// Returns `None` if no such agent has been seeded yet.
pub fn find_shortcode_miss_agent(conn: &Connection) -> Result<Option<AgentRow>, AppError> {
    Ok(list_agents(conn)?
        .into_iter()
        .find(|agent| agent.input_source == SilentInputSource::ShortcodeMiss))
}

/// Reduces a `ShortcodeMiss` agent's raw reply to a single emoji, or an empty
/// string if the model ignored its instructions and answered conversationally
/// instead of calling `emoji_find`. Only a reply that trims to exactly one
/// non-ASCII grapheme is trusted — anything else (prose, punctuation, plain
/// ASCII) is treated the same as "no match" rather than pasted verbatim.
pub fn sanitize_emoji_fallback_output(text: &str) -> String {
    use unicode_segmentation::UnicodeSegmentation;

    let trimmed = text.trim();
    let is_single_non_ascii_grapheme = UnicodeSegmentation::graphemes(trimmed, true).count() == 1
        && trimmed.chars().next().is_some_and(|c| !c.is_ascii());

    if is_single_non_ascii_grapheme {
        trimmed.to_string()
    } else {
        String::new()
    }
}

pub fn provider_is_usable(
    conn: &Connection,
    master_key: &[u8; 32],
    provider_id: &str,
    providers: &[crate::agents::editor::AgentProviderDescriptor],
    configs: &std::collections::HashMap<String, crate::ai::types::ProviderConfig>,
) -> bool {
    let Some(config) = configs.get(provider_id) else {
        return false;
    };
    let ptype = config.provider_type.as_deref().unwrap_or(provider_id);
    let cred_id = format!("provider:{provider_id}");
    let cred_state = crate::storage::ai_credentials::status(conn, &cred_id, master_key)
        .unwrap_or(crate::storage::ai_credentials::CredentialState::NotConfigured);
    providers
        .iter()
        .find(|provider| provider.id == ptype)
        .is_some_and(|provider| {
            crate::agents::editor::is_provider_usable(provider, Some(config), cred_state)
        })
}

/// Fails with the re-enter error when `provider_id`'s run would send a stored
/// API key that can no longer be decrypted (the keychain master key changed).
///
/// A stale key only matters when the run will actually send it: a CLI-mode
/// provider keeps its old key row but never reads it (and hides the key field,
/// so it couldn't be fixed). Shared by the agent's own provider and a thread's
/// override so both report the same problem the same way.
fn ensure_stored_key_decryptable(
    conn: &Connection,
    master_key: &[u8; 32],
    provider_id: &str,
    providers: &[crate::agents::editor::AgentProviderDescriptor],
    configs: &std::collections::HashMap<String, crate::ai::types::ProviderConfig>,
) -> Result<(), AppError> {
    let uses_stored_key = configs.get(provider_id).is_some_and(|config| {
        let engine = config.provider_type.as_deref().unwrap_or(provider_id);
        config.enabled
            && config.connection_mode.as_deref() != Some("cli")
            && providers
                .iter()
                .any(|provider| provider.id == engine && provider.requires_api_key)
    });
    let cred_id = format!("provider:{provider_id}");
    if uses_stored_key
        && matches!(
            crate::storage::ai_credentials::status(conn, &cred_id, master_key),
            Ok(crate::storage::ai_credentials::CredentialState::NeedsReentry)
        )
    {
        return Err(AppError::Validation(format!(
            "API key for provider '{provider_id}' cannot be decrypted (keychain master key changed). Please re-enter your key in Settings → AI."
        )));
    }
    Ok(())
}

/// Resolves the agent that should actually run for `agent_id`. If the
/// agent's own provider is unusable (disabled, missing, or missing required
/// credentials) and the current default agent's provider IS usable, persists
/// the correction on the row and returns the healed agent — so a stale
/// reference (e.g. a silent agent seeded against a provider the user later
/// removed) self-heals instead of failing every run. Returns `(agent, true)`
/// when a correction was persisted, `(agent, false)` otherwise.
///
/// Leaves the agent untouched when there's nothing sane to fall back to: no
/// default agent, the broken agent IS the default agent, or the default
/// agent's own provider is also unusable. Callers keep their existing
/// provider-validation error handling for that case.
pub fn resolve_runnable_agent(
    conn: &Connection,
    master_key: &[u8; 32],
    agent_id: &str,
    default_agent_id: Option<&str>,
    providers: &[crate::agents::editor::AgentProviderDescriptor],
    configs: &std::collections::HashMap<String, crate::ai::types::ProviderConfig>,
) -> Result<(AgentRow, bool), AppError> {
    let agent = get_agent(conn, agent_id)?
        .ok_or_else(|| AppError::NotFound(format!("agent '{agent_id}' not found")))?;

    ensure_stored_key_decryptable(conn, master_key, &agent.provider_id, providers, configs)?;

    if provider_is_usable(conn, master_key, &agent.provider_id, providers, configs) {
        return Ok((agent, false));
    }

    let Some(fallback) = resolve_default_agent(conn, default_agent_id)? else {
        return Ok((agent, false));
    };
    if fallback.id == agent.id
        || !provider_is_usable(conn, master_key, &fallback.provider_id, providers, configs)
    {
        return Ok((agent, false));
    }

    let mut healed = agent;
    healed.provider_id = fallback.provider_id;
    healed.model_id = fallback.model_id;
    healed.updated_at = Some(now_ms());
    update_agent(conn, &healed)?;
    Ok((healed, true))
}

/// Resolves the agent a thread's run uses. A usable thread override wins
/// outright: the agent's own provider is then never checked or healed, since
/// this run won't use it. Only this run sees the swap; the agent row is
/// untouched. An override whose provider has since been disabled, deleted or
/// never had a key is ignored, and the agent resolves as usual through
/// [`resolve_runnable_agent`]. An override whose stored key can't be decrypted
/// fails with the same re-enter error as an agent's own provider, so the user
/// isn't silently answered by a different provider than the one they picked.
pub fn resolve_thread_agent(
    conn: &Connection,
    master_key: &[u8; 32],
    agent_id: &str,
    default_agent_id: Option<&str>,
    thread: &ThreadRow,
    providers: &[crate::agents::editor::AgentProviderDescriptor],
    configs: &std::collections::HashMap<String, crate::ai::types::ProviderConfig>,
) -> Result<(AgentRow, bool), AppError> {
    if let (Some(provider_id), Some(model_id)) = (&thread.provider_id, &thread.model_id) {
        ensure_stored_key_decryptable(conn, master_key, provider_id, providers, configs)?;
        if provider_is_usable(conn, master_key, provider_id, providers, configs) {
            let mut agent = get_agent(conn, agent_id)?
                .ok_or_else(|| AppError::NotFound(format!("agent '{agent_id}' not found")))?;
            agent.provider_id = provider_id.clone();
            agent.model_id = model_id.clone();
            return Ok((agent, false));
        }
    }
    resolve_runnable_agent(
        conn,
        master_key,
        agent_id,
        default_agent_id,
        providers,
        configs,
    )
}

/// Resolves the agent for a silent run (`agents_run_silent`).
///
/// - Stored silent agents (non-empty `agent_id`, no override) delegate to
///   [`resolve_runnable_agent`], preserving their prompt, tools, cache, and
///   self-healing behavior.
/// - Extension AI calls — either with an explicit `(provider_id, model_id)`
///   override or with an empty `agent_id` (using `default_agent_id`'s model) —
///   always run against a clean in-memory `silent: true` [`AgentRow`] with no
///   system prompt, no tools, and no response cache, and never load or mutate
///   stored agent rows. Partial, empty, missing, disabled, or unconfigured
///   targets return an explicit [`AppError::Validation`] error.
pub fn resolve_silent_run_agent(
    conn: &Connection,
    master_key: &[u8; 32],
    agent_id: &str,
    default_agent_id: Option<&str>,
    model_override: (Option<&str>, Option<&str>),
    providers: &[crate::agents::editor::AgentProviderDescriptor],
    configs: &std::collections::HashMap<String, crate::ai::types::ProviderConfig>,
) -> Result<(AgentRow, bool), AppError> {
    let (provider_id, model_id) = match model_override {
        (None, None) if !agent_id.trim().is_empty() => {
            return resolve_runnable_agent(
                conn,
                master_key,
                agent_id,
                default_agent_id,
                providers,
                configs,
            );
        }
        (None, None) => {
            let default_agent = resolve_default_agent(conn, default_agent_id)?.ok_or_else(|| {
                AppError::Validation(
                    "No default AI model is configured. Set up a default agent in Settings → AI or pass options.model."
                        .to_string(),
                )
            })?;
            (default_agent.provider_id, default_agent.model_id)
        }
        (Some(_), None) | (None, Some(_)) => {
            return Err(AppError::Validation(
                "Both providerId and modelId must be specified when overriding the AI model"
                    .to_string(),
            ));
        }
        (Some(provider_id), Some(model_id)) => (provider_id.to_string(), model_id.to_string()),
    };

    validate_provider_model(&provider_id, &model_id)?;
    let provider_id = provider_id.trim();
    let model_id = model_id.trim();
    crate::agents::runner::resolve_provider_config(provider_id, configs, conn, master_key)?;

    let agent = AgentRow {
        id: "extension-ai".to_string(),
        name: "Extension AI".to_string(),
        description: None,
        system_prompt: String::new(),
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        tool_selection: vec![],
        silent: true,
        input_source: SilentInputSource::Argument,
        output_action: SilentOutputAction::Paste,
        cache_responses: false,
        shortcode_trigger: ":".to_string(),
        created_at: None,
        updated_at: None,
    };
    Ok((agent, false))
}

pub fn derive_thread_title(user_text: &str) -> String {
    let collapsed = user_text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return "New thread".to_string();
    }
    let chars = collapsed.chars().collect::<Vec<_>>();
    const TITLE_LIMIT: usize = 40;
    // Prefer the hard limit when the only word boundary is in the title's first half.
    const MIN_WORD_BOUNDARY_INDEX: usize = TITLE_LIMIT / 2;
    if chars.len() <= TITLE_LIMIT {
        return collapsed;
    }
    let window_end = (TITLE_LIMIT + 1).min(chars.len());
    let cut = chars[..window_end]
        .iter()
        .rposition(|character| character.is_whitespace())
        .filter(|index| *index > MIN_WORD_BOUNDARY_INDEX)
        .unwrap_or(TITLE_LIMIT);
    format!("{}…", chars[..cut].iter().collect::<String>().trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::agents::{get_agent, insert_agent, list_agents, AgentRow};
    use rusqlite::Connection;
    use std::collections::HashMap;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::storage::migrations::run(&conn).unwrap();
        conn
    }

    fn existing_agent(id: &str, name: &str) -> AgentRow {
        AgentRow {
            id: id.to_string(),
            name: name.to_string(),
            description: Some("User-edited description".to_string()),
            system_prompt: "User-edited prompt".to_string(),
            provider_id: "openai".to_string(),
            model_id: "gpt-old".to_string(),
            tool_selection: vec!["builtin:search".to_string()],
            silent: false,
            input_source: crate::storage::agents::SilentInputSource::Argument,
            output_action: crate::storage::agents::SilentOutputAction::ReplaceSelection,
            cache_responses: false,
            shortcode_trigger: ":".to_string(),
            created_at: Some(1),
            updated_at: Some(1),
        }
    }

    #[test]
    fn upsert_default_creates_the_canonical_profile() {
        let conn = conn();

        let agent = upsert_default_agent(&conn, None, "anthropic", "claude-sonnet").unwrap();

        assert_eq!(agent.name, "Asyar Assistant");
        assert_eq!(agent.provider_id, "anthropic");
        assert_eq!(agent.model_id, "claude-sonnet");
        assert_eq!(agent.system_prompt, DEFAULT_AGENT_SYSTEM_PROMPT);
        assert_eq!(list_agents(&conn).unwrap(), vec![agent]);
    }

    #[test]
    fn upsert_default_preserves_user_edits_and_changes_provider_only() {
        let conn = conn();
        let existing = existing_agent("default-1", "My Assistant");
        insert_agent(&conn, &existing).unwrap();

        let updated =
            upsert_default_agent(&conn, Some("default-1"), "anthropic", "claude-sonnet").unwrap();

        assert_eq!(updated.name, "My Assistant");
        assert_eq!(updated.system_prompt, "User-edited prompt");
        assert_eq!(updated.tool_selection, vec!["builtin:search"]);
        assert_eq!(updated.provider_id, "anthropic");
        assert_eq!(updated.model_id, "claude-sonnet");
    }

    #[test]
    fn grammar_fix_seed_uses_a_stable_id_so_synced_shortcuts_survive_a_reset() {
        let first = seed_grammar_fix_agent(&conn(), "openai", "gpt-4o-mini").unwrap();
        let after_reset = seed_grammar_fix_agent(&conn(), "openai", "gpt-4o-mini").unwrap();

        assert_eq!(first.id, GRAMMAR_FIX_AGENT_ID);
        assert_eq!(after_reset.id, first.id);
    }

    #[test]
    fn grammar_fix_seed_finds_the_agent_by_id_after_the_user_renames_it() {
        let conn = conn();
        let mut seeded = seed_grammar_fix_agent(&conn, "openai", "gpt-4o-mini").unwrap();
        seeded.name = "My Proofreader".to_string();
        crate::storage::agents::update_agent(&conn, &seeded).unwrap();

        let again = seed_grammar_fix_agent(&conn, "openai", "gpt-4o-mini").unwrap();

        assert_eq!(again.id, GRAMMAR_FIX_AGENT_ID);
        assert_eq!(again.name, "My Proofreader");
        assert_eq!(list_agents(&conn).unwrap().len(), 1);
    }

    #[test]
    fn grammar_fix_seed_is_idempotent_in_sqlite() {
        let conn = conn();

        let first = seed_grammar_fix_agent(&conn, "openai", "gpt-4o-mini").unwrap();
        let second = seed_grammar_fix_agent(&conn, "anthropic", "claude-haiku").unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(second.provider_id, "openai");
        assert!(second.silent);
        assert_eq!(
            second.input_source,
            crate::storage::agents::SilentInputSource::Selection
        );
        assert_eq!(list_agents(&conn).unwrap().len(), 1);
    }

    #[test]
    fn resolve_default_returns_the_registered_agent_or_none() {
        let conn = conn();
        let first = existing_agent("a", "First");
        let second = existing_agent("b", "Second");
        insert_agent(&conn, &first).unwrap();
        insert_agent(&conn, &second).unwrap();

        // A valid id resolves to that exact agent.
        assert_eq!(
            resolve_default_agent(&conn, Some("b")).unwrap(),
            Some(second)
        );
        // A dangling id resolves to None — never a silent fall back to another
        // agent, so the UI only shows a ★ default the user actually chose.
        assert_eq!(resolve_default_agent(&conn, Some("missing")).unwrap(), None);
        // No id at all means no default has been chosen yet.
        assert_eq!(resolve_default_agent(&conn, None).unwrap(), None);
    }

    #[test]
    fn first_agent_returns_earliest_by_db_order_or_none_when_empty() {
        let conn = conn();
        assert_eq!(first_agent(&conn).unwrap(), None);

        let first = existing_agent("a", "First");
        let second = existing_agent("b", "Second");
        insert_agent(&conn, &first).unwrap();
        insert_agent(&conn, &second).unwrap();

        assert_eq!(first_agent(&conn).unwrap(), Some(first));
    }

    #[test]
    fn emoji_fallback_seed_is_idempotent_in_sqlite() {
        let conn = conn();

        let first = seed_emoji_fallback_agent(&conn, "openai", "gpt-4o-mini").unwrap();
        let second = seed_emoji_fallback_agent(&conn, "anthropic", "claude-haiku").unwrap();

        assert_eq!(first.id, second.id);
        // Idempotent: provider from the first call is retained.
        assert_eq!(second.provider_id, "openai");
        assert!(second.silent);
        assert_eq!(
            second.input_source,
            crate::storage::agents::SilentInputSource::ShortcodeMiss
        );
        assert_eq!(
            second.output_action,
            crate::storage::agents::SilentOutputAction::Paste
        );
        assert_eq!(second.tool_selection, vec!["org.asyar.emoji:emoji_find"]);
        assert_eq!(list_agents(&conn).unwrap().len(), 1);
    }

    #[test]
    fn find_shortcode_miss_agent_returns_seeded_agent() {
        let conn = conn();

        assert!(find_shortcode_miss_agent(&conn).unwrap().is_none());

        let seeded = seed_emoji_fallback_agent(&conn, "anthropic", "claude-haiku").unwrap();
        let found = find_shortcode_miss_agent(&conn).unwrap();

        assert_eq!(
            found.as_ref().map(|a| a.id.as_str()),
            Some(seeded.id.as_str())
        );
    }

    #[test]
    fn sanitize_emoji_fallback_output_passes_through_a_single_emoji() {
        assert_eq!(sanitize_emoji_fallback_output("🎉"), "🎉");
    }

    #[test]
    fn sanitize_emoji_fallback_output_trims_surrounding_whitespace() {
        assert_eq!(sanitize_emoji_fallback_output("  🎉\n"), "🎉");
    }

    #[test]
    fn sanitize_emoji_fallback_output_rejects_prose() {
        assert_eq!(
            sanitize_emoji_fallback_output(
                "# Party Suggestions\n\nHere are some ideas for \"party\":"
            ),
            ""
        );
    }

    #[test]
    fn sanitize_emoji_fallback_output_rejects_empty_or_whitespace_only() {
        assert_eq!(sanitize_emoji_fallback_output(""), "");
        assert_eq!(sanitize_emoji_fallback_output("   \n  "), "");
    }

    #[test]
    fn sanitize_emoji_fallback_output_rejects_a_single_ascii_character() {
        assert_eq!(sanitize_emoji_fallback_output("x"), "");
        assert_eq!(sanitize_emoji_fallback_output(":"), "");
    }

    #[test]
    fn derives_a_compact_title_from_the_first_message() {
        assert_eq!(derive_thread_title("  hello\n\n world  "), "hello world");
        assert_eq!(derive_thread_title("   "), "New thread");
        let title = derive_thread_title(
            "This is a long message that should be truncated at a word boundary near forty",
        );
        assert!(title.ends_with('…'));
        assert!(title.chars().count() <= 41);
    }

    #[test]
    fn upsert_default_does_not_duplicate_when_id_exists() {
        let conn = conn();
        insert_agent(&conn, &existing_agent("default-1", "Assistant")).unwrap();

        upsert_default_agent(&conn, Some("default-1"), "openai", "gpt-new").unwrap();

        assert_eq!(list_agents(&conn).unwrap().len(), 1);
        assert_eq!(
            get_agent(&conn, "default-1").unwrap().unwrap().model_id,
            "gpt-new"
        );
    }

    #[test]
    fn upsert_default_does_not_duplicate_when_id_is_repeatedly_missing() {
        let conn = conn();

        let first = upsert_default_agent(&conn, None, "anthropic", "claude-sonnet").unwrap();
        let second = upsert_default_agent(&conn, None, "openai", "gpt-4o").unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(second.provider_id, "openai");
        assert_eq!(second.model_id, "gpt-4o");
        assert_eq!(list_agents(&conn).unwrap().len(), 1);
    }

    #[test]
    fn upsert_default_recovers_via_name_when_stored_id_is_dangling() {
        let conn = conn();
        let first = upsert_default_agent(&conn, None, "anthropic", "claude-sonnet").unwrap();

        let second =
            upsert_default_agent(&conn, Some("stale-id-not-in-db"), "openai", "gpt-4o").unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(second.provider_id, "openai");
        assert_eq!(list_agents(&conn).unwrap().len(), 1);
    }

    fn provider(
        id: &str,
        requires_api_key: bool,
        requires_base_url: bool,
    ) -> crate::agents::editor::AgentProviderDescriptor {
        crate::agents::editor::AgentProviderDescriptor {
            id: id.into(),
            name: id.into(),
            requires_api_key,
            requires_base_url,
        }
    }

    fn provider_config(enabled: bool, base_url: Option<&str>) -> crate::ai::types::ProviderConfig {
        crate::ai::types::ProviderConfig {
            enabled,
            name: None,
            provider_type: None,
            base_url: base_url.map(str::to_owned),
            ..Default::default()
        }
    }

    fn emoji_fallback_agent() -> AgentRow {
        AgentRow {
            id: "emoji-agent".to_string(),
            name: "Inline Emoji Fallback".to_string(),
            description: None,
            system_prompt: "resolve emoji".to_string(),
            provider_id: "ollama".to_string(),
            model_id: "qwen2.5:7b".to_string(),
            tool_selection: vec!["org.asyar.emoji:emoji_find".to_string()],
            silent: true,
            input_source: crate::storage::agents::SilentInputSource::ShortcodeMiss,
            output_action: crate::storage::agents::SilentOutputAction::Paste,
            cache_responses: true,
            shortcode_trigger: ":".to_string(),
            created_at: Some(1),
            updated_at: Some(1),
        }
    }

    #[test]
    fn resolve_runnable_agent_returns_agent_unchanged_when_its_own_provider_is_usable() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let mut agent = emoji_fallback_agent();
        agent.provider_id = "anthropic".to_string();
        agent.model_id = "claude-sonnet-5".to_string();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let configs = HashMap::from([("anthropic".to_string(), provider_config(true, None))]);
        crate::storage::ai_credentials::set(
            &conn,
            "provider:anthropic",
            "sk-fake-ant-key",
            &master_key,
        )
        .unwrap();

        let (resolved, healed) =
            resolve_runnable_agent(&conn, &master_key, &agent.id, None, &providers, &configs)
                .unwrap();

        assert_eq!(resolved, agent);
        assert!(!healed);
    }

    #[test]
    fn resolve_runnable_agent_falls_back_and_persists_when_own_provider_is_disabled() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let default_agent =
            upsert_default_agent(&conn, None, "anthropic", "claude-sonnet-5").unwrap();
        let providers = vec![
            provider("ollama", false, true),
            provider("anthropic", true, false),
        ];
        let configs = HashMap::from([
            ("ollama".to_string(), provider_config(false, None)),
            ("anthropic".to_string(), provider_config(true, None)),
        ]);
        crate::storage::ai_credentials::set(
            &conn,
            "provider:anthropic",
            "sk-fake-ant-key",
            &master_key,
        )
        .unwrap();

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&default_agent.id),
            &providers,
            &configs,
        )
        .unwrap();

        assert!(healed);
        assert_eq!(resolved.provider_id, "anthropic");
        assert_eq!(resolved.model_id, "claude-sonnet-5");
        assert_eq!(resolved.id, agent.id);
        assert_eq!(resolved.name, "Inline Emoji Fallback");
        let persisted = get_agent(&conn, &agent.id).unwrap().unwrap();
        assert_eq!(persisted.provider_id, "anthropic");
        assert_eq!(persisted.model_id, "claude-sonnet-5");
    }

    #[test]
    fn resolve_runnable_agent_falls_back_when_own_provider_has_no_config_entry() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let mut agent = emoji_fallback_agent();
        agent.provider_id = "openrouter".to_string();
        agent.model_id = "openrouter/free".to_string();
        insert_agent(&conn, &agent).unwrap();
        let default_agent =
            upsert_default_agent(&conn, None, "anthropic", "claude-sonnet-5").unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let configs = HashMap::from([("anthropic".to_string(), provider_config(true, None))]);
        crate::storage::ai_credentials::set(
            &conn,
            "provider:anthropic",
            "sk-fake-ant-key",
            &master_key,
        )
        .unwrap();

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&default_agent.id),
            &providers,
            &configs,
        )
        .unwrap();

        assert!(healed);
        assert_eq!(resolved.provider_id, "anthropic");
    }

    #[test]
    fn resolve_runnable_agent_falls_back_when_missing_required_api_key() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let mut agent = emoji_fallback_agent();
        agent.provider_id = "anthropic".to_string();
        agent.model_id = "claude-old".to_string();
        insert_agent(&conn, &agent).unwrap();
        let default_agent =
            upsert_default_agent(&conn, None, "openrouter", "openrouter/free").unwrap();
        let providers = vec![
            provider("anthropic", true, false),
            provider("openrouter", true, false),
        ];
        // Note: anthropic has no credential stored, but openrouter does.
        let configs = HashMap::from([
            ("anthropic".to_string(), provider_config(true, None)),
            ("openrouter".to_string(), provider_config(true, None)),
        ]);
        crate::storage::ai_credentials::set(
            &conn,
            "provider:openrouter",
            "sk-fake-or-key",
            &master_key,
        )
        .unwrap();

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&default_agent.id),
            &providers,
            &configs,
        )
        .unwrap();

        assert!(healed);
        assert_eq!(resolved.provider_id, "openrouter");
    }

    #[test]
    fn resolve_runnable_agent_does_not_fall_back_onto_itself() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let mut agent = emoji_fallback_agent();
        agent.id = "default-agent".to_string();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("ollama", false, true)];
        let configs = HashMap::from([("ollama".to_string(), provider_config(false, None))]);

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&agent.id),
            &providers,
            &configs,
        )
        .unwrap();

        assert!(!healed);
        assert_eq!(resolved, agent);
    }

    #[test]
    fn resolve_runnable_agent_leaves_unchanged_when_no_default_agent() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("ollama", false, true)];
        let configs = HashMap::from([("ollama".to_string(), provider_config(false, None))]);

        let (resolved, healed) =
            resolve_runnable_agent(&conn, &master_key, &agent.id, None, &providers, &configs)
                .unwrap();

        assert!(!healed);
        assert_eq!(resolved, agent);
    }

    #[test]
    fn resolve_runnable_agent_leaves_unchanged_when_default_is_also_unusable() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let default_agent = upsert_default_agent(&conn, None, "openai", "gpt-4o").unwrap();
        let providers = vec![
            provider("ollama", false, true),
            provider("openai", true, false),
        ];
        let configs = HashMap::from([
            ("ollama".to_string(), provider_config(false, None)),
            ("openai".to_string(), provider_config(false, None)),
        ]);

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&default_agent.id),
            &providers,
            &configs,
        )
        .unwrap();

        assert!(!healed);
        assert_eq!(resolved, agent);
    }

    fn thread_with_override(provider_id: Option<&str>, model_id: Option<&str>) -> ThreadRow {
        ThreadRow {
            id: "t".into(),
            agent_id: "a".into(),
            title: None,
            is_pinned: false,
            provider_id: provider_id.map(Into::into),
            model_id: model_id.map(Into::into),
            created_at: None,
            updated_at: None,
        }
    }

    fn store_key(conn: &Connection, provider_id: &str, master_key: &[u8; 32]) {
        crate::storage::ai_credentials::set(
            conn,
            &format!("provider:{provider_id}"),
            "sk-fake-thread-override-key",
            master_key,
        )
        .unwrap();
    }

    /// Runs `resolve_thread_agent` for `agent` with `thread`'s override and no default agent.
    fn resolve_for_thread(
        conn: &Connection,
        master_key: &[u8; 32],
        agent: &AgentRow,
        thread: &ThreadRow,
        providers: &[crate::agents::editor::AgentProviderDescriptor],
        configs: &HashMap<String, crate::ai::types::ProviderConfig>,
    ) -> Result<(AgentRow, bool), AppError> {
        resolve_thread_agent(
            conn, master_key, &agent.id, None, thread, providers, configs,
        )
    }

    #[test]
    fn resolve_thread_agent_uses_a_usable_thread_provider() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let mut agent = emoji_fallback_agent();
        agent.provider_id = "openai".into();
        agent.model_id = "gpt".into();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let configs = HashMap::from([("anthropic".to_string(), provider_config(true, None))]);
        store_key(&conn, "anthropic", &master_key);

        let (resolved, healed) = resolve_for_thread(
            &conn,
            &master_key,
            &agent,
            &thread_with_override(Some("anthropic"), Some("claude")),
            &providers,
            &configs,
        )
        .unwrap();

        assert_eq!(resolved.provider_id, "anthropic");
        assert_eq!(resolved.model_id, "claude");
        assert_eq!(resolved.id, agent.id);
        assert!(!healed);
        assert_eq!(get_agent(&conn, &agent.id).unwrap().unwrap(), agent);
    }

    #[test]
    fn resolve_thread_agent_follows_the_agent_without_an_override() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();

        let (resolved, healed) = resolve_for_thread(
            &conn,
            &master_key,
            &agent,
            &thread_with_override(None, None),
            &[],
            &HashMap::new(),
        )
        .unwrap();

        assert_eq!(resolved, agent);
        assert!(!healed);
    }

    #[test]
    fn resolve_thread_agent_ignores_a_disabled_thread_provider() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let configs = HashMap::from([("anthropic".to_string(), provider_config(false, None))]);
        store_key(&conn, "anthropic", &master_key);

        let (resolved, _) = resolve_for_thread(
            &conn,
            &master_key,
            &agent,
            &thread_with_override(Some("anthropic"), Some("claude")),
            &providers,
            &configs,
        )
        .unwrap();

        assert_eq!(resolved, agent);
    }

    #[test]
    fn resolve_thread_agent_falls_back_to_the_agent_when_the_provider_has_no_key() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let configs = HashMap::from([("anthropic".to_string(), provider_config(true, None))]);

        let (resolved, _) = resolve_for_thread(
            &conn,
            &master_key,
            &agent,
            &thread_with_override(Some("anthropic"), Some("claude")),
            &providers,
            &configs,
        )
        .unwrap();

        assert_eq!(resolved, agent);
    }

    #[test]
    fn resolve_thread_agent_with_needs_reentry_fails_with_the_reenter_error() {
        let conn = conn();
        let old_master_key = crate::crypto::test_master_key();
        let new_master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let configs = HashMap::from([("anthropic".to_string(), provider_config(true, None))]);
        store_key(&conn, "anthropic", &old_master_key);

        let result = resolve_for_thread(
            &conn,
            &new_master_key,
            &agent,
            &thread_with_override(Some("anthropic"), Some("claude")),
            &providers,
            &configs,
        );

        match result {
            Err(crate::error::AppError::Validation(msg)) => assert!(
                msg.contains("'anthropic'")
                    && msg.contains("cannot be decrypted")
                    && msg.contains("re-enter your key"),
                "{msg}"
            ),
            other => panic!("expected the re-enter error, got: {other:?}"),
        }
    }

    #[test]
    fn resolve_thread_agent_in_cli_mode_ignores_a_stale_key_row() {
        let conn = conn();
        let old_master_key = crate::crypto::test_master_key();
        let new_master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![provider("anthropic", true, false)];
        let mut config = provider_config(true, None);
        config.connection_mode = Some("cli".to_string());
        let configs = HashMap::from([("anthropic".to_string(), config)]);
        store_key(&conn, "anthropic", &old_master_key);

        let (resolved, _) = resolve_for_thread(
            &conn,
            &new_master_key,
            &agent,
            &thread_with_override(Some("anthropic"), Some("claude")),
            &providers,
            &configs,
        )
        .expect("a CLI-mode run never reads the stored key");

        assert_eq!(resolved.provider_id, "anthropic");
        assert_eq!(resolved.model_id, "claude");
    }

    #[test]
    fn resolve_thread_agent_uses_the_override_when_the_agents_own_key_needs_reentry() {
        let conn = conn();
        let old_master_key = crate::crypto::test_master_key();
        let new_master_key = crate::crypto::test_master_key();
        let mut agent = emoji_fallback_agent();
        agent.provider_id = "openai".into();
        agent.model_id = "gpt".into();
        insert_agent(&conn, &agent).unwrap();
        let providers = vec![
            provider("openai", true, false),
            provider("anthropic", true, false),
        ];
        let configs = HashMap::from([
            ("openai".to_string(), provider_config(true, None)),
            ("anthropic".to_string(), provider_config(true, None)),
        ]);
        // The agent's own key predates the keychain change; only Anthropic was re-entered.
        store_key(&conn, "openai", &old_master_key);
        store_key(&conn, "anthropic", &new_master_key);

        let (resolved, healed) = resolve_for_thread(
            &conn,
            &new_master_key,
            &agent,
            &thread_with_override(Some("anthropic"), Some("claude")),
            &providers,
            &configs,
        )
        .expect("the thread never sends the agent's own key");

        assert_eq!(resolved.provider_id, "anthropic");
        assert_eq!(resolved.model_id, "claude");
        assert!(!healed);
    }

    #[test]
    fn resolve_thread_agent_with_a_usable_override_does_not_heal_the_agent() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = emoji_fallback_agent();
        insert_agent(&conn, &agent).unwrap();
        let default_agent =
            upsert_default_agent(&conn, None, "anthropic", "claude-sonnet-5").unwrap();
        let providers = vec![
            provider("ollama", false, true),
            provider("anthropic", true, false),
        ];
        let configs = HashMap::from([
            ("ollama".to_string(), provider_config(false, None)),
            ("anthropic".to_string(), provider_config(true, None)),
        ]);
        store_key(&conn, "anthropic", &master_key);

        let (resolved, healed) = resolve_thread_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&default_agent.id),
            &thread_with_override(Some("anthropic"), Some("claude-opus")),
            &providers,
            &configs,
        )
        .unwrap();

        assert_eq!(resolved.provider_id, "anthropic");
        assert_eq!(resolved.model_id, "claude-opus");
        assert!(!healed);
        let persisted = get_agent(&conn, &agent.id).unwrap().unwrap();
        assert_eq!(
            persisted.provider_id, "ollama",
            "the agent row must stay as it was"
        );
    }

    #[test]
    fn resolve_runnable_agent_errors_on_missing_agent_id() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let result = resolve_runnable_agent(
            &conn,
            &master_key,
            "nonexistent",
            None,
            &[],
            &HashMap::new(),
        );
        assert!(matches!(result, Err(crate::error::AppError::NotFound(_))));
    }

    #[test]
    fn resolve_runnable_agent_with_key_only_in_ai_credentials_is_not_healed() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();

        // Agent configured with openai, but config has no api_key
        let agent = existing_agent("agent-1", "My OpenAI Agent");
        insert_agent(&conn, &agent).unwrap();

        // Fallback default agent configured with anthropic
        let default_agent =
            upsert_default_agent(&conn, None, "anthropic", "claude-sonnet").unwrap();

        let providers = vec![
            provider("openai", true, false),
            provider("anthropic", true, false),
        ];

        // Notice: configs have NO api_key!
        let configs = HashMap::from([
            ("openai".to_string(), provider_config(true, None)),
            ("anthropic".to_string(), provider_config(true, None)),
        ]);

        // Key exists ONLY in ai_credentials
        crate::storage::ai_credentials::set(
            &conn,
            "provider:openai",
            "sk-fake-openai-test-key",
            &master_key,
        )
        .unwrap();

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&default_agent.id),
            &providers,
            &configs,
        )
        .unwrap();

        assert!(
            !healed,
            "Agent must NOT be healed when key is in ai_credentials"
        );
        assert_eq!(resolved.provider_id, "openai");

        // Verify row in database was untouched
        let persisted = get_agent(&conn, &agent.id).unwrap().unwrap();
        assert_eq!(persisted.provider_id, "openai");
    }

    #[test]
    fn resolve_runnable_agent_with_needs_reentry_fails_with_reenter_error_and_does_not_heal() {
        let conn = conn();
        let old_master_key = crate::crypto::test_master_key();
        let new_master_key = crate::crypto::test_master_key();

        let agent = existing_agent("agent-2", "My OpenAI Agent");
        insert_agent(&conn, &agent).unwrap();

        let default_agent =
            upsert_default_agent(&conn, None, "anthropic", "claude-sonnet").unwrap();

        let providers = vec![
            provider("openai", true, false),
            provider("anthropic", true, false),
        ];

        let configs = HashMap::from([
            ("openai".to_string(), provider_config(true, None)),
            ("anthropic".to_string(), provider_config(true, None)),
        ]);

        // Key was encrypted under old_master_key
        crate::storage::ai_credentials::set(
            &conn,
            "provider:openai",
            "sk-fake-openai-test-key",
            &old_master_key,
        )
        .unwrap();

        // Under new_master_key, decrypt fails -> NeedsReentry
        let result = resolve_runnable_agent(
            &conn,
            &new_master_key,
            &agent.id,
            Some(&default_agent.id),
            &providers,
            &configs,
        );

        match result {
            Err(crate::error::AppError::Validation(msg)) => {
                assert!(
                    msg.contains("cannot be decrypted") && msg.contains("re-enter your key"),
                    "Error message must instruct user to re-enter key: {msg}"
                );
            }
            other => panic!("Expected AppError::Validation with re-enter error, got: {other:?}"),
        }

        // Verify agent was NOT healed/reassigned in DB
        let persisted = get_agent(&conn, &agent.id).unwrap().unwrap();
        assert_eq!(
            persisted.provider_id, "openai",
            "Agent must NOT be reassigned to default when NeedsReentry"
        );
    }

    #[test]
    fn resolve_runnable_agent_in_cli_mode_ignores_a_stale_key_row() {
        let conn = conn();
        let old_master_key = crate::crypto::test_master_key();
        let new_master_key = crate::crypto::test_master_key();

        let agent = existing_agent("agent-cli", "My CLI Agent");
        insert_agent(&conn, &agent).unwrap();

        let providers = vec![provider("openai", true, false)];
        let mut config = provider_config(true, None);
        config.connection_mode = Some("cli".to_string());
        let configs = HashMap::from([("openai".to_string(), config)]);

        // The key was kept when the provider switched to CLI mode, then the keychain changed.
        crate::storage::ai_credentials::set(
            &conn,
            "provider:openai",
            "sk-fake-openai-test-key",
            &old_master_key,
        )
        .unwrap();

        let (resolved, healed) = resolve_runnable_agent(
            &conn,
            &new_master_key,
            &agent.id,
            None,
            &providers,
            &configs,
        )
        .expect("a CLI-mode run never reads the stored key");

        assert_eq!(resolved.id, agent.id);
        assert!(!healed);
    }

    #[test]
    fn resolve_runnable_agent_in_api_mode_with_needs_reentry_keeps_the_reenter_error() {
        let conn = conn();
        let old_master_key = crate::crypto::test_master_key();
        let new_master_key = crate::crypto::test_master_key();
        let agent = existing_agent("agent-api", "My API Agent");
        insert_agent(&conn, &agent).unwrap();

        let providers = vec![provider("openai", true, false)];
        let configs = HashMap::from([("openai".to_string(), provider_config(true, None))]);
        crate::storage::ai_credentials::set(&conn, "provider:openai", "sk-fake", &old_master_key)
            .unwrap();

        let result = resolve_runnable_agent(
            &conn,
            &new_master_key,
            &agent.id,
            None,
            &providers,
            &configs,
        );

        match result {
            Err(crate::error::AppError::Validation(msg)) => assert!(
                msg.contains("cannot be decrypted") && msg.contains("re-enter your key"),
                "{msg}"
            ),
            other => panic!("expected the re-enter error, got: {other:?}"),
        }
    }

    #[test]
    fn resolve_silent_run_agent_applies_valid_override_without_mutating_stored_agent() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = existing_agent("default-agent", "Default Agent");
        insert_agent(&conn, &agent).unwrap();

        let providers = vec![
            provider("openai", true, false),
            provider("ollama", false, true),
        ];
        let configs = HashMap::from([
            ("openai".to_string(), provider_config(true, None)),
            (
                "ollama".to_string(),
                provider_config(true, Some("http://localhost:11434")),
            ),
        ]);
        crate::storage::ai_credentials::set(&conn, "provider:openai", "sk-openai", &master_key)
            .unwrap();

        let (resolved, healed) = resolve_silent_run_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&agent.id),
            (Some(" ollama "), Some(" llama3.2:latest ")),
            &providers,
            &configs,
        )
        .expect("override against usable provider must succeed");

        assert!(!healed);
        assert_eq!(resolved.id, "extension-ai");
        assert!(resolved.silent);
        assert!(resolved.system_prompt.is_empty());
        assert!(resolved.tool_selection.is_empty());
        assert!(!resolved.cache_responses);
        assert_eq!(resolved.provider_id, "ollama");
        assert_eq!(resolved.model_id, "llama3.2:latest");

        // Stored default agent must remain untouched
        let persisted = get_agent(&conn, &agent.id).unwrap().unwrap();
        assert_eq!(persisted.provider_id, "openai");
        assert_eq!(persisted.model_id, "gpt-old");

        // Explicit override also works when defaultAgentId is empty/missing
        let (ephemeral, ephemeral_healed) = resolve_silent_run_agent(
            &conn,
            &master_key,
            "",
            None,
            (Some("ollama"), Some("llama3.2:latest")),
            &providers,
            &configs,
        )
        .expect("override without default agent must succeed");
        assert!(!ephemeral_healed);
        assert_eq!(ephemeral.id, "extension-ai");
        assert!(ephemeral.silent);
        assert!(ephemeral.system_prompt.is_empty());
        assert!(ephemeral.tool_selection.is_empty());
        assert!(!ephemeral.cache_responses);
        assert_eq!(ephemeral.provider_id, "ollama");
        assert_eq!(ephemeral.model_id, "llama3.2:latest");
    }

    #[test]
    fn resolve_silent_run_agent_with_empty_agent_id_uses_default_agent_model_in_clean_ephemeral_row(
    ) {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let mut agent = existing_agent("default-agent", "Default Agent");
        agent.cache_responses = true;
        insert_agent(&conn, &agent).unwrap();

        let providers = vec![provider("openai", true, false)];
        let configs = HashMap::from([("openai".to_string(), provider_config(true, None))]);
        crate::storage::ai_credentials::set(&conn, "provider:openai", "sk-openai", &master_key)
            .unwrap();

        // Empty agent_id + no override uses defaultAgent's model in a clean silent row
        let (resolved, healed) = resolve_silent_run_agent(
            &conn,
            &master_key,
            "",
            Some(&agent.id),
            (None, None),
            &providers,
            &configs,
        )
        .expect("empty agent_id with configured default agent must succeed");

        assert!(!healed);
        assert_eq!(resolved.id, "extension-ai");
        assert!(resolved.silent);
        assert!(resolved.system_prompt.is_empty());
        assert!(resolved.tool_selection.is_empty());
        assert!(!resolved.cache_responses);
        assert_eq!(resolved.provider_id, "openai");
        assert_eq!(resolved.model_id, "gpt-old");

        // Missing or unset default_agent_id fails explicitly
        for missing_default in [None, Some("missing")] {
            match resolve_silent_run_agent(
                &conn,
                &master_key,
                "",
                missing_default,
                (None, None),
                &providers,
                &configs,
            ) {
                Err(crate::error::AppError::Validation(msg)) => {
                    assert!(
                        msg.contains("No default AI model is configured"),
                        "unexpected message: {msg}"
                    );
                }
                other => panic!("expected missing default validation error, got {other:?}"),
            }
        }

        // Unusable provider on the default agent fails explicitly
        let disabled_configs =
            HashMap::from([("openai".to_string(), provider_config(false, None))]);
        assert!(matches!(
            resolve_silent_run_agent(
                &conn,
                &master_key,
                "",
                Some(&agent.id),
                (None, None),
                &providers,
                &disabled_configs,
            ),
            Err(crate::error::AppError::Validation(_))
        ));

        // Non-empty agent_id with no override still delegates to resolve_runnable_agent
        let (stored, stored_healed) = resolve_silent_run_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&agent.id),
            (None, None),
            &providers,
            &configs,
        )
        .expect("non-empty agent_id must return stored agent");
        assert!(!stored_healed);
        assert_eq!(stored.id, agent.id);
        assert_eq!(stored.silent, agent.silent);
        assert_eq!(stored.system_prompt, agent.system_prompt);
        assert_eq!(stored.tool_selection, agent.tool_selection);
        assert_eq!(stored.cache_responses, agent.cache_responses);
    }

    #[test]
    fn resolve_silent_run_agent_rejects_partial_empty_and_unusable_overrides() {
        let conn = conn();
        let master_key = crate::crypto::test_master_key();
        let agent = existing_agent("default-agent", "Default Agent");
        insert_agent(&conn, &agent).unwrap();

        let providers = vec![
            provider("openai", true, false),
            provider("anthropic", true, false),
            provider("openrouter", true, false),
        ];
        let configs = HashMap::from([
            ("openai".to_string(), provider_config(true, None)),
            ("anthropic".to_string(), provider_config(false, None)),
            ("openrouter".to_string(), provider_config(true, None)),
        ]);
        crate::storage::ai_credentials::set(&conn, "provider:openai", "sk-openai", &master_key)
            .unwrap();

        // Partial override: provider without model
        assert!(matches!(
            resolve_silent_run_agent(
                &conn,
                &master_key,
                &agent.id,
                Some(&agent.id),
                (Some("openai"), None),
                &providers,
                &configs,
            ),
            Err(crate::error::AppError::Validation(_))
        ));

        // Partial override: model without provider
        assert!(matches!(
            resolve_silent_run_agent(
                &conn,
                &master_key,
                &agent.id,
                Some(&agent.id),
                (None, Some("gpt-4o")),
                &providers,
                &configs,
            ),
            Err(crate::error::AppError::Validation(_))
        ));

        // Whitespace-only provider_id
        assert!(matches!(
            resolve_silent_run_agent(
                &conn,
                &master_key,
                &agent.id,
                Some(&agent.id),
                (Some("   "), Some("gpt-4o")),
                &providers,
                &configs,
            ),
            Err(crate::error::AppError::Validation(_))
        ));

        // Empty model_id
        assert!(matches!(
            resolve_silent_run_agent(
                &conn,
                &master_key,
                &agent.id,
                Some(&agent.id),
                (Some("openai"), Some("   ")),
                &providers,
                &configs,
            ),
            Err(crate::error::AppError::Validation(_))
        ));

        // Disabled provider reports specific disabled error rather than falling back
        match resolve_silent_run_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&agent.id),
            (Some("anthropic"), Some("claude-sonnet-4-6")),
            &providers,
            &configs,
        ) {
            Err(crate::error::AppError::Validation(msg)) => {
                assert!(msg.contains("disabled"), "unexpected message: {msg}");
            }
            other => panic!("expected disabled validation error, got {other:?}"),
        }

        // Enabled provider missing API key reports specific credential error
        match resolve_silent_run_agent(
            &conn,
            &master_key,
            &agent.id,
            Some(&agent.id),
            (Some("openrouter"), Some("openai/gpt-4o-mini")),
            &providers,
            &configs,
        ) {
            Err(crate::error::AppError::Validation(msg)) => {
                assert!(msg.contains("API key"), "unexpected message: {msg}");
            }
            other => panic!("expected missing API key validation error, got {other:?}"),
        }
    }
}

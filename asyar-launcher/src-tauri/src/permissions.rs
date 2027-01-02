use crate::error::AppError;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// Rust-side extension permission registry. Populated by extensionManager.ts at extension
/// load time. Queried by sensitive commands for defense-in-depth enforcement.
///
/// `inner` stores the declared permission *strings* (flag permissions like `network`,
/// `clipboard:read`, `fs:watch`). `args` stores the sidecar value bag for
/// parameterized permissions — currently only `fs:watch` (value: `Array<String>`
/// of glob patterns), but the shape is intentionally generic so future
/// parameterized permissions reuse the same store.
pub struct ExtensionPermissionRegistry {
    pub inner: Mutex<HashMap<String, HashSet<String>>>,
    pub args: Mutex<HashMap<String, HashMap<String, serde_json::Value>>>,
    pub secret_runtime: std::sync::Arc<crate::network::secret_refs::SecretRuntime>,
}

impl Default for ExtensionPermissionRegistry {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod secret_tests {
    use super::*;
    #[test]
    fn fetch_with_secrets_maps_to_network_secrets() {
        assert_eq!(
            get_required_permission("asyar:api:network:fetchWithSecrets"),
            Some("network:secrets")
        );
        assert_eq!(
            gate_decision("asyar:api:network:fetchWithSecrets"),
            GateDecision::Require("network:secrets")
        );
    }
    #[test]
    fn secret_refs_lookup_is_scoped_to_caller() {
        let r = ExtensionPermissionRegistry::new();
        let args = serde_json::json!([{"name":"cli-token","sources":[{"type":"jsonFile","path":"~/.cli/a.json","pointer":"/token"}],"hosts":["api.example.com"],"header":"Authorization","template":"Bearer {secret}"}]);
        r.register(
            "a",
            HashSet::from(["network".into(), "network:secrets".into()]),
            HashMap::from([("network:secrets".into(), args)]),
        );
        r.register("b", HashSet::from(["network".into()]), HashMap::new());
        assert_eq!(r.secret_refs("a").unwrap()[0].name, "cli-token");
        assert!(r.secret_refs("b").is_err());
        assert!(r.secret_refs("unknown").is_err());
    }
}

impl ExtensionPermissionRegistry {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
            args: Mutex::new(HashMap::new()),
            secret_runtime: std::sync::Arc::new(
                crate::network::secret_refs::SecretRuntime::default(),
            ),
        }
    }

    /// Returns Ok(()) if allowed. None or "asyar" caller = system/core call, always allowed.
    pub fn check(
        &self,
        caller_extension_id: &Option<String>,
        required_permission: &str,
    ) -> Result<(), AppError> {
        let Some(id) = caller_extension_id else {
            return Ok(());
        };
        if id == "asyar" {
            return Ok(());
        }
        let registry = self.inner.lock().map_err(|_| AppError::Lock)?;
        let permissions = registry.get(id).ok_or_else(|| {
            AppError::Permission(format!(
                "Extension \"{}\" is not registered in the Rust permission registry.",
                id
            ))
        })?;
        if permissions.contains(required_permission) {
            Ok(())
        } else {
            Err(AppError::Permission(format!(
                "Extension \"{}\" requires the \"{}\" permission.",
                id, required_permission
            )))
        }
    }

    /// Register (or replace) an extension's permission set + its arg bag.
    /// Preferred over writing `inner` / `args` directly — keeps both in sync.
    pub fn register(
        &self,
        extension_id: &str,
        permissions: HashSet<String>,
        permission_args: HashMap<String, serde_json::Value>,
    ) {
        if let Ok(mut p) = self.inner.lock() {
            p.insert(extension_id.to_string(), permissions);
        }
        if let Ok(mut a) = self.args.lock() {
            a.insert(extension_id.to_string(), permission_args);
        }
    }

    /// Remove an extension from the registry. Used when the extension is
    /// uninstalled or disabled.
    pub fn unregister(&self, extension_id: &str) {
        if let Ok(mut p) = self.inner.lock() {
            p.remove(extension_id);
        }
        if let Ok(mut a) = self.args.lock() {
            a.remove(extension_id);
        }
    }

    /// Generic arg lookup. Returns a cloned JSON value for the (extension,
    /// permission) pair, or `None` if absent. Callers narrow to the expected
    /// shape (e.g. `fs_watch_patterns` for `Vec<String>`).
    pub fn args_for(&self, extension_id: &str, permission: &str) -> Option<serde_json::Value> {
        let guard = self.args.lock().ok()?;
        guard.get(extension_id)?.get(permission).cloned()
    }

    /// Narrowed typed view of a `string[]` arg bag (the shape shared by
    /// `fs:watch` and `files:read` patterns). Errors if the extension
    /// hasn't declared the permission.
    pub fn string_array_args(
        &self,
        extension_id: &str,
        permission: &str,
    ) -> Result<Vec<String>, AppError> {
        let value = self.args_for(extension_id, permission).ok_or_else(|| {
            AppError::Permission(format!(
                "Extension '{}' has no {} patterns declared in manifest",
                extension_id, permission
            ))
        })?;
        let arr = value.as_array().ok_or_else(|| {
            AppError::Validation(format!(
                "permissionArgs.{} must be an array of strings",
                permission
            ))
        })?;
        arr.iter()
            .map(|v| {
                v.as_str().map(|s| s.to_string()).ok_or_else(|| {
                    AppError::Validation(format!(
                        "permissionArgs.{} entries must be strings",
                        permission
                    ))
                })
            })
            .collect()
    }

    /// Narrowed typed view of `fs:watch` patterns. Errors if the extension
    /// hasn't declared the permission.
    pub fn fs_watch_patterns(&self, extension_id: &str) -> Result<Vec<String>, AppError> {
        self.string_array_args(extension_id, "fs:watch")
    }

    /// Narrowed typed view of `files:read` patterns. Errors if the extension
    /// hasn't declared the permission.
    pub fn files_read_patterns(&self, extension_id: &str) -> Result<Vec<String>, AppError> {
        self.string_array_args(extension_id, "files:read")
    }
    pub fn secret_refs(
        &self,
        extension_id: &str,
    ) -> Result<Vec<crate::network::secret_refs::SecretRefDecl>, AppError> {
        self.check(&Some(extension_id.into()), "network")?;
        self.check(&Some(extension_id.into()), "network:secrets")?;
        let value = self
            .args_for(extension_id, "network:secrets")
            .ok_or(crate::network::secret_refs::SecretError::InvalidDeclaration)?;
        crate::network::secret_refs::validate_network_secrets_args(&value)
    }

    pub fn lan_policy_manifest(
        &self,
        extension_id: &str,
    ) -> Result<Option<crate::network::lan_policy::LanPolicy>, AppError> {
        let has_lan = self
            .inner
            .lock()
            .map_err(|_| AppError::Lock)?
            .get(extension_id)
            .is_some_and(|permissions| permissions.contains("network:lan"));
        if !has_lan {
            return Ok(None);
        }
        self.check(&Some(extension_id.into()), "network")?;
        let value = self.args_for(extension_id, "network:lan");
        crate::network::lan_policy::LanPolicy::from_manifest(value.as_ref()).map(Some)
    }

    pub fn loopback_policy_manifest(
        &self,
        extension_id: &str,
    ) -> Result<Option<crate::network::loopback_policy::LoopbackPolicy>, AppError> {
        let has_loopback = self
            .inner
            .lock()
            .map_err(|_| AppError::Lock)?
            .get(extension_id)
            .is_some_and(|permissions| permissions.contains("network:loopback"));
        if !has_loopback {
            return Ok(None);
        }
        self.check(&Some(extension_id.into()), "network")?;
        let value = self.args_for(extension_id, "network:loopback");
        crate::network::loopback_policy::LoopbackPolicy::from_manifest(value.as_ref()).map(Some)
    }
}

/// Maps an IPC call type string to the required permission.
/// Returns None if the call type is a core call that doesn't require a permission.
fn get_required_permission(call_type: &str) -> Option<&'static str> {
    match call_type {
        // Clipboard: current clipboard read/write
        "asyar:api:clipboard:readCurrentClipboard" => Some("clipboard:read"),
        "asyar:api:clipboard:readCurrentText" => Some("clipboard:read"),
        "asyar:api:clipboard:writeToClipboard" => Some("clipboard:write"),
        "asyar:api:clipboard:pasteItem" => Some("clipboard:write"),
        "asyar:api:clipboard:pasteMerged" => Some("clipboard:write"),
        "asyar:api:clipboard:copyMerged" => Some("clipboard:write"),
        "asyar:api:clipboard:simulatePaste" => Some("clipboard:write"),
        // Clipboard History: stored history query
        "asyar:api:clipboard:getRecentItems" => Some("clipboard-history:read"),
        "asyar:api:clipboard:searchHistory" => Some("clipboard-history:read"),
        "asyar:api:clipboard:listInitial" => Some("clipboard-history:read"),
        "asyar:api:clipboard:listOlder" => Some("clipboard-history:read"),
        "asyar:api:clipboard:search" => Some("clipboard-history:read"),
        "asyar:api:clipboard:listSourceApps" => Some("clipboard-history:read"),
        "asyar:api:clipboard:getItem" => Some("clipboard-history:read"),
        // Clipboard History: background capture subscription
        "asyar:api:clipboard:subscribeCapture" => Some("clipboard-history:capture"),
        "asyar:api:clipboard:unsubscribeCapture" => Some("clipboard-history:capture"),
        // Clipboard History: deletion and management
        "asyar:api:clipboard:toggleItemFavorite" => Some("clipboard-history:manage"),
        "asyar:api:clipboard:deleteItem" => Some("clipboard-history:manage"),
        "asyar:api:clipboard:clearNonFavorites" => Some("clipboard-history:manage"),
        "asyar:api:clipboard:setItemCustomTitle" => Some("clipboard-history:manage"),
        // Notifications
        "asyar:api:feedback:sendBackground" => Some("notifications:send"),
        "asyar:api:feedback:dismissBackground" => Some("notifications:send"),
        "asyar:api:feedback:announce" => Some("feedback:announce"),
        // Raw Tauri invoke
        "asyar:api:invoke" => Some("shell:spawn"),
        // Network
        "asyar:api:network:fetch" => Some("network"),
        "asyar:api:network:fetchWithSecrets" => Some("network:secrets"),
        "asyar:api:network:sseOpen" => Some("network"),
        "asyar:api:network:sseClose" => Some("network"),
        "asyar:api:network:wsConnect" => Some("network"),
        "asyar:api:network:wsSend" => Some("network"),
        "asyar:api:network:wsClose" => Some("network"),
        "asyar:api:network:listLanDevices" => Some("network:lan"),
        "asyar:api:network:requestLanDevice" => Some("network:lan"),
        "asyar:api:network:requestLanHost" => Some("network:lan"),
        "asyar:api:network:listLoopbackHosts" => Some("network:loopback"),
        "asyar:api:network:requestLoopbackHost" => Some("network:loopback"),
        // Web Preview
        "asyar:api:webPreview:createFromUrl" => Some("network"),
        // Opener
        "asyar:api:opener:open" => Some("shell:open-url"),
        "asyar:api:opener:openPath" => Some("shell:open-path"),
        "asyar:api:opener:reveal" => Some("fs:read"),
        "asyar:api:fs:showInFileManager" => Some("fs:read"),
        "asyar:api:fs:trash" => Some("fs:write"),
        "asyar:api:shell:spawn" => Some("shell:spawn"),
        "asyar:api:shell:list" => Some("shell:spawn"),
        "asyar:api:shell:attach" => Some("shell:spawn"),
        "asyar:api:shell:write-stdin" => Some("shell:spawn"),
        "asyar:api:shell:close-stdin" => Some("shell:spawn"),
        // Entitlement service — requires subscription read permission
        "asyar:api:entitlements:check" => Some("entitlements:read"),
        "asyar:api:entitlements:getAll" => Some("entitlements:read"),
        // Extension storage
        "asyar:api:storage:get" => Some("storage:read"),
        "asyar:api:storage:set" => Some("storage:write"),
        "asyar:api:storage:delete" => Some("storage:write"),
        "asyar:api:storage:getAll" => Some("storage:read"),
        "asyar:api:storage:clear" => Some("storage:write"),
        // Extension cache
        "asyar:api:cache:get" => Some("cache:read"),
        "asyar:api:cache:set" => Some("cache:write"),
        "asyar:api:cache:delete" => Some("cache:write"),
        "asyar:api:cache:clear" => Some("cache:write"),
        // Screen sampling (eyedropper) and OCR capture
        "asyar:api:screen:pickColor" => Some("screen:pick-color"),
        "asyar:api:screen:captureText" => Some("screen:capture"),
        "asyar:api:screen:recognizeImageFile" => Some("screen:capture"),
        // Calculator evaluation
        "asyar:api:calculator:evaluate" => Some("calculator:evaluate"),
        // Selection
        "asyar:api:selection:getSelectedText" => Some("selection:read"),
        "asyar:api:selection:getSelectedFinderItems" => Some("selection:read"),
        // OAuth PKCE for extensions
        "asyar:api:oauth:authorize" => Some("oauth:use"),
        "asyar:api:oauth:revokeToken" => Some("oauth:use"),
        // Inter-extension command invocation
        "asyar:api:interop:launchCommand" => Some("extension:invoke"),
        // Application Service
        "asyar:api:application:getFrontmostApplication" => Some("application:read"),
        "asyar:api:application:syncApplicationIndex" => Some("application:read"),
        "asyar:api:application:listApplications" => Some("application:read"),
        // Window Management
        "asyar:api:window:getWindowBounds" => Some("window:manage"),
        "asyar:api:window:setWindowBounds" => Some("window:manage"),
        "asyar:api:window:setFullscreen" => Some("window:manage"),
        "asyar:api:window:applyPreset" => Some("window:manage"),
        "asyar:api:window:listWindows" => Some("window:manage"),
        "asyar:api:window:focusWindow" => Some("window:manage"),
        "asyar:api:window:closeWindow" => Some("window:manage"),
        // Extension Preferences
        "asyar:api:preferences:getAll" => Some("preferences:read"),
        "asyar:api:preferences:set" => Some("preferences:write"),
        "asyar:api:preferences:reset" => Some("preferences:write"),
        // Power inhibitor
        "asyar:api:power:keepAwake" => Some("power:inhibit"),
        "asyar:api:power:release" => Some("power:inhibit"),
        "asyar:api:power:list" => Some("power:inhibit"),
        // Media control (now-playing + transport)
        "asyar:api:media:getNowPlaying" => Some("media:control"),
        "asyar:api:media:listSessions" => Some("media:control"),
        "asyar:api:media:control" => Some("media:control"),
        // Calendar & reminders (EventKit)
        "asyar:api:calendar:listCalendars" => Some("calendar:read"),
        "asyar:api:calendar:listEvents" => Some("calendar:read"),
        "asyar:api:calendar:createEvent" => Some("calendar:write"),
        "asyar:api:calendar:listReminderLists" => Some("reminders:read"),
        "asyar:api:calendar:listReminders" => Some("reminders:read"),
        "asyar:api:calendar:createReminder" => Some("reminders:write"),
        "asyar:api:calendar:setReminderCompleted" => Some("reminders:write"),
        // Apple Shortcuts (`shortcuts` CLI)
        "asyar:api:shortcuts:list" => Some("shortcuts:read"),
        "asyar:api:shortcuts:run" => Some("shortcuts:run"),
        // Process service (list/kill)
        "asyar:api:process:list" => Some("process:read"),
        "asyar:api:process:kill" => Some("process:kill"),
        // System events (OS sleep/wake/lid/battery push)
        "asyar:api:systemEvents:subscribe" => Some("systemEvents:read"),
        "asyar:api:systemEvents:unsubscribe" => Some("systemEvents:read"),
        // App-presence push events (launched / terminated / frontmost-changed)
        "asyar:api:appEvents:subscribe" => Some("app:frontmost-watch"),
        "asyar:api:appEvents:unsubscribe" => Some("app:frontmost-watch"),
        // Application one-shot query — same permission as the rest of application:*
        "asyar:api:application:isRunning" => Some("application:read"),
        // Persistent one-shot timers (fire even after relaunch).
        "asyar:api:timers:schedule" => Some("timers:schedule"),
        "asyar:api:timers:cancel" => Some("timers:cancel"),
        "asyar:api:timers:list" => Some("timers:list"),
        // Filesystem watcher — patterns are sidecarred in permissionArgs.
        "asyar:api:fsWatcher:create" => Some("fs:watch"),
        "asyar:api:fsWatcher:dispose" => Some("fs:watch"),
        // Snippets — extension contributes shortcodes or reads/manages snippets
        "asyar:api:snippets:registerShortcodes" => Some("snippets:contribute"),
        "asyar:api:snippets:unregisterShortcodes" => Some("snippets:contribute"),
        "asyar:api:snippets:openCreateForm" => Some("snippets:contribute"),
        "asyar:api:snippets:getAll"
        | "asyar:api:snippets:getStatus"
        | "asyar:api:snippets:consumeCreatePrefill"
        | "asyar:api:snippets:subscribeChanged"
        | "asyar:api:snippets:unsubscribeChanged" => Some("snippets:read"),
        "asyar:api:snippets:create"
        | "asyar:api:snippets:update"
        | "asyar:api:snippets:remove"
        | "asyar:api:snippets:togglePin"
        | "asyar:api:snippets:togglePrivate"
        | "asyar:api:snippets:clearAll"
        | "asyar:api:snippets:paste"
        | "asyar:api:snippets:setExpansionEnabled"
        | "asyar:api:snippets:openAccessibilityPreferences" => Some("snippets:manage"),
        // Portals — extension reads or manages saved portals
        "asyar:api:portals:getAll"
        | "asyar:api:portals:getById"
        | "asyar:api:portals:subscribeChanged"
        | "asyar:api:portals:unsubscribeChanged" => Some("portals:read"),
        "asyar:api:portals:create"
        | "asyar:api:portals:update"
        | "asyar:api:portals:remove"
        | "asyar:api:portals:togglePin"
        | "asyar:api:portals:toggleHiddenInRootSearch"
        | "asyar:api:portals:importPortals"
        | "asyar:api:portals:importFromJsonDialog"
        | "asyar:api:portals:open"
        | "asyar:api:portals:execute"
        | "asyar:api:portals:fetchFavicon"
        | "asyar:api:portals:pickPath" => Some("portals:manage"),
        // Raycast import — extension picks, parses, and imports Raycast export files
        "asyar:api:raycastImport:pickExportFile"
        | "asyar:api:raycastImport:parse"
        | "asyar:api:raycastImport:apply" => Some("raycast-import:manage"),
        // Scripts — extension reads or manages watched script directories
        "asyar:api:scripts:getAll"
        | "asyar:api:scripts:listDirectories"
        | "asyar:api:scripts:subscribeChanged"
        | "asyar:api:scripts:unsubscribeChanged" => Some("scripts:read"),
        "asyar:api:scripts:pickDirectory"
        | "asyar:api:scripts:addDirectory"
        | "asyar:api:scripts:removeDirectory"
        | "asyar:api:scripts:rescan"
        | "asyar:api:scripts:makeExecutable"
        | "asyar:api:scripts:run" => Some("scripts:manage"),
        // Usage stats — extension reads local usage stats or triggers manual send
        "asyar:api:usage:getStats" => Some("usage:read"),
        "asyar:api:usage:sendNow" => Some("usage:send"),
        // Extension builder / Developer Tools
        "asyar:api:extBuilder:onScaffoldProgress"
        | "asyar:api:extBuilder:subscribeScaffoldProgress"
        | "asyar:api:extBuilder:unsubscribeScaffoldProgress"
        | "asyar:api:extBuilder:getBuildState"
        | "asyar:api:extBuilder:subscribeBuildState"
        | "asyar:api:extBuilder:unsubscribeBuildState"
        | "asyar:api:extBuilder:listReadyProviders"
        | "asyar:api:extBuilder:listCreatedExtensions"
        | "asyar:api:extBuilder:searchCreatedExtensions"
        | "asyar:api:extBuilder:scanSecrets" => Some("extBuilder:read"),
        "asyar:api:extBuilder:pickDirectory"
        | "asyar:api:extBuilder:scaffold"
        | "asyar:api:extBuilder:startAiBuild"
        | "asyar:api:extBuilder:answerQuestion"
        | "asyar:api:extBuilder:cancelBuild"
        | "asyar:api:extBuilder:resetBuild"
        | "asyar:api:extBuilder:approveRuntimes"
        | "asyar:api:extBuilder:openInEditor"
        | "asyar:api:extBuilder:openTerminal"
        | "asyar:api:extBuilder:publishExtension" => Some("extBuilder:manage"),
        // Browser bridge — tabs (read = list/inspect, write = act/open/search).
        "asyar:api:browser:listTabs" => Some("browser:tabs.read"),
        "asyar:api:browser:getActiveTab" => Some("browser:tabs.read"),
        "asyar:api:browser:listPairedBrowsers" => Some("browser:tabs.read"),
        "asyar:api:browser:getMostRecentActiveBrowser" => Some("browser:tabs.read"),
        "asyar:api:browser:subscribeTabsChanged" => Some("browser:tabs.read"),
        "asyar:api:browser:unsubscribeTabsChanged" => Some("browser:tabs.read"),
        "asyar:api:browser:activateTab" => Some("browser:tabs.write"),
        "asyar:api:browser:closeTab" => Some("browser:tabs.write"),
        "asyar:api:browser:openUrl" => Some("browser:tabs.write"),
        "asyar:api:browser:searchWeb" => Some("browser:tabs.write"),
        // Browser bridge — bookmarks / history (read from disk).
        "asyar:api:browser:listBookmarks" => Some("browser:bookmarks.read"),
        "asyar:api:browser:searchHistory" => Some("browser:history.read"),
        // Browser bridge — page content (read = snapshot/query, write = act).
        "asyar:api:browser:getCurrentPage" => Some("browser:page.read"),
        "asyar:api:browser:queryPage" => Some("browser:page.read"),
        "asyar:api:browser:subscribePageChanged" => Some("browser:page.read"),
        "asyar:api:browser:unsubscribePageChanged" => Some("browser:page.read"),
        "asyar:api:browser:actOnPage" => Some("browser:page.write"),
        // File search — one permission covers both read methods; the local
        // index is read-only, no separate write surface.
        "asyar:api:files:search" => Some("files:search"),
        "asyar:api:files:status" => Some("files:search"),
        // File content read — separate permission from the index search;
        // scope is in permissionArgs.files:read (glob patterns).
        "asyar:api:files:read" => Some("files:read"),
        "asyar:api:files:readRange" => Some("files:read"),
        "asyar:api:files:exists" => Some("files:read"),
        "asyar:api:files:query" => Some("files:read"),
        // Scoped enumeration and thumbnails ride the same permission and
        // the same declared globs: listing in-scope names and rendering an
        // in-scope file as an icon are both strictly less information than
        // the byte read files:read already grants.
        "asyar:api:files:glob" => Some("files:read"),
        "asyar:api:files:globEntries" => Some("files:read"),
        "asyar:api:files:thumbnail" => Some("files:read"),
        "asyar:api:files:icon" => Some("files:read"),
        // OS user directory paths — gated behind files:read so unprivileged
        // extensions cannot fingerprint the user's OS username or layout.
        "asyar:api:environment:getPaths" => Some("files:read"),
        // Notes SDK service — `notes:read` and `notes:write` are safe for
        // third-party extensions (search/read/create/append only); `notes:manage`
        // grants full CRUD, export, and desktop sticky-note control.
        "asyar:api:notes:search"
        | "asyar:api:notes:list"
        | "asyar:api:notes:get"
        | "asyar:api:notes:getAll"
        | "asyar:api:notes:searchFull"
        | "asyar:api:notes:backlinks"
        | "asyar:api:notes:subscribeChanged"
        | "asyar:api:notes:unsubscribeChanged" => Some("notes:read"),
        "asyar:api:notes:create" | "asyar:api:notes:append" => Some("notes:write"),
        "asyar:api:notes:upsert"
        | "asyar:api:notes:update"
        | "asyar:api:notes:remove"
        | "asyar:api:notes:togglePin"
        | "asyar:api:notes:exportMarkdown"
        | "asyar:api:notes:stickyOpen"
        | "asyar:api:notes:stickyClose"
        | "asyar:api:notes:stickyNew"
        | "asyar:api:notes:stickyIsStuck" => Some("notes:manage"),
        // Agent runs — extension-owned Tier 2 run tracking. Previously ungated
        // (fail-open hole): any extension could start/write/cancel runs without
        // declaring anything. Mirrors the JS PERMISSION_MAP's runs:track.
        "asyar:api:runs:start"
        | "asyar:api:runs:write"
        | "asyar:api:runs:done"
        | "asyar:api:runs:fail"
        | "asyar:api:runs:cancel" => Some("runs:track"),
        // Agent tools — registering/listing Tier 2 tools in the agent runtime.
        // Previously ungated (fail-open hole). Mirrors the JS PERMISSION_MAP's
        // tools:register.
        "asyar:api:tools:registerTool"
        | "asyar:api:tools:unregisterTool"
        | "asyar:api:tools:listTools" => Some("tools:register"),
        // Model Context Protocol (MCP) client: discover servers, inspect tools, invoke tools
        "asyar:api:mcp:listServers" | "asyar:api:mcp:listTools" | "asyar:api:mcp:invokeTool" => {
            Some("mcp")
        }
        // AI Model Prompting — Tier 2 extensions prompting configured AI providers / spending tokens.
        "asyar:api:ai:streamChat" | "asyar:api:ai:complete" | "asyar:api:ai:openChat" => Some("ai"),
        "asyar:api:ai:listModels" => Some("ai"),
        // browser:listAvailableBrowsers / isCompanionInstalled are intentionally
        // permission-free (discovery, low blast radius).
        // search:rank is intentionally permission-free: the caller supplies its
        // own already-known items and gets back an ordering — no host data is
        // read, nothing is persisted, no cross-extension exposure.
        // clipboard:stripHtml / clipboard:stripRtf are intentionally
        // permission-free for the same reason: the caller supplies its own
        // markup string and gets back plain text — the host clipboard is
        // never read (that's clipboard:read, gated separately), nothing is
        // persisted, no cross-extension exposure.
        //
        // A `None` here does NOT mean "always allowed" — it only means "not
        // gated". The permission-free calls above are listed explicitly in
        // `is_public_call`; `gate_decision` requires a `None` call to be an
        // enumerated public call, else it is DENIED (fail closed).
        _ => None,
    }
}

// ── Fail-closed gate classification ──────────────────────────────────────────
//
// Every call type an extension can invoke is exactly one of three things:
//   1. gated  — needs a declared manifest permission (`get_required_permission`)
//   2. public — deliberately permission-free (`is_public_call`)
//   3. neither — a bug or a not-yet-classified new API → DENIED by default.
//
// This turns "someone added a privileged API and forgot to gate it" into a
// loud denial in development instead of a silent grant in production.

#[derive(Debug, PartialEq, Eq)]
enum GateDecision {
    /// Permission-free surface — allow without consulting the registry.
    AllowPublic,
    /// Requires the given manifest permission.
    Require(&'static str),
    /// Unrecognized call type — deny by default (fail closed).
    Deny,
}

/// Call types deliberately exposed to extensions WITHOUT any permission:
/// local logging, pure compute, discovery, and UI plumbing that read no host
/// data, persist nothing, and cannot reach another extension's state.
///
/// This is the ONLY permission-free surface. Anything absent from both this
/// list and `get_required_permission` is denied by `gate_decision` (fail
/// closed), so keep it exhaustive: a new permission-free call must be added
/// here explicitly, on purpose.
fn is_public_call(call_type: &str) -> bool {
    matches!(
        call_type,
        // Local logging — never leaves the host, reads no data.
        "asyar:api:log:debug"
            | "asyar:api:log:info"
            | "asyar:api:log:warn"
            | "asyar:api:log:error"
            | "asyar:api:log:custom"
        // UI plumbing for the extension's own surface: result actions, its own
        // view navigation/labels, the search-bar accessory, the status-bar
        // item. All scoped to the calling extension — no host data read,
        // nothing persisted, no cross-extension reach.
            | "asyar:api:actions:registerActionHandler"
            | "asyar:api:actions:registerAction"
            | "asyar:api:actions:unregisterAction"
            | "asyar:api:actions:setContext"
            | "asyar:api:actions:executeAction"
            | "asyar:api:actions:openPrompt"
            | "asyar:api:extensions:navigateToView"
            | "asyar:api:extensions:goBack"
            | "asyar:api:extensions:forwardKeyToActiveView"
            | "asyar:api:extensions:setActiveViewActionLabel"
            | "asyar:api:extensions:setActiveViewSubtitle"
            | "asyar:api:searchBar:set"
            | "asyar:api:searchBar:clear"
            | "asyar:api:searchBar:setQuery"
            | "asyar:api:statusBar:registerItem"
            | "asyar:api:statusBar:unregisterItem"
            | "asyar:api:statusBar:updateItem"
        // Dynamic commands — the extension manages its OWN command surface
        // (registration, metadata, dynamic replacement). Scoped to the caller.
            | "asyar:api:commands:registerCommand"
            | "asyar:api:commands:unregisterCommand"
            | "asyar:api:commands:replaceDynamicCommands"
            | "asyar:api:commands:updateCommandMetadata"
            | "asyar:api:commands:clearCommandsForExtension"
        // Worker<->view shared state + RPC, scoped to the calling extension
        // (state is in INJECTS_EXTENSION_ID) — internal plumbing, no host data
        // read, nothing persisted host-side, no cross-extension reach.
            | "asyar:api:state:get"
            | "asyar:api:state:set"
            | "asyar:api:state:subscribe"
            | "asyar:api:state:unsubscribe"
            | "asyar:api:state:rpcRequest"
            | "asyar:api:state:rpcReply"
            | "asyar:api:state:rpcAbort"
        // Ephemeral, extension-scoped feedback UI — toast / progress / HUD /
        // confirm dialog. Transient, scoped to the caller; nothing persisted.
        // (Notification-like feedback — announce / sendBackground — stays gated.)
            | "asyar:api:feedback:report"
            | "asyar:api:feedback:showProgress"
            | "asyar:api:feedback:updateProgress"
            | "asyar:api:feedback:finishProgress"
            | "asyar:api:feedback:showHUD"
            | "asyar:api:feedback:dismiss"
            | "asyar:api:feedback:confirmAlert"
        // Pure compute — caller supplies its own input, gets a transform back.
            | "asyar:api:search:rank"
            | "asyar:api:clipboard:stripHtml"
            | "asyar:api:clipboard:stripRtf"
        // Discovery — low blast radius, no host data.
            | "asyar:api:browser:listAvailableBrowsers"
            | "asyar:api:browser:isCompanionInstalled"
        // Read-only monitor geometry.
            | "asyar:api:window:getMonitors"
        // Push-subscription plumbing; the pushed payloads are themselves gated
        // at their read sites. TODO(policy): revisit whether these warrant a
        // scoped permission of their own.
            | "asyar:api:applicationIndex:subscribe"
            | "asyar:api:applicationIndex:unsubscribe"
            | "asyar:api:browser:subscribeEvents"
            | "asyar:api:browser:unsubscribeEvents"
        // An extension marking its OWN per-extension onboarding complete
        // (extension_id is host-injected from the trusted iframe attribute,
        // never the payload — see INJECTS_EXTENSION_ID) — scoped to the
        // caller, like state:*/feedback:*.
            | "asyar:api:onboarding:complete"
        // Read-only host environment and locale metadata.
            | "asyar:api:environment:getEnvironment"
        // Web Preview: offline HTML preview is permission-free (Rust enforces
        // `network` when `allowRemoteResources: true`), and revoke is scoped
        // to tokens owned by the calling extension.
            | "asyar:api:webPreview:createFromHtml"
            | "asyar:api:webPreview:revoke"
    )
}

/// Decides how `call_type` is gated. Fail closed: a call in neither
/// `get_required_permission` nor `is_public_call` is denied.
fn gate_decision(call_type: &str) -> GateDecision {
    match get_required_permission(call_type) {
        Some(perm) => GateDecision::Require(perm),
        None if is_public_call(call_type) => GateDecision::AllowPublic,
        None => GateDecision::Deny,
    }
}

/// Result of a permission check, returned to the frontend.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PermissionCheckResult {
    pub allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_permission: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Called by the frontend IPC router to check if an extension is allowed to make a specific call.
/// This is the single enforcement point for extension permissions.
#[tauri::command]
pub fn check_extension_permission(
    extension_id: String,
    call_type: String,
    registry: tauri::State<'_, ExtensionPermissionRegistry>,
) -> PermissionCheckResult {
    let required = match gate_decision(&call_type) {
        // Deliberately permission-free call — allow without the registry.
        GateDecision::AllowPublic => {
            return PermissionCheckResult {
                allowed: true,
                required_permission: None,
                reason: None,
            };
        }
        // Unrecognized call type — fail closed. A call that is neither gated
        // nor on the public allowlist is refused by default, so a new
        // privileged API that nobody classified can never be silently reached.
        GateDecision::Deny => {
            return PermissionCheckResult {
                allowed: false,
                required_permission: None,
                reason: Some(format!(
                    "Call \"{}\" is not a recognized extension API — refusing by default (fail closed).",
                    call_type
                )),
            };
        }
        GateDecision::Require(perm) => perm,
    };

    let reg = match registry.inner.lock() {
        Ok(r) => r,
        Err(_) => {
            return PermissionCheckResult {
                allowed: false,
                required_permission: Some(required.to_string()),
                reason: Some("Internal error: permission registry lock failed".to_string()),
            };
        }
    };

    let permissions = match reg.get(&extension_id) {
        Some(p) => p,
        None => {
            return PermissionCheckResult {
                allowed: false,
                required_permission: Some(required.to_string()),
                reason: Some(format!(
                    "Extension \"{}\" is not registered in the permission registry.",
                    extension_id
                )),
            };
        }
    };

    if permissions.contains(required) {
        PermissionCheckResult {
            allowed: true,
            required_permission: None,
            reason: None,
        }
    } else {
        PermissionCheckResult {
            allowed: false,
            required_permission: Some(required.to_string()),
            reason: Some(format!(
                "Extension \"{}\" called \"{}\" but did not declare permission \"{}\" in its manifest.json",
                extension_id, call_type, required
            )),
        }
    }
}

/// Outcome of a registration attempt, returned to the frontend loader.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRegistrationResult {
    pub registered: bool,
    pub needs_consent: bool,
}

/// Resolves the declared permission set trusted by `register_extension_permissions`.
/// When the extension is already discovered, its manifest on disk is
/// authoritative and the caller-supplied `permissions`/`permission_args` are
/// ignored entirely — this is what stops a compromised caller from forging a
/// larger permission set than the extension's own manifest declares. The
/// caller-supplied values are only trusted when no discovery record exists.
fn resolve_declared_permissions(
    extensions: &HashMap<String, crate::extensions::ExtensionRecord>,
    extension_id: &str,
    caller_permissions: Vec<String>,
    caller_permission_args: Option<serde_json::Map<String, serde_json::Value>>,
) -> (
    bool,
    Vec<String>,
    serde_json::Map<String, serde_json::Value>,
) {
    match extensions.get(extension_id) {
        Some(record) => (
            record.is_built_in,
            record.manifest.permissions.clone().unwrap_or_default(),
            record.manifest.permission_args.clone().unwrap_or_default(),
        ),
        None => (
            false,
            caller_permissions,
            caller_permission_args.unwrap_or_default(),
        ),
    }
}

fn apply_permission_registration<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    registry: &ExtensionPermissionRegistry,
    extension_id: &str,
    registration: Option<(HashSet<String>, HashMap<String, serde_json::Value>)>,
) {
    if let Some((permissions, args)) = registration {
        registry.register(extension_id, permissions, args);
    } else {
        registry.unregister(extension_id);
    }
    crate::network::client_pool::evict_managed_extension(app_handle, extension_id);
}

/// Called by extensionManager.ts when an extension loads. Stores the extension's
/// declared permission strings + their sidecar arguments so sensitive Rust
/// commands can check them.
///
/// Consent backstop: the declared set only enters the registry when a covering
/// consent record exists (see `extensions::consent`). Otherwise any stale
/// entry is cleared and `needs_consent` is reported, so every gated call fails
/// closed until the user accepts. The declared set is resolved from the
/// discovered manifest when the extension is known — the caller-supplied
/// values are only trusted when no discovery record exists.
#[tauri::command]
pub fn register_extension_permissions(
    app_handle: tauri::AppHandle,
    extension_id: String,
    permissions: Vec<String>,
    permission_args: Option<serde_json::Map<String, serde_json::Value>>,
    registry: tauri::State<'_, ExtensionPermissionRegistry>,
    extensions: tauri::State<'_, crate::extensions::ExtensionRegistryState>,
) -> Result<PermissionRegistrationResult, AppError> {
    if extension_id.trim().is_empty() {
        return Err(AppError::Validation(
            "extension_id cannot be empty".to_string(),
        ));
    }

    let (is_built_in, declared_perms, declared_args) = {
        let reg = extensions.extensions.lock().map_err(|_| AppError::Lock)?;
        resolve_declared_permissions(&reg, &extension_id, permissions, permission_args)
    };

    let consent = crate::extensions::consent::get_consent(&app_handle, &extension_id)?;
    let (result, registration) = match crate::extensions::consent::registration_decision(
        is_built_in,
        &declared_perms,
        &declared_args,
        consent.as_ref(),
    ) {
        crate::extensions::consent::RegistrationDecision::Register => {
            let perms: HashSet<String> = declared_perms.into_iter().collect();
            let args: HashMap<String, serde_json::Value> = declared_args.into_iter().collect();
            (
                PermissionRegistrationResult {
                    registered: true,
                    needs_consent: false,
                },
                Some((perms, args)),
            )
        }
        crate::extensions::consent::RegistrationDecision::WithholdNeedsConsent => {
            log::warn!(
                "Withholding permission registration for '{}': declared permissions exceed recorded consent",
                extension_id
            );
            (
                PermissionRegistrationResult {
                    registered: false,
                    needs_consent: true,
                },
                None,
            )
        }
    };
    apply_permission_registration(&app_handle, &registry, &extension_id, registration);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::client_pool::{ClientScope, Route, ScopedHttpClientPool};
    use tauri::Manager;

    fn make_registry() -> ExtensionPermissionRegistry {
        let reg = ExtensionPermissionRegistry::new();
        let mut inner = reg.inner.lock().unwrap();
        inner.insert("org.asyar.test".to_string(), {
            let mut s = HashSet::new();
            s.insert("network".to_string());
            s.insert("clipboard:read".to_string());
            s
        });
        drop(inner);
        reg
    }

    #[test]
    fn test_get_required_permission_known_call() {
        assert_eq!(
            get_required_permission("asyar:api:network:fetch"),
            Some("network")
        );
    }

    #[test]
    fn list_lan_devices_requires_network_lan() {
        assert_eq!(
            get_required_permission("asyar:api:network:listLanDevices"),
            Some("network:lan")
        );
        assert_eq!(
            get_required_permission("asyar:api:network:requestLanDevice"),
            Some("network:lan")
        );
        assert_eq!(
            get_required_permission("asyar:api:network:requestLanHost"),
            Some("network:lan")
        );
    }

    #[test]
    fn web_preview_permissions_gate_url_and_allow_offline_html() {
        assert_eq!(
            get_required_permission("asyar:api:webPreview:createFromUrl"),
            Some("network")
        );
        assert_eq!(
            gate_decision("asyar:api:webPreview:createFromHtml"),
            GateDecision::AllowPublic
        );
        assert_eq!(
            gate_decision("asyar:api:webPreview:revoke"),
            GateDecision::AllowPublic
        );
    }

    #[test]
    fn test_get_required_permission_opener() {
        assert_eq!(
            get_required_permission("asyar:api:opener:open"),
            Some("shell:open-url")
        );
        assert_eq!(
            get_required_permission("asyar:api:opener:openPath"),
            Some("shell:open-path")
        );
        assert_eq!(
            get_required_permission("asyar:api:opener:reveal"),
            Some("fs:read")
        );
    }

    #[test]
    fn test_get_required_permission_unknown_call() {
        assert_eq!(get_required_permission("asyar:api:log:info"), None);
    }

    #[test]
    fn test_get_required_permission_files() {
        assert_eq!(
            get_required_permission("asyar:api:files:search"),
            Some("files:search")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:status"),
            Some("files:search")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:read"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:readRange"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:glob"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:globEntries"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:thumbnail"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:icon"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:exists"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:files:query"),
            Some("files:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:environment:getPaths"),
            Some("files:read")
        );
        assert!(!is_public_call("asyar:api:environment:getPaths"));
    }

    #[test]
    fn test_get_required_permission_notes() {
        assert_eq!(
            get_required_permission("asyar:api:notes:search"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:list"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:get"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:create"),
            Some("notes:write")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:append"),
            Some("notes:write")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:getAll"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:searchFull"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:backlinks"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:subscribeChanged"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:unsubscribeChanged"),
            Some("notes:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:upsert"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:update"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:remove"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:togglePin"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:exportMarkdown"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:stickyOpen"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:stickyClose"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:stickyNew"),
            Some("notes:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:notes:stickyIsStuck"),
            Some("notes:manage")
        );
    }

    #[test]
    fn test_get_required_permission_process() {
        assert_eq!(
            get_required_permission("asyar:api:process:list"),
            Some("process:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:process:kill"),
            Some("process:kill")
        );
    }

    #[test]
    fn test_browser_calls_require_their_permission() {
        // Regression guard: browser IPC commands MUST be gated. If any returns
        // None it defaults to "core call, always allowed" — letting any extension
        // read tabs/bookmarks/history/page content without declaring permission.
        assert_eq!(
            get_required_permission("asyar:api:browser:listTabs"),
            Some("browser:tabs.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:getActiveTab"),
            Some("browser:tabs.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:listPairedBrowsers"),
            Some("browser:tabs.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:getMostRecentActiveBrowser"),
            Some("browser:tabs.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:activateTab"),
            Some("browser:tabs.write")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:closeTab"),
            Some("browser:tabs.write")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:openUrl"),
            Some("browser:tabs.write")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:searchWeb"),
            Some("browser:tabs.write")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:listBookmarks"),
            Some("browser:bookmarks.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:searchHistory"),
            Some("browser:history.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:getCurrentPage"),
            Some("browser:page.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:queryPage"),
            Some("browser:page.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:actOnPage"),
            Some("browser:page.write")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:subscribeTabsChanged"),
            Some("browser:tabs.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:unsubscribeTabsChanged"),
            Some("browser:tabs.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:subscribePageChanged"),
            Some("browser:page.read")
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:unsubscribePageChanged"),
            Some("browser:page.read")
        );
        // Discovery calls are intentionally permission-free (low blast radius).
        assert_eq!(
            get_required_permission("asyar:api:browser:listAvailableBrowsers"),
            None
        );
        assert_eq!(
            get_required_permission("asyar:api:browser:isCompanionInstalled"),
            None
        );
    }

    #[test]
    fn search_rank_is_intentionally_permission_free() {
        // The caller supplies its own already-known items and gets back an
        // ordering — no host data is read, nothing persisted, no
        // cross-extension exposure. See the comment above get_required_permission's
        // fallthrough arm.
        assert_eq!(get_required_permission("asyar:api:search:rank"), None);
    }

    #[test]
    fn clipboard_strip_html_and_strip_rtf_are_intentionally_permission_free() {
        // The caller supplies its own markup string and gets back plain text
        // — the host clipboard is never read, nothing is persisted. See the
        // comment above get_required_permission's fallthrough arm.
        assert_eq!(
            get_required_permission("asyar:api:clipboard:stripHtml"),
            None
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:stripRtf"),
            None
        );
    }

    // ── Fail-closed gate regression tests ────────────────────────────────────

    #[test]
    fn read_current_text_requires_clipboard_read() {
        // Reading the clipboard's text is exactly clipboard:read, same as its
        // sibling readCurrentClipboard. Was ungated (fail-open hole).
        assert_eq!(
            get_required_permission("asyar:api:clipboard:readCurrentText"),
            Some("clipboard:read")
        );
    }

    #[test]
    fn window_apply_preset_requires_window_manage() {
        // applyPreset moves/resizes the focused window, same as its sibling
        // setWindowBounds. Was ungated (fail-open hole).
        assert_eq!(
            get_required_permission("asyar:api:window:applyPreset"),
            Some("window:manage")
        );
    }

    #[test]
    fn runs_calls_require_runs_track() {
        for call in [
            "asyar:api:runs:start",
            "asyar:api:runs:write",
            "asyar:api:runs:done",
            "asyar:api:runs:fail",
            "asyar:api:runs:cancel",
        ] {
            assert_eq!(
                get_required_permission(call),
                Some("runs:track"),
                "{call} must be gated"
            );
        }
    }

    #[test]
    fn tools_calls_require_tools_register() {
        for call in [
            "asyar:api:tools:registerTool",
            "asyar:api:tools:unregisterTool",
            "asyar:api:tools:listTools",
        ] {
            assert_eq!(
                get_required_permission(call),
                Some("tools:register"),
                "{call} must be gated"
            );
        }
    }

    #[test]
    fn gate_decision_denies_unrecognized_call() {
        // The core of the fix: a call type in neither the gated map nor the
        // public allowlist must be DENIED, not silently allowed.
        assert_eq!(
            gate_decision("asyar:api:totally:madeup"),
            GateDecision::Deny
        );
        assert_eq!(
            gate_decision("asyar:api:secrets:exfiltrate"),
            GateDecision::Deny
        );
    }

    #[test]
    fn gate_decision_allows_enumerated_public_calls() {
        for call in [
            "asyar:api:log:info",
            "asyar:api:log:error",
            "asyar:api:search:rank",
            "asyar:api:clipboard:stripHtml",
            "asyar:api:clipboard:stripRtf",
            "asyar:api:browser:listAvailableBrowsers",
            "asyar:api:browser:isCompanionInstalled",
            "asyar:api:actions:registerActionHandler",
            "asyar:api:actions:registerAction",
            "asyar:api:extensions:navigateToView",
            "asyar:api:extensions:goBack",
            "asyar:api:searchBar:set",
            "asyar:api:statusBar:registerItem",
            "asyar:api:commands:replaceDynamicCommands",
            "asyar:api:log:custom",
            "asyar:api:window:getMonitors",
        ] {
            assert_eq!(
                gate_decision(call),
                GateDecision::AllowPublic,
                "{call} should be permission-free"
            );
        }
    }

    #[test]
    fn gate_decision_allows_worker_view_state_rpc() {
        // The state:* family is worker<->view shared-state plumbing, scoped to
        // the calling extension (state is in INJECTS_EXTENSION_ID) — so it is
        // permission-free like actions:* and extensions:navigateToView. Omitting
        // these made the fail-closed gate deny any extension using shared state.
        for call in [
            "asyar:api:state:get",
            "asyar:api:state:set",
            "asyar:api:state:subscribe",
            "asyar:api:state:unsubscribe",
            "asyar:api:state:rpcRequest",
            "asyar:api:state:rpcReply",
            "asyar:api:state:rpcAbort",
        ] {
            assert_eq!(
                gate_decision(call),
                GateDecision::AllowPublic,
                "{call} should be permission-free (worker<->view state, scoped per extension)"
            );
        }
    }

    #[test]
    fn gate_decision_allows_scoped_feedback_and_action_exec() {
        // Ephemeral, extension-scoped feedback UI (toast/progress/HUD/confirm)
        // and the extension triggering its own action are transient and scoped
        // to the caller — permission-free, like statusBar:* and actions:register*.
        // (Notification-like feedback — announce/sendBackground — stays gated.)
        for call in [
            "asyar:api:feedback:report",
            "asyar:api:feedback:showProgress",
            "asyar:api:feedback:updateProgress",
            "asyar:api:feedback:finishProgress",
            "asyar:api:feedback:showHUD",
            "asyar:api:feedback:dismiss",
            "asyar:api:feedback:confirmAlert",
            "asyar:api:actions:executeAction",
        ] {
            assert_eq!(
                gate_decision(call),
                GateDecision::AllowPublic,
                "{call} should be permission-free (ephemeral, extension-scoped UI)"
            );
        }
    }

    #[test]
    fn gate_decision_allows_onboarding_complete() {
        // Tier 2 extensions with an `onboarding.command` in their manifest call
        // `context.proxies.onboarding.complete()` on themselves once their
        // onboarding view finishes. `extension_id` is host-injected from the
        // trusted iframe attribute (INJECTS_EXTENSION_ID), never the payload,
        // so this only ever marks the *calling* extension onboarded — no
        // cross-extension reach, nothing else persisted. Permission-free like
        // state:*/feedback:*. Was left unclassified when the gate went
        // fail-closed (#567), silently denying every extension onboarding flow.
        assert_eq!(
            gate_decision("asyar:api:onboarding:complete"),
            GateDecision::AllowPublic
        );
    }

    #[test]
    fn gate_decision_requires_permission_for_gated_call() {
        for call in [
            "asyar:api:files:read",
            "asyar:api:files:readRange",
            "asyar:api:files:exists",
            "asyar:api:files:glob",
            "asyar:api:files:query",
            "asyar:api:environment:getPaths",
        ] {
            assert_eq!(gate_decision(call), GateDecision::Require("files:read"));
        }
        assert_eq!(
            gate_decision("asyar:api:network:fetch"),
            GateDecision::Require("network")
        );
        assert_eq!(
            gate_decision("asyar:api:clipboard:readCurrentText"),
            GateDecision::Require("clipboard:read")
        );
    }

    #[test]
    fn test_check_allows_registered_permission() {
        let reg = make_registry();
        assert!(reg
            .check(&Some("org.asyar.test".to_string()), "network")
            .is_ok());
    }

    #[test]
    fn test_check_denies_missing_permission() {
        let reg = make_registry();
        assert!(reg
            .check(&Some("org.asyar.test".to_string()), "notifications:send")
            .is_err());
    }

    #[test]
    fn test_check_allows_core_call() {
        let reg = make_registry();
        assert!(reg.check(&None, "network").is_ok());
    }

    #[test]
    fn test_check_denies_unregistered_extension() {
        let reg = make_registry();
        assert!(reg
            .check(&Some("org.asyar.unknown".to_string()), "network")
            .is_err());
    }

    #[test]
    fn test_get_required_permission_clipboard_write() {
        assert_eq!(
            get_required_permission("asyar:api:clipboard:writeToClipboard"),
            Some("clipboard:write")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:pasteItem"),
            Some("clipboard:write")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:simulatePaste"),
            Some("clipboard:write")
        );
    }

    #[test]
    fn test_clipboard_permissions_granularity() {
        // Explicit current clipboard read
        assert_eq!(
            get_required_permission("asyar:api:clipboard:readCurrentClipboard"),
            Some("clipboard:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:readCurrentText"),
            Some("clipboard:read")
        );

        // Stored history queries require clipboard-history:read (not clipboard:read)
        assert_eq!(
            get_required_permission("asyar:api:clipboard:getRecentItems"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:searchHistory"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:listInitial"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:listOlder"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:search"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:listSourceApps"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:getItem"),
            Some("clipboard-history:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:pasteMerged"),
            Some("clipboard:write")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:copyMerged"),
            Some("clipboard:write")
        );
        assert_eq!(
            get_required_permission("asyar:api:screen:recognizeImageFile"),
            Some("screen:capture")
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:openCreateForm"),
            Some("snippets:contribute")
        );
        assert_eq!(get_required_permission("asyar:api:ai:openChat"), Some("ai"));

        // Background capture subscription requires clipboard-history:capture
        assert_eq!(
            get_required_permission("asyar:api:clipboard:subscribeCapture"),
            Some("clipboard-history:capture")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:unsubscribeCapture"),
            Some("clipboard-history:capture")
        );

        // History management requires clipboard-history:manage
        assert_eq!(
            get_required_permission("asyar:api:clipboard:toggleItemFavorite"),
            Some("clipboard-history:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:deleteItem"),
            Some("clipboard-history:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:clearNonFavorites"),
            Some("clipboard-history:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:setItemCustomTitle"),
            Some("clipboard-history:manage")
        );
    }

    #[test]
    fn test_old_clipboard_monitoring_calls_are_denied() {
        // TDD requirement 24: IPC permission tests prove the old global public lifecycle calls are unavailable.
        assert_eq!(
            gate_decision("asyar:api:clipboard:startMonitoring"),
            GateDecision::Deny
        );
        assert_eq!(
            gate_decision("asyar:api:clipboard:stopMonitoring"),
            GateDecision::Deny
        );
        assert!(!is_public_call("asyar:api:clipboard:startMonitoring"));
        assert!(!is_public_call("asyar:api:clipboard:stopMonitoring"));
        assert_eq!(
            get_required_permission("asyar:api:clipboard:startMonitoring"),
            None
        );
        assert_eq!(
            get_required_permission("asyar:api:clipboard:stopMonitoring"),
            None
        );
    }

    #[test]
    fn only_rare_feedback_announcements_require_permission() {
        assert_eq!(
            get_required_permission("asyar:api:feedback:announce"),
            Some("feedback:announce")
        );
        assert_eq!(get_required_permission("asyar:api:feedback:report"), None);
        assert_eq!(
            get_required_permission("asyar:api:feedback:showProgress"),
            None
        );
        assert_eq!(
            get_required_permission("asyar:api:feedback:sendBackground"),
            Some("notifications:send")
        );
        assert_eq!(
            get_required_permission("asyar:api:feedback:dismissBackground"),
            Some("notifications:send")
        );
    }

    #[test]
    fn fs_show_maps_to_fs_read() {
        assert_eq!(
            get_required_permission("asyar:api:fs:showInFileManager"),
            Some("fs:read")
        );
    }

    #[test]
    fn fs_trash_maps_to_fs_write() {
        assert_eq!(
            get_required_permission("asyar:api:fs:trash"),
            Some("fs:write")
        );
    }

    #[test]
    fn test_interop_service_permission() {
        assert_eq!(
            get_required_permission("asyar:api:interop:launchCommand"),
            Some("extension:invoke")
        );
    }

    #[test]
    fn application_canonical_namespace_permissions_mapped() {
        assert_eq!(
            get_required_permission("asyar:api:application:getFrontmostApplication"),
            Some("application:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:application:syncApplicationIndex"),
            Some("application:read")
        );
        assert_eq!(
            get_required_permission("asyar:api:application:listApplications"),
            Some("application:read")
        );
    }

    #[test]
    fn window_manage_permission_mapped() {
        assert_eq!(
            get_required_permission("asyar:api:window:getWindowBounds"),
            Some("window:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:window:setWindowBounds"),
            Some("window:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:window:setFullscreen"),
            Some("window:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:window:listWindows"),
            Some("window:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:window:focusWindow"),
            Some("window:manage")
        );
        assert_eq!(
            get_required_permission("asyar:api:window:closeWindow"),
            Some("window:manage")
        );
    }

    #[test]
    fn preferences_get_all_maps_to_preferences_read() {
        assert_eq!(
            get_required_permission("asyar:api:preferences:getAll"),
            Some("preferences:read")
        );
    }

    #[test]
    fn preferences_set_maps_to_preferences_write() {
        assert_eq!(
            get_required_permission("asyar:api:preferences:set"),
            Some("preferences:write")
        );
    }

    #[test]
    fn preferences_reset_maps_to_preferences_write() {
        assert_eq!(
            get_required_permission("asyar:api:preferences:reset"),
            Some("preferences:write")
        );
    }

    // --- Canonical wire type entries (broker.invoke('shell:spawn')
    //     → broker prepends asyar:api: → wire = asyar:api:shell:spawn)

    #[test]
    fn shell_spawn_wire_type_maps_to_shell_spawn() {
        assert_eq!(
            get_required_permission("asyar:api:shell:spawn"),
            Some("shell:spawn")
        );
    }

    #[test]
    fn shell_list_wire_type_maps_to_shell_spawn() {
        assert_eq!(
            get_required_permission("asyar:api:shell:list"),
            Some("shell:spawn")
        );
    }

    #[test]
    fn shell_attach_wire_type_maps_to_shell_spawn() {
        assert_eq!(
            get_required_permission("asyar:api:shell:attach"),
            Some("shell:spawn")
        );
    }

    #[test]
    fn oauth_authorize_maps_to_oauth_use() {
        assert_eq!(
            get_required_permission("asyar:api:oauth:authorize"),
            Some("oauth:use")
        );
    }

    #[test]
    fn oauth_revoke_token_maps_to_oauth_use() {
        assert_eq!(
            get_required_permission("asyar:api:oauth:revokeToken"),
            Some("oauth:use")
        );
    }

    #[test]
    fn ai_prompting_calls_map_to_ai_permission() {
        assert_eq!(
            get_required_permission("asyar:api:ai:streamChat"),
            Some("ai")
        );
        assert_eq!(get_required_permission("asyar:api:ai:complete"), Some("ai"));
        assert_eq!(
            get_required_permission("asyar:api:ai:listModels"),
            Some("ai")
        );
    }

    #[test]
    fn ai_list_models_is_denied_without_ai_permission_and_allowed_with_it() {
        let reg = ExtensionPermissionRegistry::new();
        {
            let mut inner = reg.inner.lock().unwrap();
            inner.insert("ext.no.ai".to_string(), HashSet::new());
            inner.insert("ext.with.ai".to_string(), HashSet::from(["ai".to_string()]));
        }

        let required = get_required_permission("asyar:api:ai:listModels").unwrap();
        assert!(reg.check(&Some("ext.no.ai".to_string()), required).is_err());
        assert!(reg
            .check(&Some("ext.with.ai".to_string()), required)
            .is_ok());
    }

    #[test]
    fn mcp_calls_map_to_mcp_permission() {
        assert_eq!(
            get_required_permission("asyar:api:mcp:listServers"),
            Some("mcp")
        );
        assert_eq!(
            get_required_permission("asyar:api:mcp:listTools"),
            Some("mcp")
        );
        assert_eq!(
            get_required_permission("asyar:api:mcp:invokeTool"),
            Some("mcp")
        );
    }

    #[test]
    fn entitlements_check_maps_to_entitlements_read() {
        assert_eq!(
            get_required_permission("asyar:api:entitlements:check"),
            Some("entitlements:read")
        );
    }
    #[test]
    fn entitlements_get_all_maps_to_entitlements_read() {
        assert_eq!(
            get_required_permission("asyar:api:entitlements:getAll"),
            Some("entitlements:read")
        );
    }

    /// Proves that the defense-in-depth check in shell_spawn must pass the manifest
    /// permission name ("shell:spawn"), not the IPC wire type, to registry.check().
    #[test]
    fn registry_check_uses_manifest_permission_name_not_ipc_wire_type() {
        let reg = ExtensionPermissionRegistry::new();
        {
            let mut inner = reg.inner.lock().unwrap();
            inner.insert("org.asyar.sdk-playground".to_string(), {
                let mut s = HashSet::new();
                s.insert("shell:spawn".to_string()); // what manifest.json declares
                s
            });
        }
        // Passing the manifest permission name → allowed
        assert!(reg
            .check(&Some("org.asyar.sdk-playground".to_string()), "shell:spawn")
            .is_ok());
        // Passing the IPC wire type → denied (proves shell.rs must NOT use this string)
        assert!(reg
            .check(
                &Some("org.asyar.sdk-playground".to_string()),
                "asyar:api:shell:spawn"
            )
            .is_err());
    }

    #[test]
    fn selection_get_selected_text_maps_to_selection_read() {
        assert_eq!(
            get_required_permission("asyar:api:selection:getSelectedText"),
            Some("selection:read")
        );
    }
    #[test]
    fn selection_get_selected_finder_items_maps_to_selection_read() {
        assert_eq!(
            get_required_permission("asyar:api:selection:getSelectedFinderItems"),
            Some("selection:read")
        );
    }

    #[test]
    fn system_events_subscribe_maps_to_system_events_read() {
        assert_eq!(
            get_required_permission("asyar:api:systemEvents:subscribe"),
            Some("systemEvents:read")
        );
    }
    #[test]
    fn system_events_unsubscribe_maps_to_system_events_read() {
        assert_eq!(
            get_required_permission("asyar:api:systemEvents:unsubscribe"),
            Some("systemEvents:read")
        );
    }

    #[test]
    fn app_events_subscribe_maps_to_frontmost_watch() {
        assert_eq!(
            get_required_permission("asyar:api:appEvents:subscribe"),
            Some("app:frontmost-watch")
        );
    }
    #[test]
    fn app_events_unsubscribe_maps_to_frontmost_watch() {
        assert_eq!(
            get_required_permission("asyar:api:appEvents:unsubscribe"),
            Some("app:frontmost-watch")
        );
    }
    #[test]
    fn application_is_running_maps_to_application_read() {
        assert_eq!(
            get_required_permission("asyar:api:application:isRunning"),
            Some("application:read")
        );
    }

    #[test]
    fn timers_schedule_wire_maps_to_timers_schedule() {
        assert_eq!(
            get_required_permission("asyar:api:timers:schedule"),
            Some("timers:schedule")
        );
    }
    #[test]
    fn timers_cancel_wire_maps_to_timers_cancel() {
        assert_eq!(
            get_required_permission("asyar:api:timers:cancel"),
            Some("timers:cancel")
        );
    }
    #[test]
    fn timers_list_wire_maps_to_timers_list() {
        assert_eq!(
            get_required_permission("asyar:api:timers:list"),
            Some("timers:list")
        );
    }

    // ---- fs:watch wire mappings ----

    #[test]
    fn fs_watcher_create_wire_maps_to_fs_watch() {
        assert_eq!(
            get_required_permission("asyar:api:fsWatcher:create"),
            Some("fs:watch")
        );
    }

    #[test]
    fn fs_watcher_dispose_wire_maps_to_fs_watch() {
        assert_eq!(
            get_required_permission("asyar:api:fsWatcher:dispose"),
            Some("fs:watch")
        );
    }

    // ---- args store ----

    #[test]
    fn args_for_returns_none_when_not_registered() {
        let reg = ExtensionPermissionRegistry::default();
        assert!(reg.args_for("ext.a", "fs:watch").is_none());
    }

    #[test]
    fn args_for_returns_registered_value() {
        let reg = ExtensionPermissionRegistry::default();
        let mut inner_args = HashMap::new();
        inner_args.insert("fs:watch".to_string(), serde_json::json!(["~/foo/**"]));
        reg.register("ext.a", HashSet::from(["fs:watch".to_string()]), inner_args);
        let v = reg.args_for("ext.a", "fs:watch").unwrap();
        assert!(v.is_array());
    }

    #[test]
    fn fs_watch_patterns_returns_registered_strings() {
        let reg = ExtensionPermissionRegistry::default();
        let mut inner_args = HashMap::new();
        inner_args.insert(
            "fs:watch".to_string(),
            serde_json::json!(["~/foo/**", "~/bar/config"]),
        );
        reg.register("ext.a", HashSet::from(["fs:watch".to_string()]), inner_args);
        let patterns = reg.fs_watch_patterns("ext.a").unwrap();
        assert_eq!(
            patterns,
            vec!["~/foo/**".to_string(), "~/bar/config".to_string()]
        );
    }

    #[test]
    fn fs_watch_patterns_errors_when_extension_has_no_args() {
        let reg = ExtensionPermissionRegistry::default();
        reg.register("ext.a", HashSet::new(), HashMap::new());
        assert!(reg.fs_watch_patterns("ext.a").is_err());
    }

    #[test]
    fn fs_watch_patterns_errors_when_extension_not_registered() {
        let reg = ExtensionPermissionRegistry::default();
        assert!(reg.fs_watch_patterns("ext.missing").is_err());
    }

    #[test]
    fn files_read_patterns_returns_registered_strings() {
        let reg = ExtensionPermissionRegistry::default();
        let mut inner_args = HashMap::new();
        inner_args.insert(
            "files:read".to_string(),
            serde_json::json!(["**/steamapps/appmanifest_*.acf"]),
        );
        reg.register(
            "ext.a",
            HashSet::from(["files:read".to_string()]),
            inner_args,
        );
        let patterns = reg.files_read_patterns("ext.a").unwrap();
        assert_eq!(patterns, vec!["**/steamapps/appmanifest_*.acf".to_string()]);
    }

    #[test]
    fn files_read_patterns_errors_when_extension_has_no_args() {
        let reg = ExtensionPermissionRegistry::default();
        reg.register("ext.a", HashSet::new(), HashMap::new());
        assert!(reg.files_read_patterns("ext.a").is_err());
    }

    #[test]
    fn screen_pick_color_maps_to_screen_pick_color() {
        assert_eq!(
            get_required_permission("asyar:api:screen:pickColor"),
            Some("screen:pick-color")
        );
    }

    #[test]
    fn screen_capture_text_maps_to_screen_capture() {
        assert_eq!(
            get_required_permission("asyar:api:screen:captureText"),
            Some("screen:capture")
        );
    }

    #[test]
    fn calculator_evaluate_maps_to_calculator_evaluate() {
        assert_eq!(
            get_required_permission("asyar:api:calculator:evaluate"),
            Some("calculator:evaluate")
        );
    }

    #[test]
    fn snippets_register_requires_contribute_permission() {
        assert_eq!(
            get_required_permission("asyar:api:snippets:registerShortcodes"),
            Some("snippets:contribute"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:unregisterShortcodes"),
            Some("snippets:contribute"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:getAll"),
            Some("snippets:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:getStatus"),
            Some("snippets:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:consumeCreatePrefill"),
            Some("snippets:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:subscribeChanged"),
            Some("snippets:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:unsubscribeChanged"),
            Some("snippets:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:create"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:update"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:remove"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:togglePin"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:togglePrivate"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:clearAll"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:paste"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:setExpansionEnabled"),
            Some("snippets:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:snippets:openAccessibilityPreferences"),
            Some("snippets:manage"),
        );
    }

    #[test]
    fn scripts_permissions_map_correctly() {
        assert_eq!(
            get_required_permission("asyar:api:scripts:getAll"),
            Some("scripts:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:listDirectories"),
            Some("scripts:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:subscribeChanged"),
            Some("scripts:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:unsubscribeChanged"),
            Some("scripts:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:pickDirectory"),
            Some("scripts:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:addDirectory"),
            Some("scripts:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:removeDirectory"),
            Some("scripts:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:rescan"),
            Some("scripts:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:makeExecutable"),
            Some("scripts:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:scripts:run"),
            Some("scripts:manage"),
        );
    }

    #[test]
    fn portals_permissions_map_correctly() {
        assert_eq!(
            get_required_permission("asyar:api:portals:getAll"),
            Some("portals:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:getById"),
            Some("portals:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:subscribeChanged"),
            Some("portals:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:unsubscribeChanged"),
            Some("portals:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:create"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:update"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:remove"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:togglePin"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:toggleHiddenInRootSearch"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:importPortals"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:importFromJsonDialog"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:open"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:execute"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:fetchFavicon"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:portals:pickPath"),
            Some("portals:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:raycastImport:pickExportFile"),
            Some("raycast-import:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:raycastImport:parse"),
            Some("raycast-import:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:raycastImport:apply"),
            Some("raycast-import:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:usage:getStats"),
            Some("usage:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:usage:sendNow"),
            Some("usage:send"),
        );
        assert_eq!(
            get_required_permission("asyar:api:extBuilder:getBuildState"),
            Some("extBuilder:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:extBuilder:listCreatedExtensions"),
            Some("extBuilder:read"),
        );
        assert_eq!(
            get_required_permission("asyar:api:extBuilder:scaffold"),
            Some("extBuilder:manage"),
        );
        assert_eq!(
            get_required_permission("asyar:api:extBuilder:startAiBuild"),
            Some("extBuilder:manage"),
        );
    }

    #[test]
    fn unregister_removes_both_perms_and_args() {
        let reg = ExtensionPermissionRegistry::default();
        let mut inner_args = HashMap::new();
        inner_args.insert("fs:watch".to_string(), serde_json::json!(["~/foo"]));
        reg.register("ext.a", HashSet::from(["fs:watch".to_string()]), inner_args);
        reg.unregister("ext.a");
        assert!(reg.check(&Some("ext.a".to_string()), "fs:watch").is_err());
        assert!(reg.args_for("ext.a", "fs:watch").is_none());
    }

    #[test]
    fn check_allows_none_and_asyar_host() {
        let reg = ExtensionPermissionRegistry::default();
        assert!(reg.check(&None, "notifications:send").is_ok());
        assert!(reg
            .check(&Some("asyar".to_string()), "notifications:send")
            .is_ok());
    }

    // ---- resolve_declared_permissions (register_extension_permissions'
    // forged-input resistance) ----

    fn make_record(
        id: &str,
        is_built_in: bool,
        permissions: Option<Vec<String>>,
    ) -> crate::extensions::ExtensionRecord {
        crate::extensions::ExtensionRecord {
            manifest: crate::extensions::ExtensionManifest {
                resolved_icon: None,
                id: id.to_string(),
                name: id.to_string(),
                version: "1.0.0".to_string(),
                description: String::new(),
                author: None,
                extension_type: None,
                category: None,
                lifecycle: None,
                background: None,
                searchable: None,
                icon: None,
                commands: vec![],
                permissions,
                permission_args: None,
                min_app_version: None,
                asyar_sdk: None,
                platforms: None,
                preferences: None,
                actions: None,
                onboarding: None,
                tools: None,
                runtimes: None,
                walkthrough: None,
                web_search_engines: None,
                web_readers: None,
                ai_providers: None,
                file_search_providers: None,
            },
            enabled: true,
            is_built_in,
            disableable: !is_built_in,
            path: format!("/tmp/{id}"),
            compatibility: crate::extensions::CompatibilityStatus::Unknown,
            first_view_component: None,
        }
    }

    #[test]
    fn register_extension_permissions_ignores_forged_permissions_for_known_extension() {
        let mut extensions = HashMap::new();
        extensions.insert(
            "org.asyar.known".to_string(),
            make_record(
                "org.asyar.known",
                false,
                Some(vec!["clipboard:read".to_string()]),
            ),
        );

        // A compromised caller tries to smuggle a permission its manifest
        // never declared.
        let forged = vec!["shell:spawn".to_string(), "clipboard:read".to_string()];
        let (is_built_in, declared_perms, _declared_args) =
            resolve_declared_permissions(&extensions, "org.asyar.known", forged, None);

        assert!(!is_built_in);
        assert_eq!(declared_perms, vec!["clipboard:read".to_string()]);
    }

    #[test]
    fn resolve_declared_permissions_trusts_caller_when_extension_is_not_discovered() {
        let extensions: HashMap<String, crate::extensions::ExtensionRecord> = HashMap::new();
        let supplied = vec!["network".to_string()];

        let (is_built_in, declared_perms, _declared_args) =
            resolve_declared_permissions(&extensions, "org.asyar.unknown", supplied.clone(), None);

        assert!(!is_built_in);
        assert_eq!(declared_perms, supplied);
    }

    #[test]
    fn replacing_live_network_lan_permissions_evicts_retained_clients() {
        let app = tauri::test::mock_app();
        let pool = ScopedHttpClientPool::new();
        pool.acquire(
            ClientScope::Extension("org.asyar.sonos".into()),
            Route::Pinned,
            "http",
            "speaker.local",
            1400,
            &["192.168.1.20:1400".parse().unwrap()],
        )
        .unwrap();
        app.manage(pool);
        let registry = ExtensionPermissionRegistry::new();

        apply_permission_registration(
            app.handle(),
            &registry,
            "org.asyar.sonos",
            Some((
                HashSet::from(["network".into(), "network:lan".into()]),
                HashMap::from([(
                    "network:lan".into(),
                    serde_json::json!(["speaker.local:1400"]),
                )]),
            )),
        );

        assert!(registry
            .lan_policy_manifest("org.asyar.sonos")
            .unwrap()
            .is_some());
        let pool: tauri::State<'_, ScopedHttpClientPool> = app.state();
        assert_eq!(
            pool.len_for_scope(&ClientScope::Extension("org.asyar.sonos".into())),
            0
        );
    }
}

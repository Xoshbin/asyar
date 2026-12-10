//! Application bootstrap lifecycle orchestrator.
//!
//! Decomposes host setup into discrete, verified lifecycle phases:
//! 0. Legacy application data adoption & migration
//! 1. Pending factory reset
//! 2. Early platform initialization & coordinator attachment
//! 3. System tray setup
//! 4. Diagnostics, crash reporting, IPC bridge, deep links & notification action registry
//! 5. Deep links & notification actions
//! 6. Early local usage recording (managed before windows/webviews mount)
//! 7. Native windows creation, panel/vibrancy setup, placement & geometry
//! 8. Keystore & SQLite DataStore initialization
//! 9. Search state initialization backed by DataStore
//! 10. Core services, registries, and schedulers
//! 11. Background FTS indexers (clipboard & notes) & Notes AI tools
//! 12. Window lifecycle listeners (focus/blur, resign, resize, settings hide, global shortcut)
//! 13. Background daemons, watchers, schedulers, and browser bridge
//! 14. Final platform coordination (mark coordinator ready)

pub mod identity_migration;
pub mod platform;
pub mod search;
pub mod services;
pub mod storage;
pub mod windows;

pub fn init(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // 0. Adopt legacy application data before anything touches storage
    identity_migration::adopt_legacy_data(app.handle());

    // 1. Pending factory reset check
    storage::perform_pending_factory_reset_if_marked(app.handle());

    // 2. Early platform hooks & coordinator attachment
    platform::init_early(app)?;

    // 3. Tray setup
    windows::init_tray(app)?;

    // 4. Diagnostics & crash reporting
    platform::init_diagnostics(app)?;

    // 5. Deep links & notification actions
    platform::init_deeplinks(app)?;

    // 6. Early local usage recording (managed before windows/webviews mount)
    services::init_usage(app)?;

    // 7. Windows creation, vibrancy, placement & geometry seeding
    windows::init_windows(app)?;

    // 8. Keystore & SQLite DataStore initialization
    let data_store = storage::init_storage(app)?;

    // 8b. One-time legacy Tier 1 -> Tier 2 user state migration (shortcuts,
    // search items/frecency, favorites, aliases, and disabled states) before
    // SearchState and AliasState load from SQLite.
    if let Err(e) =
        crate::extensions::tier2_migration::run_legacy_tier2_migration(app.handle(), &data_store)
    {
        log::warn!("[bootstrap] Legacy Tier 2 migration failed: {e}");
    }

    // 9. Search state initialization backed by DataStore
    let search_state = search::init_search(app, data_store.clone())?;

    // 10. Core services, registries, and schedulers
    services::init_services(app, &data_store, search_state)?;

    // 11. Background FTS indexers & Notes tools
    storage::init_fts(app, &data_store)?;

    // 12. Window lifecycle listeners & global shortcut
    windows::init_window_listeners(app.handle())?;

    // 13. Background daemons, watchers, and browser bridge
    services::init_daemons(app)?;

    // 14. Mark launcher coordinator ready
    platform::init_late(app)?;

    Ok(())
}

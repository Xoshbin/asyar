//! Thin Tauri command wrapper for the Raycast importer.
//!
//! All parsing/decryption/translation logic lives in `crate::raycast_import`.

use crate::error::AppError;
use crate::raycast_import::{self, ParseOutcome};
use crate::search_engine::models::SearchableItem;
use crate::search_engine::SearchState;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;

/// Maximum Raycast export file size accepted by `raycast_import_parse` (32 MiB).
const MAX_RAYCAST_EXPORT_BYTES: u64 = 32 * 1024 * 1024;

/// Read a regular file up to `max_bytes`, rejecting special files (e.g. `/dev/zero`)
/// and oversized files before allocating unbounded memory.
fn read_bounded_regular_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, AppError> {
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() {
        return Err(AppError::Other(
            "Raycast export path must point to a regular file".to_string(),
        ));
    }
    if meta.len() > max_bytes {
        return Err(AppError::Other(format!(
            "Raycast export file exceeds maximum supported size ({max_bytes} bytes)"
        )));
    }

    let file = std::fs::File::open(path)?;
    let mut bytes = Vec::with_capacity((meta.len() as usize).min(max_bytes as usize));
    file.take(max_bytes + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max_bytes {
        return Err(AppError::Other(format!(
            "Raycast export file exceeds maximum supported size ({max_bytes} bytes)"
        )));
    }
    Ok(bytes)
}

/// Parse a Raycast export file into a normalized import bundle. App hotkeys
/// are resolved against the current search index so the frontend receives
/// ready-to-register shortcut targets.
#[tauri::command]
pub async fn raycast_import_parse(
    path: String,
    password: Option<String>,
    search_state: tauri::State<'_, Arc<SearchState>>,
) -> Result<ParseOutcome, AppError> {
    let bytes = read_bounded_regular_file(Path::new(&path), MAX_RAYCAST_EXPORT_BYTES)?;
    let mut outcome = raycast_import::parse_export(&bytes, password.as_deref())?;

    if let ParseOutcome::Ok { bundle } = &mut outcome {
        let apps: Vec<_> = search_state
            .items
            .read()
            .map_err(|_| AppError::Lock)?
            .iter()
            .filter_map(|item| match item {
                SearchableItem::Application(app) => Some(app.clone()),
                _ => None,
            })
            .collect();
        raycast_import::resolve_app_targets(bundle, &apps);
    }

    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn read_bounded_regular_file_accepts_small_regular_file() {
        let mut tmp = tempfile::NamedTempFile::new().unwrap();
        tmp.write_all(b"{\"hello\":\"world\"}").unwrap();
        let bytes = read_bounded_regular_file(tmp.path(), 1024).unwrap();
        assert_eq!(bytes, b"{\"hello\":\"world\"}");
    }

    #[test]
    fn read_bounded_regular_file_rejects_oversized_file() {
        let mut tmp = tempfile::NamedTempFile::new().unwrap();
        tmp.write_all(&[b'a'; 128]).unwrap();
        let err = read_bounded_regular_file(tmp.path(), 64).unwrap_err();
        assert!(err.to_string().contains("maximum supported size"));
    }

    #[test]
    fn read_bounded_regular_file_rejects_directories() {
        let dir = tempfile::TempDir::new().unwrap();
        let err = read_bounded_regular_file(dir.path(), 1024).unwrap_err();
        assert!(err.to_string().contains("regular file"));
    }
}

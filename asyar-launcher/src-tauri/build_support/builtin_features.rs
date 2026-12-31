use std::collections::HashSet;
use std::path::Path;

pub fn stage_builtin_features(features_source_dir: &Path, staging_dir: &Path) {
    std::fs::create_dir_all(staging_dir).expect("Failed to create staging directory");

    let mut active_features = HashSet::new();

    // Copy manifests and their assets from each feature only when changed so
    // directory mtimes stay stable across back-to-back Cargo invocations.
    if let Ok(entries) = std::fs::read_dir(features_source_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }

            let feature_name = path.file_name().unwrap().to_str().unwrap();
            let manifest_src = path.join("manifest.json");

            if manifest_src.exists() {
                active_features.insert(feature_name.to_string());
                let target_dir = staging_dir.join(feature_name);
                std::fs::create_dir_all(&target_dir).unwrap_or_else(|_| {
                    panic!("Failed to create staging dir for {}", feature_name)
                });

                let manifest_dest = target_dir.join("manifest.json");
                copy_if_changed(&manifest_src, &manifest_dest);

                let assets_src = path.join("assets");
                let assets_dest = target_dir.join("assets");
                if assets_src.exists() {
                    sync_dir(&assets_src, &assets_dest);
                } else if assets_dest.exists() {
                    let _ = std::fs::remove_dir_all(&assets_dest);
                }

                println!("Staged manifest.json for: {}", feature_name);
            }
        }
    }

    // Prune staged feature directories whose sources were removed.
    if let Ok(entries) = std::fs::read_dir(staging_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !active_features.contains(&name) {
                let path = entry.path();
                if path.is_dir() {
                    let _ = std::fs::remove_dir_all(&path);
                } else {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
}

fn sync_dir(src: &Path, dest: &Path) {
    remove_if_wrong_type(dest, true);
    std::fs::create_dir_all(dest)
        .unwrap_or_else(|e| panic!("Failed to create asset staging dir {:?}: {}", dest, e));

    let mut active_names = HashSet::new();
    for entry in std::fs::read_dir(src)
        .unwrap_or_else(|e| panic!("Failed to read assets dir {:?}: {}", src, e))
    {
        let entry = entry.expect("Failed to read asset entry");
        let name = entry.file_name();
        active_names.insert(name.clone());
        let path = entry.path();
        let target = dest.join(&name);
        if path.is_dir() {
            sync_dir(&path, &target);
        } else {
            copy_if_changed(&path, &target);
        }
    }

    if let Ok(entries) = std::fs::read_dir(dest) {
        for entry in entries.flatten() {
            if !active_names.contains(&entry.file_name()) {
                let path = entry.path();
                if path.is_dir() {
                    let _ = std::fs::remove_dir_all(&path);
                } else {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
}

fn copy_if_changed(src: &Path, dest: &Path) {
    remove_if_wrong_type(dest, false);
    let src_bytes =
        std::fs::read(src).unwrap_or_else(|e| panic!("Failed to read {:?}: {}", src, e));
    let unchanged = std::fs::read(dest)
        .map(|existing| existing == src_bytes)
        .unwrap_or(false);
    if !unchanged {
        std::fs::write(dest, src_bytes)
            .unwrap_or_else(|e| panic!("Failed to write {:?} -> {:?}: {}", src, dest, e));
    }
}

fn remove_if_wrong_type(path: &Path, expect_dir: bool) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if meta.is_dir() != expect_dir {
        if meta.is_dir() {
            std::fs::remove_dir_all(path)
                .unwrap_or_else(|e| panic!("Failed to remove stale dir {:?}: {}", path, e));
        } else {
            std::fs::remove_file(path)
                .unwrap_or_else(|e| panic!("Failed to remove stale file {:?}: {}", path, e));
        }
    }
}

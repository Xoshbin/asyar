use std::path::Path;

/// Header sent to `asyar.org/api/update/...` on Windows so the server returns
/// an installer matching the running installation scope (NSIS per-user vs MSI).
pub const INSTALL_TYPE_HEADER: &str = "X-Install-Type";

/// Filename placed beside `asyar.exe` inside portable Windows ZIP archives.
pub const PORTABLE_MARKER_FILE: &str = "portable.marker";

/// Windows installer flavor of the running binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallScope {
    /// Per-user NSIS installer (`*-setup.exe`, creates `uninstall.exe` beside exe).
    Nsis,
    /// Portable ZIP archive (contains `portable.marker` beside exe).
    Portable,
    /// All-users MSI installer (default fallback when neither marker is present).
    Msi,
}

impl InstallScope {
    /// Wire value sent in the `X-Install-Type` HTTP header.
    pub const fn as_header_value(self) -> &'static str {
        match self {
            Self::Nsis => "nsis",
            Self::Portable => "portable",
            Self::Msi => "msi",
        }
    }
}

/// Pure classifier so all Windows branches are unit-tested on every OS.
pub fn classify_windows_install_scope(
    has_portable_marker: bool,
    has_uninstall_exe: bool,
) -> InstallScope {
    if has_portable_marker {
        InstallScope::Portable
    } else if has_uninstall_exe {
        InstallScope::Nsis
    } else {
        InstallScope::Msi
    }
}

/// Detect the install scope for a binary living inside `exe_dir`.
/// Returns `None` on non-Windows platforms.
pub fn detect_install_scope_in_dir(is_windows: bool, exe_dir: &Path) -> Option<InstallScope> {
    if !is_windows {
        return None;
    }

    let has_portable_marker = exe_dir.join(PORTABLE_MARKER_FILE).is_file();
    let has_uninstall_exe = exe_dir.join("uninstall.exe").is_file();
    Some(classify_windows_install_scope(
        has_portable_marker,
        has_uninstall_exe,
    ))
}

/// Detect the install scope of the currently running executable.
/// Returns `None` on macOS/Linux or if `current_exe()` cannot be resolved.
pub fn current_install_scope() -> Option<InstallScope> {
    if !cfg!(target_os = "windows") {
        return None;
    }

    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    detect_install_scope_in_dir(true, exe_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn portable_marker_takes_precedence() {
        assert_eq!(
            classify_windows_install_scope(true, false),
            InstallScope::Portable
        );
        assert_eq!(
            classify_windows_install_scope(true, true),
            InstallScope::Portable
        );
    }

    #[test]
    fn uninstall_exe_identifies_nsis() {
        assert_eq!(
            classify_windows_install_scope(false, true),
            InstallScope::Nsis
        );
    }

    #[test]
    fn no_markers_defaults_to_msi() {
        assert_eq!(
            classify_windows_install_scope(false, false),
            InstallScope::Msi
        );
    }

    #[test]
    fn header_values_match_server_contract() {
        assert_eq!(InstallScope::Nsis.as_header_value(), "nsis");
        assert_eq!(InstallScope::Msi.as_header_value(), "msi");
        assert_eq!(InstallScope::Portable.as_header_value(), "portable");
    }

    #[test]
    fn non_windows_returns_none() {
        let tmp = TempDir::new().unwrap();
        std::fs::write(tmp.path().join("uninstall.exe"), b"").unwrap();
        assert_eq!(detect_install_scope_in_dir(false, tmp.path()), None);
    }

    #[test]
    fn windows_detects_markers_in_exe_dir() {
        let tmp = TempDir::new().unwrap();
        assert_eq!(
            detect_install_scope_in_dir(true, tmp.path()),
            Some(InstallScope::Msi)
        );

        std::fs::write(tmp.path().join("uninstall.exe"), b"").unwrap();
        assert_eq!(
            detect_install_scope_in_dir(true, tmp.path()),
            Some(InstallScope::Nsis)
        );

        std::fs::write(tmp.path().join(PORTABLE_MARKER_FILE), b"").unwrap();
        assert_eq!(
            detect_install_scope_in_dir(true, tmp.path()),
            Some(InstallScope::Portable)
        );
    }
}

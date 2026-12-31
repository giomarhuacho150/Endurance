//! Native PNG exports keep OS paths (including redirected Windows known
//! folders) as paths. Only the successful destination label goes to the UI.
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tauri::Manager;

pub(crate) fn save_export(app: &tauri::AppHandle, folio: Option<&str>, png: &[u8]) -> io::Result<&'static str> {
    let path = app.path();
    save_first_writable(
        [
            ("downloads", path.download_dir().ok()),
            ("desktop", path.desktop_dir().ok()),
            ("home", path.home_dir().ok()),
        ],
        folio,
        png,
    )
}

fn save_first_writable(
    candidates: [(&'static str, Option<PathBuf>); 3],
    folio: Option<&str>,
    png: &[u8],
) -> io::Result<&'static str> {
    let mut last_error = io::ErrorKind::NotFound.into();
    for (label, dir) in candidates {
        let Some(dir) = dir.filter(|p| p.is_absolute() && p.is_dir()) else { continue };
        match save_png(&dir, folio, png) {
            Ok(_) => return Ok(label),
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

// Never use a player or guild name as a path. A fixed prefix and a bounded
// digit-only suffix rule out device names, separators, trailing dots and spaces.
pub(crate) fn save_png(dir: &Path, folio: Option<&str>, bytes: &[u8]) -> io::Result<PathBuf> {
    let stem = match folio {
        Some(raw) => {
            let digits: String = raw.chars().filter(char::is_ascii_digit).take(12).collect();
            format!("Endurance-END-{}", if digits.is_empty() { "0000" } else { &digits })
        }
        None => format!("Endurance-{}", uuid::Uuid::new_v4()),
    };
    for n in 0..1000 {
        let suffix = if n == 0 { String::new() } else { format!(" ({n})") };
        let path = dir.join(format!("{stem}{suffix}.png"));
        // Keep the result accessible to the Windows shell and OneDrive too.
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            if path.as_os_str().encode_wide().count() >= 260 {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "Ruta de exportación demasiado larga"));
            }
        }
        let mut file = match std::fs::File::create_new(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
        return Ok(path);
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redirected_windows_paths_device_names_collisions_and_missing_folders() {
        let root = std::env::temp_dir().join(format!("José-{}", uuid::Uuid::new_v4()));
        let custom = root.join("OneDrive · Equipo").join("Descargas");
        let desktop = root.join("Escritorio");
        std::fs::create_dir_all(&desktop).unwrap();
        let dirs = || [
            ("downloads", Some(custom.clone())), ("desktop", Some(desktop.clone())),
            ("home", Some(root.clone())),
        ];
        assert_eq!(save_first_writable(dirs(), Some("CON. "), b"a").unwrap(), "desktop");
        assert_eq!(std::fs::read(desktop.join("Endurance-END-0000.png")).unwrap(), b"a");
        std::fs::create_dir_all(&custom).unwrap();
        let dirty = r#"../../CON:<>"|?*\/PRN..0055 . "#;
        assert_eq!(save_first_writable(dirs(), Some(dirty), b"b").unwrap(), "downloads");
        assert_eq!(std::fs::read(custom.join("Endurance-END-0055.png")).unwrap(), b"b");
        assert_eq!(save_png(&custom, Some("NUL0055"), b"c").unwrap(),
            custom.join("Endurance-END-0055 (1).png"));
        let long = save_png(&custom, Some(&"9".repeat(10000)), b"d").unwrap();
        assert_eq!(long.file_name().unwrap(), "Endurance-END-999999999999.png");
        let fallback = [("downloads", Some(long)), ("desktop", None), ("home", Some(root.clone()))];
        assert_eq!(save_first_writable(fallback, None, b"e").unwrap(), "home");
        std::fs::remove_dir_all(root).unwrap();
    }
}

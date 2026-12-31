//! GitHub Releases SemVer update checker and verified installer downloader.
//! Never execute downloaded assets or trust arbitrary URLs supplied by a response:
//! every release and installer URL is reconstructed deterministically against
//! Endurance's official GitHub Releases namespace, and redirects are restricted to
//! GitHub's official release-asset hosts.
use reqwest::{header, redirect, Client, Url};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

const RECENT: &str = "https://api.github.com/repos/giomarhuacho150/Endurance/releases?per_page=10";
const LATEST: &str = "https://api.github.com/repos/giomarhuacho150/Endurance/releases/latest";
const RELEASE_BASE: &str = "https://github.com/giomarhuacho150/Endurance/releases";
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const MAX_INSTALLER_BYTES: u64 = 256 * 1024 * 1024;
pub const UPDATE_PROGRESS_EVENT: &str = "endurance://update-download-progress";

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    size: Option<u64>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    body: Option<String>,
    published_at: Option<String>,
    draft: bool,
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct UpdateCheck {
    pub available: Option<Update>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct UpdateAsset {
    pub name: String,
    pub url: String,
    pub size: Option<u64>,
    pub platform: &'static str,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Update {
    pub version: String,
    pub tag: String,
    pub url: String,
    pub highlights: Vec<String>,
    pub published_at: Option<String>,
    pub asset: Option<UpdateAsset>,
}

#[derive(Serialize, Debug, Clone)]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    pub stage: &'static str,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct UpdateDownloadResult {
    pub filename: String,
    pub folder: &'static str,
    pub bytes: u64,
}

/// Parses a SemVer string with an optional single leading `v`/`V`.
pub fn parse_semver(raw: &str) -> Option<Version> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return None;
    }
    let normalized = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Version::parse(normalized).ok()
}

/// Compares two SemVer versions using official SemVer 2.0.0 precedence
/// (handling prereleases and ignoring build metadata).
pub fn compare_semver(candidate: &str, current: &str) -> Option<Ordering> {
    let cand = parse_semver(candidate)?;
    let curr = parse_semver(current)?;
    Some(cand.cmp_precedence(&curr))
}

fn is_safe_release_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 96
        && !tag.contains("..")
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_'))
}

fn is_safe_asset_name(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 128
        && !trimmed.contains("..")
        && !trimmed.ends_with('.')
        && trimmed.to_ascii_lowercase().starts_with("endurance")
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn arch_score(lower_name: &str, target_arch: &str) -> i32 {
    let is_arm_asset = lower_name.contains("aarch64") || lower_name.contains("arm64");
    let is_x64_asset = lower_name.contains("x86_64")
        || lower_name.contains("amd64")
        || lower_name.contains("_x64")
        || lower_name.contains("-x64");
    let is_universal = lower_name.contains("universal");

    match target_arch {
        "aarch64" => {
            if is_arm_asset {
                4
            } else if is_universal {
                2
            } else if is_x64_asset {
                -50
            } else {
                0
            }
        }
        "x86_64" => {
            if is_x64_asset {
                4
            } else if is_universal {
                2
            } else if is_arm_asset {
                -50
            } else {
                0
            }
        }
        _ => 0,
    }
}

fn select_platform_asset(
    assets: &[ReleaseAsset],
    target_os: &str,
    target_arch: &str,
    tag: &str,
) -> Option<UpdateAsset> {
    let platform = match target_os {
        "windows" => "windows",
        "linux" => "linux",
        "macos" => "macos",
        _ => return None,
    };

    let mut best: Option<(i32, &ReleaseAsset)> = None;
    for asset in assets {
        if !is_safe_asset_name(&asset.name) {
            continue;
        }
        if let Some(size) = asset.size {
            if size == 0 || size > MAX_INSTALLER_BYTES {
                continue;
            }
        }
        let lower = asset.name.to_ascii_lowercase();
        let ext_score = match platform {
            "windows" => {
                if lower.ends_with("-setup.exe") {
                    30
                } else if lower.ends_with(".exe") {
                    24
                } else if lower.ends_with(".msi") {
                    14
                } else {
                    continue;
                }
            }
            "linux" => {
                if lower.ends_with(".appimage") {
                    30
                } else if lower.ends_with(".deb") {
                    16
                } else if lower.ends_with(".rpm") {
                    12
                } else {
                    continue;
                }
            }
            "macos" => {
                if lower.ends_with(".dmg") {
                    30
                } else if lower.ends_with(".app.tar.gz") {
                    14
                } else {
                    continue;
                }
            }
            _ => continue,
        };

        let score = ext_score + arch_score(&lower, target_arch);
        if score <= 0 {
            continue;
        }
        if best.is_none_or(|(best_score, _)| score > best_score) {
            best = Some((score, asset));
        }
    }

    let (_, chosen) = best?;
    Some(UpdateAsset {
        name: chosen.name.clone(),
        url: format!("{RELEASE_BASE}/download/{tag}/{}", chosen.name),
        size: chosen.size,
        platform,
    })
}

fn compare_for_platform(
    data: &[u8],
    current: &str,
    target_os: &str,
    target_arch: &str,
) -> Option<UpdateCheck> {
    let installed = parse_semver(current)?;
    let (version, release) = if data.trim_ascii_start().starts_with(b"[") {
        // GitHub sorts by creation date, not SemVer precedence.
        let releases: Vec<Release> = serde_json::from_slice(data).ok()?;
        releases
            .into_iter()
            .filter(|r| !r.draft && is_safe_release_tag(&r.tag_name))
            .filter_map(|r| Some((parse_semver(&r.tag_name)?, r)))
            .max_by(|a, b| a.0.cmp_precedence(&b.0))?
    } else {
        let release: Release = serde_json::from_slice(data).ok()?;
        let version = parse_semver(&release.tag_name)?;
        if !is_safe_release_tag(&release.tag_name)
            || release.draft
            || release.prerelease
            || !version.pre.is_empty()
        {
            return None;
        }
        (version, release)
    };
    let tag = release.tag_name;
    let available = version.cmp_precedence(&installed).is_gt().then(|| {
        let asset = select_platform_asset(&release.assets, target_os, target_arch, &tag);
        let published_at = release
            .published_at
            .map(|s| {
                s.chars()
                    .filter(|c| !c.is_control())
                    .take(40)
                    .collect::<String>()
            })
            .filter(|s| !s.is_empty());
        Update {
            version: version.to_string(),
            url: format!("{RELEASE_BASE}/tag/{tag}"),
            tag,
            highlights: release
                .body
                .unwrap_or_default()
                .lines()
                .map(|s| s.trim().trim_start_matches(['#', '*', '-', ' ']))
                .filter(|s| !s.is_empty() && !s.starts_with("<!--"))
                .take(8)
                .map(|s| s.chars().filter(|c| !c.is_control()).take(240).collect())
                .collect(),
            published_at,
            asset,
        }
    });
    Some(UpdateCheck { available })
}

#[cfg(test)]
fn compare(data: &[u8], current: &str) -> Option<UpdateCheck> {
    compare_for_platform(data, current, std::env::consts::OS, std::env::consts::ARCH)
}

fn is_allowed_github_download_host(url: &Url) -> bool {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return false;
    }
    matches!(
        url.host_str(),
        Some(
            "github.com"
                | "objects.githubusercontent.com"
                | "release-assets.githubusercontent.com"
                | "github-releases.githubusercontent.com"
        )
    )
}

fn split_installer_stem_ext(filename: &str) -> (&str, &str) {
    let lower = filename.to_ascii_lowercase();
    for compound in [".app.tar.gz", ".tar.gz"] {
        if lower.ends_with(compound) {
            let idx = filename.len() - compound.len();
            return (&filename[..idx], &filename[idx..]);
        }
    }
    match filename.rfind('.') {
        Some(idx) if idx > 0 => (&filename[..idx], &filename[idx..]),
        _ => (filename, ""),
    }
}

fn create_unique_installer_file(dir: &Path, filename: &str) -> io::Result<(PathBuf, String, File)> {
    let (stem, ext) = split_installer_stem_ext(filename);
    for n in 0..100 {
        let candidate_name = if n == 0 {
            filename.to_string()
        } else {
            format!("{stem} ({n}){ext}")
        };
        let path = dir.join(&candidate_name);
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            if path.as_os_str().encode_wide().count() >= 260 {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ruta de descarga demasiado larga",
                ));
            }
        }
        match File::create_new(&path) {
            Ok(file) => return Ok((path, candidate_name, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn pick_download_destination(
    candidates: [(&'static str, Option<PathBuf>); 3],
    filename: &str,
) -> io::Result<(&'static str, PathBuf, String, File)> {
    let mut last_error = io::ErrorKind::NotFound.into();
    for (label, dir) in candidates {
        let Some(dir) = dir.filter(|p| p.is_absolute() && p.is_dir()) else {
            continue;
        };
        match create_unique_installer_file(&dir, filename) {
            Ok((path, final_name, file)) => return Ok((label, path, final_name, file)),
            Err(err) => last_error = err,
        }
    }
    Err(last_error)
}

// None is inconclusive (offline, rate limited, no published release, etc.).
// A successful check with no update is a separate state in Settings.
pub async fn check() -> Option<UpdateCheck> {
    let http = Client::builder()
        .user_agent(concat!("Endurance/", env!("CARGO_PKG_VERSION")))
        .redirect(redirect::Policy::none())
        .timeout(Duration::from_secs(6))
        .build()
        .ok()?;
    let fetch = |url: &'static str| {
        http.get(url)
            .header(header::ACCEPT, "application/vnd.github+json")
            .send()
    };
    let response = if parse_semver(CURRENT)?.pre.as_str().starts_with("beta.") {
        fetch(RECENT).await.ok()?
    } else {
        let latest = fetch(LATEST).await.ok()?;
        if latest.status() == reqwest::StatusCode::NOT_FOUND {
            fetch(RECENT).await.ok()?
        } else {
            latest
        }
    };
    let bytes = super::http::json_bytes(response, 512 * 1024).await.ok()?;
    compare_for_platform(
        &bytes,
        CURRENT,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
}

/// Streams a validated Endurance release installer directly from GitHub Releases into the
/// user's Downloads folder (falling back to Desktop or Home) while emitting progress events.
/// Never executes the downloaded file.
pub async fn download_asset(
    app: &tauri::AppHandle,
    tag: &str,
    asset_name: &str,
) -> Result<UpdateDownloadResult, String> {
    if !is_safe_release_tag(tag) || parse_semver(tag).is_none() {
        return Err("Versión de descarga no válida.".into());
    }
    if !is_safe_asset_name(asset_name) {
        return Err("Archivo de instalador no válido.".into());
    }
    let url = format!("{RELEASE_BASE}/download/{tag}/{asset_name}");
    let parsed_url = Url::parse(&url).map_err(|_| "Enlace de descarga no válido.".to_string())?;
    if !is_allowed_github_download_host(&parsed_url) {
        return Err("Origen de descarga no permitido.".into());
    }

    let policy = redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            attempt.error("Demasiadas redirecciones")
        } else if is_allowed_github_download_host(attempt.url()) {
            attempt.follow()
        } else {
            attempt.error("Redirección bloqueada")
        }
    });

    let http = Client::builder()
        .user_agent(concat!("Endurance/", env!("CARGO_PKG_VERSION")))
        .redirect(policy)
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| "No se pudo iniciar la descarga.".to_string())?;

    let mut response = http
        .get(parsed_url)
        .header(header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .map_err(|_| "No se pudo conectar con GitHub.".to_string())?;

    if !response.status().is_success() {
        return Err("El instalador no está disponible todavía.".into());
    }

    let total = response.content_length();
    if let Some(size) = total {
        if size == 0 || size > MAX_INSTALLER_BYTES {
            return Err("Tamaño de instalador fuera de rango.".into());
        }
    }

    let path_resolver = app.path();
    let (folder, dest_path, final_name, mut file) = pick_download_destination(
        [
            ("downloads", path_resolver.download_dir().ok()),
            ("desktop", path_resolver.desktop_dir().ok()),
            ("home", path_resolver.home_dir().ok()),
        ],
        asset_name,
    )
    .map_err(|_| "No se encontró una carpeta de descargas disponible.".to_string())?;

    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        UpdateDownloadProgress {
            downloaded: 0,
            total,
            percent: Some(0),
            stage: "downloading",
        },
    );

    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    let stream_result: Result<(), String> = async {
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "La descarga se interrumpió.".to_string())?
        {
            downloaded = downloaded
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| "Tamaño de descarga no válido.".to_string())?;
            if downloaded > MAX_INSTALLER_BYTES {
                return Err("El archivo supera el límite permitido.".into());
            }
            file.write_all(&chunk)
                .map_err(|_| "No se pudo guardar el instalador en disco.".to_string())?;
            if last_emit.elapsed() >= Duration::from_millis(90) {
                let percent = total
                    .filter(|&t| t > 0)
                    .map(|t| ((downloaded.saturating_mul(100)) / t).min(99) as u8);
                let _ = app.emit(
                    UPDATE_PROGRESS_EVENT,
                    UpdateDownloadProgress {
                        downloaded,
                        total,
                        percent,
                        stage: "downloading",
                    },
                );
                last_emit = Instant::now();
            }
        }
        if downloaded == 0 {
            return Err("El archivo descargado está vacío.".into());
        }
        file.sync_all()
            .map_err(|_| "No se pudo finalizar el archivo en disco.".to_string())?;
        Ok(())
    }
    .await;

    if let Err(err) = stream_result {
        drop(file);
        let _ = std::fs::remove_file(&dest_path);
        return Err(err);
    }

    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        UpdateDownloadProgress {
            downloaded,
            total: total.or(Some(downloaded)),
            percent: Some(100),
            stage: "done",
        },
    );

    Ok(UpdateDownloadResult {
        filename: final_name,
        folder,
        bytes: downloaded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release_with_assets(tag: &str, assets: serde_json::Value) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "tag_name": tag,
            "draft": false,
            "prerelease": false,
            "published_at": "2026-12-30T14:00:00Z",
            "html_url": "https://example.org",
            "body": "## Cambios\n\n- Uno\n- Dos",
            "assets": assets
        }))
        .unwrap()
    }

    fn release(tag: &str) -> Vec<u8> {
        release_with_assets(tag, serde_json::json!([]))
    }

    #[test]
    fn recent_releases_ignore_drafts_and_compare_beta_numbers() {
        let data = br#"[
            {"tag_name":"v1.0.0","draft":true,"prerelease":false},
            {"tag_name":"nightly","draft":false,"prerelease":true},
            {"tag_name":"v0.9.0-beta.2","draft":false,"prerelease":true},
            {"tag_name":"v0.9.0-beta.10","draft":false,"prerelease":true,
             "assets":[{"name":"Endurance_0.9.0-beta.10_x64-setup.exe"}]}
        ]"#;
        for current in ["0.9.0-beta.2", "0.8.0"] {
            let update = compare_for_platform(data, current, "windows", "x86_64")
                .unwrap()
                .available
                .unwrap();
            assert_eq!(update.version, "0.9.0-beta.10");
            assert!(update
                .asset
                .unwrap()
                .url
                .ends_with("/v0.9.0-beta.10/Endurance_0.9.0-beta.10_x64-setup.exe"));
        }
        assert!(compare(data, "0.9.0-beta.10").unwrap().available.is_none());
        assert!(compare(data, "0.9.0").unwrap().available.is_none());
    }

    #[test]
    fn semver_comparison_handles_patch_major_equal_and_prereleases() {
        assert_eq!(compare_semver("0.9.1", "0.9.0"), Some(Ordering::Greater));
        assert_eq!(compare_semver("v0.9.1", "0.9.0"), Some(Ordering::Greater));
        assert_eq!(compare_semver("1.0.0", "0.9.0"), Some(Ordering::Greater));
        assert_eq!(compare_semver("0.9.0", "0.9.0"), Some(Ordering::Equal));
        assert_eq!(
            compare_semver("v0.9.0+build.4", "0.9.0"),
            Some(Ordering::Equal)
        );
        assert_eq!(compare_semver("0.8.9", "0.9.0"), Some(Ordering::Less));
        assert_eq!(
            compare_semver("0.9.0-beta.1", "0.9.0"),
            Some(Ordering::Less)
        );
        assert_eq!(
            compare_semver("0.9.0", "0.9.0-rc.1"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_semver("0.9.1-rc.1", "0.9.0"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_semver("0.9.0-beta.10", "0.9.0-beta.2"),
            Some(Ordering::Greater)
        );
        assert_eq!(compare_semver("not-a-version", "0.9.0"), None);
    }

    #[test]
    fn compares_precedence_and_only_links_to_endurance() {
        let patch = compare(&release("v0.9.1"), "0.9.0")
            .unwrap()
            .available
            .unwrap();
        assert_eq!(patch.version, "0.9.1");
        assert_eq!(patch.tag, "v0.9.1");
        assert_eq!(
            patch.url,
            "https://github.com/giomarhuacho150/Endurance/releases/tag/v0.9.1"
        );
        assert_eq!(patch.highlights, ["Cambios", "Uno", "Dos"]);

        let major = compare(&release("v1.0.0"), "0.9.0")
            .unwrap()
            .available
            .unwrap();
        assert_eq!(major.version, "1.0.0");

        for tag in ["v0.8.9", "0.9.0", "v0.9.0+build.2"] {
            assert!(compare(&release(tag), "0.9.0").unwrap().available.is_none());
        }
        // Stable release beats installed prerelease of same version.
        assert_eq!(
            compare(&release("v0.9.0"), "0.9.0-beta.1")
                .unwrap()
                .available
                .unwrap()
                .version,
            "0.9.0"
        );
    }

    #[test]
    fn selects_platform_installer_asset_safely() {
        let assets = serde_json::json!([
            { "name": "Endurance_0.9.1_x64-setup.exe", "size": 24_000_000, "browser_download_url": "https://evil.example/x.exe" },
            { "name": "Endurance_0.9.1_amd64.AppImage", "size": 31_000_000 },
            { "name": "Endurance_0.9.1_amd64.deb", "size": 28_000_000 },
            { "name": "Endurance_0.9.1_aarch64.dmg", "size": 26_000_000 },
            { "name": "../Endurance_0.9.1_evil.exe", "size": 1234 },
            { "name": "OtherApp_0.9.1_amd64.AppImage", "size": 1234 }
        ]);
        let body = release_with_assets("v0.9.1", assets);

        let win = compare_for_platform(&body, "0.9.0", "windows", "x86_64")
            .unwrap()
            .available
            .unwrap()
            .asset
            .unwrap();
        assert_eq!(win.name, "Endurance_0.9.1_x64-setup.exe");
        assert_eq!(win.platform, "windows");
        assert_eq!(
            win.url,
            "https://github.com/giomarhuacho150/Endurance/releases/download/v0.9.1/Endurance_0.9.1_x64-setup.exe"
        );

        let linux = compare_for_platform(&body, "0.9.0", "linux", "x86_64")
            .unwrap()
            .available
            .unwrap()
            .asset
            .unwrap();
        assert_eq!(linux.name, "Endurance_0.9.1_amd64.AppImage");
        assert_eq!(linux.platform, "linux");

        let mac = compare_for_platform(&body, "0.9.0", "macos", "aarch64")
            .unwrap()
            .available
            .unwrap()
            .asset
            .unwrap();
        assert_eq!(mac.name, "Endurance_0.9.1_aarch64.dmg");
        assert_eq!(mac.platform, "macos");
    }

    #[test]
    fn restricts_download_redirect_hosts_and_rejects_bad_tags() {
        assert!(is_allowed_github_download_host(
            &Url::parse("https://github.com/giomarhuacho150/Endurance/releases/download/v0.9.1/Endurance.AppImage").unwrap()
        ));
        assert!(is_allowed_github_download_host(
            &Url::parse(
                "https://objects.githubusercontent.com/github-production-release-asset/123"
            )
            .unwrap()
        ));
        assert!(is_allowed_github_download_host(
            &Url::parse("https://release-assets.githubusercontent.com/asset/123").unwrap()
        ));
        assert!(!is_allowed_github_download_host(
            &Url::parse("http://github.com/a").unwrap()
        ));
        assert!(!is_allowed_github_download_host(
            &Url::parse("https://evil.example/Endurance.exe").unwrap()
        ));

        for tag in [
            "v1",
            "vv2.3.4",
            "0.9.1-beta.1",
            "2.0.0-beta.1",
            "1.02.3",
            "2.3.4/../../x",
        ] {
            assert!(compare(&release(tag), CURRENT).is_none());
        }
        for body in [
            "",
            "<html>",
            "{}",
            r#"{"tag_name":"v9.0.0","draft":true,"prerelease":false}"#,
            r#"{"tag_name":"v9.0.0","draft":false,"prerelease":true}"#,
        ] {
            assert!(compare(body.as_bytes(), CURRENT).is_none());
        }
    }
}

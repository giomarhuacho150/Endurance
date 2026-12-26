use serde::{Deserialize, Serialize};

use crate::core::i18n::Language;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AlbionServer {
    #[default]
    Americas,
    Europe,
    Asia,
}

impl AlbionServer {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Americas => "americas",
            Self::Europe => "europe",
            Self::Asia => "asia",
        }
    }

    pub fn from_code(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "europe" | "eu" | "ams" => Self::Europe,
            "asia" | "east" | "sgp" => Self::Asia,
            _ => Self::Americas,
        }
    }

    pub fn aodp_base_url(self) -> &'static str {
        match self {
            Self::Americas => "https://west.albion-online-data.com",
            Self::Europe => "https://europe.albion-online-data.com",
            Self::Asia => "https://east.albion-online-data.com",
        }
    }

    pub fn killboard_base_url(self) -> &'static str {
        match self {
            Self::Americas => "https://gameinfo.albiononline.com/api/gameinfo",
            Self::Europe => "https://gameinfo-ams.albiononline.com/api/gameinfo",
            Self::Asia => "https://gameinfo-sgp.albiononline.com/api/gameinfo",
        }
    }

    pub fn display_name(self, lang: Language) -> &'static str {
        match (self, lang) {
            (Self::Americas, Language::Es) => "América (NA / West)",
            (Self::Americas, Language::En) => "Americas (West)",
            (Self::Europe, Language::Es) => "Europa (EU / Amsterdam)",
            (Self::Europe, Language::En) => "Europe (Amsterdam)",
            (Self::Asia, Language::Es) => "Asia (East / Singapur)",
            (Self::Asia, Language::En) => "Asia (Singapore)",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AppConfig {
    pub language: Language,
    pub active_server: AlbionServer,
    pub active_profile_id: Option<String>,
    pub price_cache_ttl_secs: i64,
    pub cta_min_assists: u32,
    pub dedupe_window_secs: i64,
    /// In-game nickname used for the Home player header (Killboard sync).
    #[serde(default)]
    pub player_name: Option<String>,
    /// Killboard player ID resolved on the last successful sync.
    #[serde(default)]
    pub player_id: Option<String>,
    /// Main-hand item ID of the player's latest known build (sidebar fallback icon).
    #[serde(default)]
    pub player_main_weapon: Option<String>,
    /// Optional local avatar stored as a `data:image/(png|jpeg|webp);base64,...` URL.
    #[serde(default)]
    pub player_avatar: Option<String>,
}

/// Upper bound for the stored avatar data URL (the UI downsizes to 128px first).
pub const MAX_AVATAR_DATA_URL_LEN: usize = 1_500_000;

impl AppConfig {
    /// Normalizes optional player fields and rejects unsupported avatar payloads.
    pub fn sanitized(mut self) -> Result<Self, String> {
        let clean = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        self.player_name = clean(self.player_name);
        self.player_id = clean(self.player_id);
        self.player_main_weapon = clean(self.player_main_weapon);
        self.player_avatar = clean(self.player_avatar);
        if let Some(avatar) = &self.player_avatar {
            let allowed = [
                "data:image/png;base64,",
                "data:image/jpeg;base64,",
                "data:image/webp;base64,",
            ];
            if !allowed.iter().any(|prefix| avatar.starts_with(prefix)) {
                return Err("Formato de imagen no admitido (usa PNG, JPG o WebP)".to_string());
            }
            if avatar.len() > MAX_AVATAR_DATA_URL_LEN {
                return Err("La imagen de perfil es demasiado grande".to_string());
            }
        }
        Ok(self)
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            language: Language::Es,
            active_server: AlbionServer::Americas,
            active_profile_id: None,
            price_cache_ttl_secs: 900,
            cta_min_assists: 5,
            dedupe_window_secs: 5,
            player_name: None,
            player_id: None,
            player_main_weapon: None,
            player_avatar: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_config_json_without_player_fields_still_loads() {
        let legacy = r#"{"language":"es","active_server":"europe","active_profile_id":null,
            "price_cache_ttl_secs":900,"cta_min_assists":5,"dedupe_window_secs":5}"#;
        let cfg: AppConfig = serde_json::from_str(legacy).unwrap();
        assert_eq!(cfg.active_server, AlbionServer::Europe);
        assert_eq!(cfg.player_name, None);
        assert_eq!(cfg.player_avatar, None);
    }

    #[test]
    fn sanitized_rejects_non_image_avatars_and_trims_names() {
        let ok = AppConfig {
            player_name: Some("  Kaelen ".to_string()),
            player_avatar: Some("data:image/webp;base64,AAAA".to_string()),
            ..AppConfig::default()
        }
        .sanitized()
        .unwrap();
        assert_eq!(ok.player_name.as_deref(), Some("Kaelen"));

        let bad = AppConfig {
            player_avatar: Some("data:text/html;base64,PHNjcmlwdD4=".to_string()),
            ..AppConfig::default()
        }
        .sanitized();
        assert!(bad.is_err());

        let blank = AppConfig {
            player_name: Some("   ".to_string()),
            ..AppConfig::default()
        }
        .sanitized()
        .unwrap();
        assert_eq!(blank.player_name, None);
    }
}

use std::collections::BTreeMap;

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
    /// Per-character custom avatars keyed by lowercase character name.
    #[serde(default)]
    pub player_avatars: BTreeMap<String, String>,
}

/// Upper bound for the stored avatar data URL (the UI downsizes to 160px first).
pub const MAX_AVATAR_DATA_URL_LEN: usize = 1_500_000;

fn validate_avatar_data_url(avatar: &str) -> Result<(), String> {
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
    Ok(())
}

pub fn normalize_player_avatar_key(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

impl AppConfig {
    /// Normalizes optional player fields and rejects unsupported avatar payloads.
    pub fn sanitized(mut self) -> Result<Self, String> {
        let clean = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        self.player_name = clean(self.player_name);
        self.player_id = clean(self.player_id);
        self.player_main_weapon = clean(self.player_main_weapon);
        self.player_avatar = clean(self.player_avatar);
        if let Some(avatar) = &self.player_avatar {
            validate_avatar_data_url(avatar)?;
        }

        let mut normalized_map = BTreeMap::new();
        for (raw_name, raw_avatar) in self.player_avatars {
            let key = normalize_player_avatar_key(&raw_name);
            let val = raw_avatar.trim().to_string();
            if key.is_empty() || val.is_empty() {
                continue;
            }
            validate_avatar_data_url(&val)?;
            normalized_map.insert(key, val);
        }

        // Preserve legacy single avatar under the active player's key when migrating.
        if let (Some(name), Some(avatar)) = (&self.player_name, &self.player_avatar) {
            let key = normalize_player_avatar_key(name);
            if !key.is_empty() {
                normalized_map.entry(key).or_insert_with(|| avatar.clone());
            }
        }

        self.player_avatars = normalized_map;

        // Keep legacy `player_avatar` aligned with the active player's scoped entry.
        if let Some(name) = &self.player_name {
            let key = normalize_player_avatar_key(name);
            self.player_avatar = self.player_avatars.get(&key).cloned();
        } else {
            self.player_avatar = None;
        }

        Ok(self)
    }

    /// Switches active character identity while keeping custom avatars strictly scoped per character name.
    pub fn switch_player_avatar_scope(&mut self, next_player_name: &str) {
        if let (Some(prev_name), Some(prev_avatar)) = (&self.player_name, &self.player_avatar) {
            let prev_key = normalize_player_avatar_key(prev_name);
            if !prev_key.is_empty() {
                self.player_avatars
                    .entry(prev_key)
                    .or_insert_with(|| prev_avatar.clone());
            }
        }
        let next_key = normalize_player_avatar_key(next_player_name);
        self.player_avatar = self.player_avatars.get(&next_key).cloned();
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
            player_avatars: BTreeMap::new(),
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

    #[test]
    fn custom_avatars_are_scoped_per_character_name() {
        let mut cfg = AppConfig {
            player_name: Some("Kaelen".to_string()),
            player_avatar: Some("data:image/webp;base64,AAAA".to_string()),
            ..AppConfig::default()
        }
        .sanitized()
        .unwrap();

        assert_eq!(
            cfg.player_avatars.get("kaelen").map(String::as_str),
            Some("data:image/webp;base64,AAAA")
        );

        // Switching to another player must NOT inherit Kaelen's photo
        cfg.switch_player_avatar_scope("ShadowBlade");
        cfg.player_name = Some("ShadowBlade".to_string());
        assert_eq!(cfg.player_avatar, None);

        // Switching back to Kaelen restores Kaelen's photo
        cfg.switch_player_avatar_scope("kaelen");
        cfg.player_name = Some("Kaelen".to_string());
        assert_eq!(
            cfg.player_avatar.as_deref(),
            Some("data:image/webp;base64,AAAA")
        );
    }
}

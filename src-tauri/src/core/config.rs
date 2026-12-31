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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RegionPlayerSession {
    pub player_name: String,
    pub player_id: String,
    #[serde(default)]
    pub player_main_weapon: Option<String>,
}

fn default_live_capture_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct AppConfig {
    pub language: Language,
    pub active_server: AlbionServer,
    pub active_profile_id: Option<String>,
    pub price_cache_ttl_secs: i64,
    pub cta_min_assists: u32,
    pub dedupe_window_secs: i64,
    /// In-game nickname used for the Home player header (synced with active region).
    #[serde(default)]
    pub player_name: Option<String>,
    /// Official Albion player ID resolved on the last successful sync (synced with active region).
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
    /// Per-character circular rank frame ID keyed by lowercase character name.
    #[serde(default)]
    pub player_avatar_frames: BTreeMap<String, String>,
    /// Per-region linked character sessions keyed by server code ("americas", "europe", "asia").
    #[serde(default)]
    pub region_sessions: BTreeMap<String, RegionPlayerSession>,
    /// Whether passive local game-event detection is enabled and auto-starts on launch.
    #[serde(default = "default_live_capture_enabled", alias = "auto_start_capture")]
    pub live_capture_enabled: bool,
    /// Preferred network adapter identifier (`None` = automatic selection).
    #[serde(default)]
    pub capture_adapter: Option<String>,
    /// Opt-in diagnostic event calibration log (OFF by default).
    #[serde(default)]
    pub capture_debug_log: bool,
}

/// Upper bound for the stored avatar data URL (the UI downsizes to 160px first).
pub const MAX_AVATAR_DATA_URL_LEN: usize = 1_500_000;

const BUILTIN_FEMALE_AVATARS: &[&str] = &[
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_04.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_14_CRYSTAL.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_17_CRYSTAL.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_19_CRYSTAL.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_20_CRYSTAL.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_21_CRYSTAL.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_22_SILVER.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_25_CRYSTAL.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_AVALON_INVASION.png",
    "/assets/avatars/female/HUMAN_FEMALE_GVGSEASON_ENERGY_RUSH_CRYSTAL.png",
];

fn is_builtin_albion_avatar(avatar: &str) -> bool {
    if BUILTIN_FEMALE_AVATARS.contains(&avatar) {
        return true;
    }
    let Some(rest) = avatar.strip_prefix("/assets/avatars/avatar-") else {
        return false;
    };
    let Some(num_str) = rest.strip_suffix(".png") else {
        return false;
    };
    if num_str.len() != 2 || !num_str.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    matches!(num_str.parse::<u8>(), Ok(1..=18))
}

fn validate_avatar_data_url(avatar: &str) -> Result<(), String> {
    if is_builtin_albion_avatar(avatar) {
        return Ok(());
    }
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

pub fn is_valid_avatar_frame(frame: &str) -> bool {
    matches!(
        frame,
        "none" | "top1" | "top2" | "top3" | "crystal" | "crucible" | "arena"
    )
}

pub fn normalize_player_avatar_key(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

impl AppConfig {
    /// Disk data may predate the current schema. Recover each field separately,
    /// while keeping validation strict on configuration submitted over IPC.
    pub(crate) fn from_storage(json: &str) -> Self {
        let Ok(serde_json::Value::Object(mut object)) = serde_json::from_str(json) else {
            return Self { live_capture_enabled: false, ..Self::default() };
        };
        let mut cfg = Self::default();
        macro_rules! read_fields {
            ($($field:ident),+) => {
                $(if let Some(value) = object.remove(stringify!($field)) {
                    if let Ok(value) = serde_json::from_value(value) {
                        cfg.$field = value;
                    }
                })+
            };
        }
        cfg.live_capture_enabled = object
            .get("live_capture_enabled")
            .or_else(|| object.get("auto_start_capture"))
            .is_none_or(|value| value.as_bool() == Some(true));
        read_fields!(language, active_server, active_profile_id, price_cache_ttl_secs,
            cta_min_assists, dedupe_window_secs, player_name, player_id, player_main_weapon,
            player_avatar, capture_adapter, capture_debug_log);
        fn entries<T: serde::de::DeserializeOwned>(value: Option<serde_json::Value>) -> BTreeMap<String, T> {
            let Some(serde_json::Value::Object(map)) = value else { return BTreeMap::new() };
            map.into_iter().filter_map(|(key, value)| {
                serde_json::from_value(value).ok().map(|entry| (key, entry))
            }).collect()
        }
        cfg.region_sessions = entries(object.remove("region_sessions"));
        cfg.player_avatars = entries(object.remove("player_avatars"));
        cfg.player_avatar_frames = entries(object.remove("player_avatar_frames"));
        cfg.player_avatar = cfg.player_avatar.filter(|v| validate_avatar_data_url(v.trim()).is_ok());
        cfg.player_avatars.retain(|_, v| validate_avatar_data_url(v.trim()).is_ok());
        cfg.sanitized().unwrap_or_default()
    }

    /// Normalizes optional player fields, per-region sessions, and rejects unsupported avatar payloads.
    pub fn sanitized(mut self) -> Result<Self, String> {
        let clean = |v: Option<String>| v.map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.chars().any(char::is_control));
        let valid_id = |id: &str| id.len() <= 128 && id.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'='));
        let defaults = Self::default();
        if !(0..=86_400).contains(&self.price_cache_ttl_secs) {
            self.price_cache_ttl_secs = defaults.price_cache_ttl_secs;
        }
        if !(0..=86_400).contains(&self.dedupe_window_secs) {
            self.dedupe_window_secs = defaults.dedupe_window_secs;
        }
        if self.cta_min_assists > 10_000 {
            self.cta_min_assists = defaults.cta_min_assists;
        }
        self.active_profile_id = clean(self.active_profile_id);
        self.player_name = clean(self.player_name).filter(|s| s.chars().count() <= 128);
        self.player_id = clean(self.player_id).filter(|id| valid_id(id));
        self.player_main_weapon = clean(self.player_main_weapon);
        self.player_avatar = clean(self.player_avatar);
        self.capture_adapter = clean(self.capture_adapter);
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

        let mut normalized_frames = BTreeMap::new();
        for (raw_name, raw_frame) in self.player_avatar_frames {
            let key = normalize_player_avatar_key(&raw_name);
            let frame = raw_frame.trim().to_ascii_lowercase();
            if key.is_empty() || frame.is_empty() {
                continue;
            }
            if is_valid_avatar_frame(&frame) {
                normalized_frames.insert(key, frame);
            }
        }
        self.player_avatar_frames = normalized_frames;

        // Normalize per-region character sessions.
        let mut normalized_sessions = BTreeMap::new();
        for (raw_region, session) in self.region_sessions {
            let server_key = match raw_region.trim().to_ascii_lowercase().as_str() {
                "americas" | "america" | "na" | "west" => AlbionServer::Americas,
                "europe" | "eu" | "ams" => AlbionServer::Europe,
                "asia" | "east" | "sgp" => AlbionServer::Asia,
                _ => continue,
            }.as_str().to_string();
            let pname = session.player_name.trim().to_string();
            let pid = session.player_id.trim().to_string();
            if pname.is_empty() || pname.chars().count() > 128 || pname.chars().any(char::is_control) || pid.is_empty() || !valid_id(&pid) {
                continue;
            }
            normalized_sessions.insert(
                server_key,
                RegionPlayerSession {
                    player_name: pname,
                    player_id: pid,
                    player_main_weapon: clean(session.player_main_weapon),
                },
            );
        }

        // Migrate legacy single-player config into the active region when upgrading.
        if normalized_sessions.is_empty() {
            if let (Some(pname), Some(pid)) = (&self.player_name, &self.player_id) {
                normalized_sessions.insert(
                    self.active_server.as_str().to_string(),
                    RegionPlayerSession {
                        player_name: pname.clone(),
                        player_id: pid.clone(),
                        player_main_weapon: self.player_main_weapon.clone(),
                    },
                );
            }
        }

        self.region_sessions = normalized_sessions;

        // Keep top-level player fields aligned with the active region's session whenever
        // region sessions exist (or clear them if the active region has no linked character).
        if !self.region_sessions.is_empty() {
            self.sync_active_fields_from_region();
        } else if let Some(name) = &self.player_name {
            let key = normalize_player_avatar_key(name);
            self.player_avatar = self.player_avatars.get(&key).cloned();
        } else {
            self.player_avatar = None;
        }

        Ok(self)
    }

    pub fn active_region_session(&self) -> Option<&RegionPlayerSession> {
        self.region_sessions.get(self.active_server.as_str())
    }

    fn sync_active_fields_from_region(&mut self) {
        if let Some(session) = self.region_sessions.get(self.active_server.as_str()).cloned() {
            self.player_name = Some(session.player_name.clone());
            self.player_id = Some(session.player_id);
            self.player_main_weapon = session.player_main_weapon;
            let key = normalize_player_avatar_key(&session.player_name);
            self.player_avatar = self.player_avatars.get(&key).cloned();
        } else {
            self.player_name = None;
            self.player_id = None;
            self.player_main_weapon = None;
            self.player_avatar = None;
        }
    }

    /// Saves or updates the linked character for a specific region and activates that region.
    pub fn set_region_session(&mut self, server: AlbionServer, session: RegionPlayerSession) {
        self.switch_player_avatar_scope(&session.player_name);
        self.active_server = server;
        self.region_sessions
            .insert(server.as_str().to_string(), session);
        self.sync_active_fields_from_region();
    }

    /// Removes the linked character for a specific region (sign-out for that server only).
    pub fn clear_region_session(&mut self, server: AlbionServer) {
        self.region_sessions.remove(server.as_str());
        if self.active_server == server {
            self.player_name = None;
            self.player_id = None;
            self.player_main_weapon = None;
            self.player_avatar = None;
        }
    }

    /// Switches active region and aligns top-level player fields to that region's session.
    pub fn select_server(&mut self, server: AlbionServer) {
        self.active_server = server;
        self.sync_active_fields_from_region();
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
            player_avatar_frames: BTreeMap::new(),
            region_sessions: BTreeMap::new(),
            live_capture_enabled: true,
            capture_adapter: None,
            capture_debug_log: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_settings_preserve_valid_sessions_and_ignore_bad_fields() {
        let cfg = AppConfig::from_storage(r#"{
            "language":"en","active_server":"europe","price_cache_ttl_secs":-1,
            "player_avatar":"invalid","cta_min_assists":"none","dedupe_window_secs":99999999999,
            "region_sessions":{"europe":{"player_name":" Eva ","player_id":"abc-123"},
                "asia":42,"other":{"player_name":"Bad","player_id":"wrong"}},
            "player_avatars":{"Eva":"/assets/avatars/avatar-02.png","Other":"file:///bad","wrong":0},
            "live_capture_enabled":false
        }"#);
        assert_eq!(cfg.language, Language::En);
        assert_eq!(cfg.player_name.as_deref(), Some("Eva"));
        assert_eq!(cfg.region_sessions.len(), 1);
        assert_eq!(cfg.player_avatars.len(), 1);
        assert_eq!(cfg.price_cache_ttl_secs, 900);
        assert_eq!((cfg.cta_min_assists, cfg.dedupe_window_secs), (5, 5));
        assert!(!cfg.live_capture_enabled);
        assert!(!AppConfig::from_storage("{").live_capture_enabled);
        assert_eq!(AppConfig::from_storage("{}"), AppConfig::default());
        assert!(!AppConfig::from_storage(r#"{"auto_start_capture":false}"#).live_capture_enabled);
        assert!(AppConfig::from_storage(r#"{"auto_start_capture":true}"#).live_capture_enabled);
    }

    #[test]
    fn live_capture_enabled_persists_across_database_reloads() {
        let db = crate::storage::db::Database::open_in_memory().expect("in-memory db");
        let disabled = AppConfig {
            live_capture_enabled: false,
            ..AppConfig::default()
        };
        db.save_app_config(&disabled).expect("save disabled");
        assert!(!db.get_app_config().expect("reload disabled").live_capture_enabled);

        let enabled = AppConfig {
            live_capture_enabled: true,
            ..AppConfig::default()
        };
        db.save_app_config(&enabled).expect("save enabled");
        assert!(db.get_app_config().expect("reload enabled").live_capture_enabled);
    }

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

        let builtin = AppConfig {
            player_name: Some("Kaelen".to_string()),
            player_avatar: Some("/assets/avatars/avatar-07.png".to_string()),
            ..AppConfig::default()
        }
        .sanitized()
        .unwrap();
        assert_eq!(
            builtin.player_avatar.as_deref(),
            Some("/assets/avatars/avatar-07.png")
        );

        let invalid_builtin = AppConfig {
            player_avatar: Some("/assets/avatars/avatar-99.png".to_string()),
            ..AppConfig::default()
        }
        .sanitized();
        assert!(invalid_builtin.is_err());

        let traversal = AppConfig {
            player_avatar: Some("/assets/avatars/../server-americas.jpg".to_string()),
            ..AppConfig::default()
        }
        .sanitized();
        assert!(traversal.is_err());

        for path in BUILTIN_FEMALE_AVATARS {
            let female_cfg = AppConfig {
                player_name: Some("Lyra".to_string()),
                player_avatar: Some((*path).to_string()),
                ..AppConfig::default()
            }
            .sanitized()
            .unwrap();
            assert_eq!(female_cfg.player_avatar.as_deref(), Some(*path));
        }

        let bad_female = AppConfig {
            player_avatar: Some("/assets/avatars/female/../avatar-01.png".to_string()),
            ..AppConfig::default()
        }
        .sanitized();
        assert!(bad_female.is_err());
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

    #[test]
    fn region_sessions_isolate_characters_per_server_and_migrate_legacy() {
        let mut cfg = AppConfig {
            active_server: AlbionServer::Americas,
            player_name: Some("eldrinsilver".to_string()),
            player_id: Some("id-na".to_string()),
            player_main_weapon: Some("T8_2H_CLEAVER_HELL".to_string()),
            ..AppConfig::default()
        }
        .sanitized()
        .unwrap();

        assert_eq!(
            cfg.region_sessions.get("americas").map(|s| s.player_name.as_str()),
            Some("eldrinsilver")
        );
        assert!(!cfg.region_sessions.contains_key("europe"));

        // Switching to Europe with no character linked clears active fields without losing Americas.
        cfg.select_server(AlbionServer::Europe);
        assert_eq!(cfg.player_name, None);
        assert_eq!(cfg.player_id, None);
        assert_eq!(
            cfg.region_sessions.get("americas").map(|s| s.player_name.as_str()),
            Some("eldrinsilver")
        );

        // Linking a Europe character keeps both Americas and Europe stored.
        cfg.set_region_session(
            AlbionServer::Europe,
            RegionPlayerSession {
                player_name: "EuroKnight".to_string(),
                player_id: "id-eu".to_string(),
                player_main_weapon: None,
            },
        );
        assert_eq!(cfg.player_name.as_deref(), Some("EuroKnight"));
        assert_eq!(cfg.region_sessions.len(), 2);

        // Switching back to Americas restores eldrinsilver immediately.
        cfg.select_server(AlbionServer::Americas);
        assert_eq!(cfg.player_name.as_deref(), Some("eldrinsilver"));
        assert_eq!(cfg.player_id.as_deref(), Some("id-na"));

        // Logging out of Americas leaves Europe intact.
        cfg.clear_region_session(AlbionServer::Americas);
        assert_eq!(cfg.player_name, None);
        assert!(!cfg.region_sessions.contains_key("americas"));
        assert_eq!(
            cfg.region_sessions.get("europe").map(|s| s.player_name.as_str()),
            Some("EuroKnight")
        );
    }

    #[test]
    fn sanitizes_avatar_frames_per_profile_and_drops_invalid_values() {
        let mut frames = BTreeMap::new();
        frames.insert(" Kaelen ".to_string(), "Top1".to_string());
        frames.insert("Shadow".to_string(), "none".to_string());
        frames.insert("Hacker".to_string(), "invalid_frame".to_string());
        frames.insert("Mage".to_string(), "crucible".to_string());

        let cfg = AppConfig {
            player_avatar_frames: frames,
            ..AppConfig::default()
        }
        .sanitized()
        .unwrap();

        assert_eq!(
            cfg.player_avatar_frames.get("kaelen").map(String::as_str),
            Some("top1")
        );
        assert_eq!(
            cfg.player_avatar_frames.get("mage").map(String::as_str),
            Some("crucible")
        );
        assert_eq!(cfg.player_avatar_frames.get("shadow").map(String::as_str), Some("none"));
        assert!(!cfg.player_avatar_frames.contains_key("hacker"));
    }
}

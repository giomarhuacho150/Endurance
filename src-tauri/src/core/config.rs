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
        }
    }
}

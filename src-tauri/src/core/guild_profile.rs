use std::collections::{BTreeMap, HashSet};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::core::config::AlbionServer;
use crate::core::i18n::Language;

pub const GUILD_PROFILE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Error)]
pub enum ProfileError {
    #[error("JSON inválido para perfil de gremio: {0}")]
    InvalidJson(#[from] serde_json::Error),
    #[error("Versión de esquema no soportada: {0}")]
    UnsupportedSchemaVersion(u32),
    #[error("El nombre del gremio no puede estar vacío")]
    EmptyGuildName,
    #[error("Porcentaje en puntos básicos fuera de rango (0..=10000): {field}={value}")]
    InvalidBasisPoints { field: &'static str, value: u32 },
    #[error("Valor monetario negativo no permitido en {field}: {value}")]
    NegativeAmount { field: &'static str, value: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ActivityProfile {
    #[default]
    WorldBoss,
    Avalonian,
    Ganking,
    Tracking,
    StaticDungeon,
    Castles,
    #[serde(rename = "zvz", alias = "zv_z")]
    ZvZ,
}

impl ActivityProfile {
    pub fn all() -> &'static [Self] {
        &[
            Self::WorldBoss,
            Self::Avalonian,
            Self::Ganking,
            Self::Tracking,
            Self::StaticDungeon,
            Self::Castles,
            Self::ZvZ,
        ]
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::WorldBoss => "world_boss",
            Self::Avalonian => "avalonian",
            Self::Ganking => "ganking",
            Self::Tracking => "tracking",
            Self::StaticDungeon => "static_dungeon",
            Self::Castles => "castles",
            Self::ZvZ => "zvz",
        }
    }

    pub fn display_name(self, lang: Language) -> &'static str {
        match (self, lang) {
            (Self::WorldBoss, Language::Es) => "World Boss (WB)",
            (Self::WorldBoss, Language::En) => "World Boss (WB)",
            (Self::Avalonian, Language::Es) => "Mazmorra Avaloniana (Ava)",
            (Self::Avalonian, Language::En) => "Avalonian Dungeon (Ava)",
            (Self::Ganking, Language::Es) => "Gankeo",
            (Self::Ganking, Language::En) => "Ganking",
            (Self::Tracking, Language::Es) => "Rastreo",
            (Self::Tracking, Language::En) => "Tracking",
            (Self::StaticDungeon, Language::Es) => "Estática",
            (Self::StaticDungeon, Language::En) => "Static Dungeon",
            (Self::Castles, Language::Es) => "Castillos / Puestos avanzados / Roaming",
            (Self::Castles, Language::En) => "Castles / Outposts / Roaming",
            (Self::ZvZ, Language::Es) => "ZvZ / CTA",
            (Self::ZvZ, Language::En) => "ZvZ / CTA",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FineDestination {
    #[default]
    GuildFund,
    RedistributeToParty,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ActivityPreset {
    pub activity: ActivityProfile,
    pub guild_tax_bps: u32,
    pub tab_discount_bps: u32,
    pub default_scout_fixed_pay: i64,
    pub caller_weight_bps: u32,
    pub fine_destination: FineDestination,
}

impl ActivityPreset {
    pub fn default_for(activity: ActivityProfile) -> Self {
        match activity {
            ActivityProfile::WorldBoss => Self {
                activity,
                guild_tax_bps: 1000,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 12_000,
                fine_destination: FineDestination::GuildFund,
            },
            ActivityProfile::Avalonian => Self {
                activity,
                guild_tax_bps: 1000,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 11_000,
                fine_destination: FineDestination::GuildFund,
            },
            ActivityProfile::Ganking => Self {
                activity,
                guild_tax_bps: 500,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 10_000,
                fine_destination: FineDestination::RedistributeToParty,
            },
            ActivityProfile::Tracking => Self {
                activity,
                guild_tax_bps: 500,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 10_000,
                fine_destination: FineDestination::RedistributeToParty,
            },
            ActivityProfile::StaticDungeon => Self {
                activity,
                guild_tax_bps: 1000,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 10_000,
                fine_destination: FineDestination::GuildFund,
            },
            ActivityProfile::Castles => Self {
                activity,
                guild_tax_bps: 0,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 10_000,
                fine_destination: FineDestination::GuildFund,
            },
            ActivityProfile::ZvZ => Self {
                activity,
                guild_tax_bps: 1500,
                tab_discount_bps: 2000,
                default_scout_fixed_pay: 0,
                caller_weight_bps: 10_000,
                fine_destination: FineDestination::GuildFund,
            },
        }
    }

    pub fn all_defaults() -> Vec<Self> {
        ActivityProfile::all()
            .iter()
            .copied()
            .map(Self::default_for)
            .collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GuildEconomyRules {
    pub default_activity: ActivityProfile,
    pub default_guild_tax_bps: u32,
    pub tab_discount_bps: u32,
    pub default_scout_fixed_pay: i64,
    pub default_fine_destination: FineDestination,
    pub presets: Vec<ActivityPreset>,
}

impl Default for GuildEconomyRules {
    fn default() -> Self {
        Self {
            default_activity: ActivityProfile::WorldBoss,
            default_guild_tax_bps: 1000,
            tab_discount_bps: 2000,
            default_scout_fixed_pay: 0,
            default_fine_destination: FineDestination::GuildFund,
            presets: ActivityPreset::all_defaults(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegearRules {
    pub cta_min_assists: u32,
    pub min_item_power: u32,
    pub role_allowances: BTreeMap<String, i64>,
}

impl Default for RegearRules {
    fn default() -> Self {
        let mut role_allowances = BTreeMap::new();
        role_allowances.insert("tank".to_string(), 1_200_000);
        role_allowances.insert("healer".to_string(), 1_000_000);
        role_allowances.insert("support".to_string(), 1_100_000);
        role_allowances.insert("melee_dps".to_string(), 900_000);
        role_allowances.insert("ranged_dps".to_string(), 900_000);
        role_allowances.insert("battlemount".to_string(), 5_000_000);
        role_allowances.insert("unknown".to_string(), 0);
        Self {
            cta_min_assists: 5,
            min_item_power: 1300,
            role_allowances,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GuildProfile {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub guild_id: Option<String>,
    pub alliance_tag: Option<String>,
    pub server: AlbionServer,
    pub language: Language,
    pub economy: GuildEconomyRules,
    pub regear: RegearRules,
    #[serde(default)]
    pub members: Vec<String>,
    pub updated_at: String,
}

fn default_schema_version() -> u32 {
    GUILD_PROFILE_SCHEMA_VERSION
}

impl GuildProfile {
    pub fn default_profile() -> Self {
        Self {
            schema_version: GUILD_PROFILE_SCHEMA_VERSION,
            id: "default-guild".to_string(),
            name: "Pandora Guild".to_string(),
            guild_id: None,
            alliance_tag: None,
            server: AlbionServer::Americas,
            language: Language::Es,
            economy: GuildEconomyRules::default(),
            regear: RegearRules::default(),
            members: Vec::new(),
            updated_at: Utc::now().to_rfc3339(),
        }
    }

    pub fn validate(&self) -> Result<(), ProfileError> {
        if self.schema_version == 0 || self.schema_version > GUILD_PROFILE_SCHEMA_VERSION {
            return Err(ProfileError::UnsupportedSchemaVersion(self.schema_version));
        }
        if self.name.trim().is_empty() {
            return Err(ProfileError::EmptyGuildName);
        }
        if self.economy.default_guild_tax_bps > 10_000 {
            return Err(ProfileError::InvalidBasisPoints {
                field: "default_guild_tax_bps",
                value: self.economy.default_guild_tax_bps,
            });
        }
        if self.economy.tab_discount_bps > 10_000 {
            return Err(ProfileError::InvalidBasisPoints {
                field: "tab_discount_bps",
                value: self.economy.tab_discount_bps,
            });
        }
        if self.economy.default_scout_fixed_pay < 0 {
            return Err(ProfileError::NegativeAmount {
                field: "default_scout_fixed_pay",
                value: self.economy.default_scout_fixed_pay,
            });
        }
        for preset in &self.economy.presets {
            if preset.guild_tax_bps > 10_000 {
                return Err(ProfileError::InvalidBasisPoints {
                    field: "preset.guild_tax_bps",
                    value: preset.guild_tax_bps,
                });
            }
            if preset.tab_discount_bps > 10_000 {
                return Err(ProfileError::InvalidBasisPoints {
                    field: "preset.tab_discount_bps",
                    value: preset.tab_discount_bps,
                });
            }
            if preset.default_scout_fixed_pay < 0 {
                return Err(ProfileError::NegativeAmount {
                    field: "preset.default_scout_fixed_pay",
                    value: preset.default_scout_fixed_pay,
                });
            }
        }
        for amount in self.regear.role_allowances.values() {
            if *amount < 0 {
                return Err(ProfileError::NegativeAmount {
                    field: "regear.role_allowances",
                    value: *amount,
                });
            }
        }
        Ok(())
    }

    pub fn normalize(&mut self) {
        self.name = self.name.trim().to_string();
        if self.id.trim().is_empty() {
            self.id = Uuid::new_v4().to_string();
        }
        self.guild_id = self
            .guild_id
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToOwned::to_owned);
        self.alliance_tag = self
            .alliance_tag
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToOwned::to_owned);

        let mut seen = HashSet::new();
        let mut clean_members = Vec::with_capacity(self.members.len());
        for member in &self.members {
            let trimmed = member.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_ascii_lowercase()) {
                clean_members.push(trimmed.to_string());
            }
        }
        self.members = clean_members;

        if self.economy.presets.is_empty() {
            self.economy.presets = ActivityPreset::all_defaults();
        }
        self.updated_at = Utc::now().to_rfc3339();
    }

    pub fn export_json(&self) -> Result<String, ProfileError> {
        self.validate()?;
        Ok(serde_json::to_string_pretty(self)?)
    }

    pub fn import_json(raw: &str) -> Result<Self, ProfileError> {
        let mut profile: Self = serde_json::from_str(raw)?;
        profile.normalize();
        profile.validate()?;
        Ok(profile)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_profile_json_export_import() {
        let mut profile = GuildProfile::default_profile();
        profile.name = "Iron Vanguard".to_string();
        profile.server = AlbionServer::Europe;
        profile.members = vec![
            "Alice".to_string(),
            "alice".to_string(),
            " Bob ".to_string(),
        ];
        profile.normalize();
        let json = profile.export_json().expect("export should succeed");
        let imported = GuildProfile::import_json(&json).expect("import should succeed");
        assert_eq!(imported.name, "Iron Vanguard");
        assert_eq!(imported.server, AlbionServer::Europe);
        assert_eq!(imported.members, vec!["Alice", "Bob"]);
    }

    #[test]
    fn rejects_invalid_tax_bps() {
        let mut profile = GuildProfile::default_profile();
        profile.economy.default_guild_tax_bps = 15_000;
        let err = profile.validate().unwrap_err();
        assert!(matches!(err, ProfileError::InvalidBasisPoints { .. }));
    }
}

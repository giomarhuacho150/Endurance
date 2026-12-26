use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use chrono::{DateTime, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::core::config::AlbionServer;
use crate::economy::chest_parser::normalize_key;
use crate::storage::db::{Database, RegearReviewRecord, StorageError};

#[derive(Debug, Error)]
pub enum KillboardError {
    #[error("Error HTTP consultando Killboard de Albion: {0}")]
    Http(#[from] reqwest::Error),
    #[error("La Killboard de Albion devolvió HTTP {0}")]
    HttpStatus(u16),
    #[error("Error de almacenamiento local: {0}")]
    Storage(#[from] StorageError),
    #[error("Error parseando JSON de Killboard: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Fecha UTC inválida: {0}")]
    InvalidUtcTimestamp(String),
    #[error("Selecciona primero un gremio válido en la Killboard para obtener su Guild ID")]
    MissingGuildFilter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegearRole {
    Tank,
    Healer,
    Support,
    MeleeDps,
    RangedDps,
    Battlemount,
    Unknown,
}

impl RegearRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tank => "tank",
            Self::Healer => "healer",
            Self::Support => "support",
            Self::MeleeDps => "melee_dps",
            Self::RangedDps => "ranged_dps",
            Self::Battlemount => "battlemount",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuildSearchHit {
    pub id: String,
    pub name: String,
    pub alliance_name: Option<String>,
    pub kill_fame: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EquipmentSlot {
    #[serde(rename = "Type")]
    pub item_type: String,
    #[serde(rename = "Quality", default)]
    pub quality: u8,
    #[serde(rename = "Count", default)]
    pub count: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KillboardEquipment {
    #[serde(rename = "MainHand")]
    pub main_hand: Option<EquipmentSlot>,
    #[serde(rename = "OffHand")]
    pub off_hand: Option<EquipmentSlot>,
    #[serde(rename = "Head")]
    pub head: Option<EquipmentSlot>,
    #[serde(rename = "Armor")]
    pub armor: Option<EquipmentSlot>,
    #[serde(rename = "Shoes")]
    pub shoes: Option<EquipmentSlot>,
    #[serde(rename = "Cape")]
    pub cape: Option<EquipmentSlot>,
    #[serde(rename = "Bag")]
    pub bag: Option<EquipmentSlot>,
    #[serde(rename = "Mount")]
    pub mount: Option<EquipmentSlot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KillboardActor {
    #[serde(rename = "Id", default)]
    pub id: String,
    #[serde(rename = "Name", default)]
    pub name: String,
    #[serde(rename = "GuildId", default)]
    pub guild_id: String,
    #[serde(rename = "GuildName", default)]
    pub guild_name: String,
    #[serde(rename = "AllianceName", default)]
    pub alliance_name: String,
    #[serde(rename = "AverageItemPower", default)]
    pub average_item_power: f64,
    #[serde(rename = "Equipment", default)]
    pub equipment: KillboardEquipment,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillboardEventRaw {
    #[serde(rename = "EventId")]
    pub event_id: i64,
    #[serde(rename = "TimeStamp")]
    pub timestamp: String,
    #[serde(rename = "BattleId", default)]
    pub battle_id: i64,
    #[serde(rename = "numberOfParticipants", default)]
    pub number_of_participants: u32,
    #[serde(rename = "groupMemberCount", default)]
    pub group_member_count: u32,
    #[serde(rename = "Killer", default)]
    pub killer: KillboardActor,
    #[serde(rename = "Victim", default)]
    pub victim: KillboardActor,
    #[serde(rename = "Participants", default)]
    pub participants: Vec<KillboardActor>,
}

#[derive(Debug, Clone, Deserialize)]
struct SearchApiResponse {
    #[serde(default)]
    guilds: Vec<SearchGuildRaw>,
}

#[derive(Debug, Clone, Deserialize)]
struct SearchGuildRaw {
    #[serde(rename = "Id")]
    id: String,
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "AllianceName")]
    alliance_name: Option<String>,
    #[serde(rename = "KillFame", default)]
    kill_fame: i64,
}

#[derive(Debug, Clone, Deserialize)]
struct GuildMemberRaw {
    #[serde(rename = "Name")]
    name: String,
}

#[derive(Debug, Clone, Deserialize)]
struct BattleRaw {
    id: i64,
    #[serde(rename = "startTime", default)]
    start_time: String,
    #[serde(rename = "endTime", default)]
    end_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegearFetchResponse {
    pub reviews: Vec<RegearReviewRecord>,
    pub fetched_events: usize,
    pub matched_deaths: usize,
    pub warning: Option<String>,
}

/// Automatically classifies a player's CTA role from equipped Mount, MainHand, and Armor.
pub fn classify_role(equipment: &KillboardEquipment) -> RegearRole {
    if let Some(ref mount) = equipment.mount {
        let m = mount.item_type.to_ascii_uppercase();
        if m.contains("MOUNT_BATTLE")
            || m.contains("_BATTLE")
            || m.contains("COMMAND_MAMMOTH")
            || m.contains("MAMMOTH_BATTLE")
            || m.contains("BEHEMOTH")
            || m.contains("JUGGERNAUT")
            || m.contains("CHARIOT")
            || m.contains("BASILISK")
            || m.contains("BATTLE_RHINO")
            || m.contains("EAGLE")
            || m.contains("BALLISTA")
            || m.contains("PHALANX_BEETLE")
            || m.contains("COLOSSUS_BEETLE")
        {
            return RegearRole::Battlemount;
        }
    }

    let weapon = equipment
        .main_hand
        .as_ref()
        .map(|s| s.item_type.to_ascii_uppercase())
        .unwrap_or_default();
    let armor = equipment
        .armor
        .as_ref()
        .map(|s| s.item_type.to_ascii_uppercase())
        .unwrap_or_default();

    // Healers
    if weapon.contains("HOLYSTAFF") || weapon.contains("NATURESTAFF") {
        return RegearRole::Healer;
    }

    // Arcane / Enigmatic / Locus / Oathkeepers / Lifecurse / Shadowcaller / Rootbound support
    if weapon.contains("ARCANESTAFF")
        || weapon.contains("ENIGMATIC")
        || weapon.contains("LOCUS")
        || weapon.contains("OATHKEEPER")
        || weapon.contains("CURSEDSTAFF_AVALON")
        || weapon.contains("SHAPESHIFTER_KEEPER")
    {
        return RegearRole::Support;
    }

    // Tanks (Maces, Hammers, Quarterstaves, or Plate-heavy defensive callers)
    if weapon.contains("_MACE")
        || weapon.contains("HAMMER")
        || weapon.contains("RAM_KEEPER")
        || weapon.contains("QUARTERSTAFF")
        || weapon.contains("SOULSCYTHE")
        || (armor.contains("ARMOR_PLATE") && weapon.contains("IRONCLAD"))
    {
        return RegearRole::Tank;
    }

    // Ranged DPS
    if weapon.contains("BOW")
        || weapon.contains("CROSSBOW")
        || weapon.contains("FIRESTAFF")
        || weapon.contains("FROSTSTAFF")
        || weapon.contains("CURSEDSTAFF")
    {
        return RegearRole::RangedDps;
    }

    // Melee DPS
    if weapon.contains("SWORD")
        || weapon.contains("CLEAVER")
        || weapon.contains("AXE")
        || weapon.contains("SCYTHE")
        || weapon.contains("DAGGER")
        || weapon.contains("SPEAR")
        || weapon.contains("KNUCKLES")
        || weapon.contains("HALBERD")
        || weapon.contains("SHAPESHIFTER")
    {
        return RegearRole::MeleeDps;
    }

    if armor.contains("ARMOR_PLATE") {
        return RegearRole::Tank;
    }

    RegearRole::Unknown
}

pub fn parse_utc_bound(raw: &str) -> Result<DateTime<Utc>, KillboardError> {
    let trimmed = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Ok(dt.with_timezone(&Utc));
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M") {
        return Ok(ndt.and_utc());
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Ok(ndt.and_utc());
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M") {
        return Ok(ndt.and_utc());
    }
    Err(KillboardError::InvalidUtcTimestamp(trimmed.to_string()))
}

pub fn event_to_regear_review(
    ev: &KillboardEventRaw,
    server: AlbionServer,
    guild_profile_id: Option<String>,
    assist_threshold: u32,
    role_allowances: &BTreeMap<String, i64>,
) -> RegearReviewRecord {
    let assists_count = ev
        .number_of_participants
        .max(ev.participants.len() as u32)
        .max(1);
    let is_gank_alert = assists_count < assist_threshold;
    let role = classify_role(&ev.victim.equipment);
    let role_str = role.as_str().to_string();
    let estimated_regear_silver = role_allowances.get(&role_str).copied().unwrap_or(0);
    let item_power = ev.victim.average_item_power.round() as i64;
    let payload_json = serde_json::to_string(ev).unwrap_or_else(|_| "{}".to_string());

    RegearReviewRecord {
        id: Uuid::new_v4().to_string(),
        guild_profile_id,
        kill_event_id: ev.event_id,
        server,
        victim_name: ev.victim.name.clone(),
        guild_name: ev.victim.guild_name.clone(),
        event_time_utc: ev.timestamp.clone(),
        assists_count,
        is_gank_alert,
        detected_role: role_str,
        item_power,
        estimated_regear_silver,
        status: "pending".to_string(),
        reviewer_notes: String::new(),
        payload_json,
        updated_at: Utc::now().to_rfc3339(),
    }
}

#[derive(Debug, Clone)]
pub struct RegearFilterCriteria<'a> {
    pub server: AlbionServer,
    pub guild_id: Option<&'a str>,
    pub guild_name: Option<&'a str>,
    pub start_utc: Option<&'a str>,
    pub end_utc: Option<&'a str>,
    pub assist_threshold: u32,
    pub guild_profile_id: Option<String>,
    pub role_allowances: &'a BTreeMap<String, i64>,
}

pub fn filter_and_convert_events(
    events: &[KillboardEventRaw],
    criteria: &RegearFilterCriteria<'_>,
    start_utc: Option<DateTime<Utc>>,
    end_utc: Option<DateTime<Utc>>,
) -> Vec<RegearReviewRecord> {
    let norm_guild_name = criteria
        .guild_name
        .map(normalize_key)
        .filter(|s| !s.is_empty());
    let norm_guild_id = criteria.guild_id.map(str::trim).filter(|s| !s.is_empty());
    let mut seen_ids = HashSet::new();
    let mut out = Vec::new();

    for ev in events {
        if !seen_ids.insert(ev.event_id) {
            continue;
        }
        let guild_matches = match (norm_guild_id, &norm_guild_name) {
            (Some(gid), _) if !ev.victim.guild_id.is_empty() => {
                ev.victim.guild_id.eq_ignore_ascii_case(gid)
                    || norm_guild_name
                        .as_deref()
                        .is_some_and(|gn| normalize_key(&ev.victim.guild_name) == gn)
            }
            (_, Some(gn)) => normalize_key(&ev.victim.guild_name) == *gn,
            (Some(_), None) => false,
            (None, None) => true,
        };
        if !guild_matches {
            continue;
        }

        if let Ok(ts) = DateTime::parse_from_rfc3339(&ev.timestamp) {
            let utc_ts = ts.with_timezone(&Utc);
            if start_utc.is_some_and(|s| utc_ts < s) || end_utc.is_some_and(|e| utc_ts > e) {
                continue;
            }
        }

        out.push(event_to_regear_review(
            ev,
            criteria.server,
            criteria.guild_profile_id.clone(),
            criteria.assist_threshold,
            criteria.role_allowances,
        ));
    }

    out
}

pub struct KillboardClient {
    http: Client,
}

impl Default for KillboardClient {
    fn default() -> Self {
        Self::new()
    }
}

impl KillboardClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .user_agent("WhiteLedger/0.1.0 (+https://github.com/giomarhuacho150/WhiteLedger)")
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self { http }
    }

    pub async fn search_guilds(
        &self,
        server: AlbionServer,
        query: &str,
    ) -> Result<Vec<GuildSearchHit>, KillboardError> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!("{}/search", server.killboard_base_url());
        let resp = self.http.get(&url).query(&[("q", q)]).send().await?;
        if !resp.status().is_success() {
            return Err(KillboardError::HttpStatus(resp.status().as_u16()));
        }
        let parsed: SearchApiResponse = resp.json().await?;
        Ok(parsed
            .guilds
            .into_iter()
            .map(|g| GuildSearchHit {
                id: g.id,
                name: g.name,
                alliance_name: g.alliance_name,
                kill_fame: g.kill_fame,
            })
            .collect())
    }

    pub async fn fetch_guild_members(
        &self,
        server: AlbionServer,
        guild_id: &str,
    ) -> Result<Vec<String>, KillboardError> {
        let gid = guild_id.trim();
        if gid.is_empty() {
            return Err(KillboardError::MissingGuildFilter);
        }
        let url = format!("{}/guilds/{gid}/members", server.killboard_base_url());
        let resp = self.http.get(&url).send().await?;
        if !resp.status().is_success() {
            return Err(KillboardError::HttpStatus(resp.status().as_u16()));
        }
        let members: Vec<GuildMemberRaw> = resp.json().await?;
        Ok(members.into_iter().map(|m| m.name).collect())
    }

    pub async fn fetch_cta_deaths(
        &self,
        db: &Database,
        criteria: &RegearFilterCriteria<'_>,
    ) -> Result<RegearFetchResponse, KillboardError> {
        let server = criteria.server;
        let clean_gid = criteria.guild_id.map(str::trim).filter(|s| !s.is_empty());
        let clean_gname = criteria
            .guild_name
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("WhiteLedger Guild"));
        if clean_gid.is_none() && clean_gname.is_none() {
            return Err(KillboardError::MissingGuildFilter);
        }

        let start_utc = match criteria.start_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };
        let end_utc = match criteria.end_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };

        let mut collected_events: Vec<KillboardEventRaw> = Vec::new();
        let mut warning: Option<String> = None;

        // If guild_id is available, inspect recent guild battles overlapping the UTC window first.
        if let Some(gid) = clean_gid {
            let battles_url = format!("{}/battles", server.killboard_base_url());
            match self
                .http
                .get(&battles_url)
                .query(&[("guildId", gid), ("limit", "30"), ("sort", "recent")])
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    if let Ok(battles) = resp.json::<Vec<BattleRaw>>().await {
                        for battle in battles.into_iter().take(15) {
                            let battle_overlaps = {
                                let b_start = DateTime::parse_from_rfc3339(&battle.start_time)
                                    .ok()
                                    .map(|d| d.with_timezone(&Utc));
                                let b_end = DateTime::parse_from_rfc3339(&battle.end_time)
                                    .ok()
                                    .map(|d| d.with_timezone(&Utc));
                                let after_start = match (start_utc, b_end) {
                                    (Some(s), Some(be)) => be >= s,
                                    _ => true,
                                };
                                let before_end = match (end_utc, b_start) {
                                    (Some(e), Some(bs)) => bs <= e,
                                    _ => true,
                                };
                                after_start && before_end
                            };
                            if !battle_overlaps {
                                continue;
                            }

                            let ev_url = format!(
                                "{}/events/battle/{}",
                                server.killboard_base_url(),
                                battle.id
                            );
                            if let Ok(ev_resp) = self
                                .http
                                .get(&ev_url)
                                .query(&[("limit", "51"), ("offset", "0")])
                                .send()
                                .await
                            {
                                if let Ok(mut evs) = ev_resp.json::<Vec<KillboardEventRaw>>().await {
                                    collected_events.append(&mut evs);
                                }
                            }
                        }
                    }
                }
                Ok(resp) => {
                    warning = Some(format!(
                        "Killboard devolvió HTTP {} al consultar batallas; mostrando checklist local.",
                        resp.status()
                    ));
                }
                Err(e) => {
                    warning = Some(format!(
                        "Sin conexión con Killboard ({e}). Mostrando checklist local."
                    ));
                }
            }
        } else {
            // Fallback when only guild_name is provided: check recent global events feed.
            let events_url = format!("{}/events", server.killboard_base_url());
            match self
                .http
                .get(&events_url)
                .query(&[("limit", "51"), ("offset", "0")])
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    if let Ok(mut evs) = resp.json::<Vec<KillboardEventRaw>>().await {
                        collected_events.append(&mut evs);
                    }
                }
                Ok(resp) => {
                    warning = Some(format!(
                        "Killboard devolvió HTTP {}. Selecciona el gremio en el buscador para usar su Guild ID.",
                        resp.status()
                    ));
                }
                Err(e) => {
                    warning = Some(format!(
                        "Sin conexión con Killboard ({e}). Mostrando checklist local."
                    ));
                }
            }
        }

        let fetched_events = collected_events.len();
        let matched = filter_and_convert_events(&collected_events, criteria, start_utc, end_utc);
        let matched_deaths = matched.len();

        if !matched.is_empty() {
            db.upsert_regear_reviews(&matched)?;
        }

        let stored = db.list_regear_reviews(Some(server), 200)?;

        Ok(RegearFetchResponse {
            reviews: stored,
            fetched_events,
            matched_deaths,
            warning,
        })
    }

    pub fn import_offline_events_json(
        db: &Database,
        raw_json: &str,
        criteria: &RegearFilterCriteria<'_>,
    ) -> Result<RegearFetchResponse, KillboardError> {
        let events: Vec<KillboardEventRaw> = serde_json::from_str(raw_json)?;
        let start_utc = match criteria.start_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };
        let end_utc = match criteria.end_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };

        let fetched_events = events.len();
        let matched = filter_and_convert_events(&events, criteria, start_utc, end_utc);
        let matched_deaths = matched.len();
        if !matched.is_empty() {
            db.upsert_regear_reviews(&matched)?;
        }
        let stored = db.list_regear_reviews(Some(criteria.server), 200)?;
        Ok(RegearFetchResponse {
            reviews: stored,
            fetched_events,
            matched_deaths,
            warning: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eq_with(main_hand: &str, armor: &str, mount: Option<&str>) -> KillboardEquipment {
        KillboardEquipment {
            main_hand: Some(EquipmentSlot {
                item_type: main_hand.to_string(),
                quality: 2,
                count: 1,
            }),
            armor: Some(EquipmentSlot {
                item_type: armor.to_string(),
                quality: 2,
                count: 1,
            }),
            mount: mount.map(|m| EquipmentSlot {
                item_type: m.to_string(),
                quality: 1,
                count: 1,
            }),
            ..Default::default()
        }
    }

    #[test]
    fn classifies_cta_roles_from_equipment() {
        assert_eq!(
            classify_role(&eq_with("T8_2H_HOLYSTAFF_HELL", "T8_ARMOR_CLOTH_SET2", None)),
            RegearRole::Healer
        );
        assert_eq!(
            classify_role(&eq_with("T8_2H_MACE_MORGANA", "T8_ARMOR_PLATE_SET3", None)),
            RegearRole::Tank
        );
        assert_eq!(
            classify_role(&eq_with(
                "T8_2H_ENIGMATICORB_MORGANA",
                "T8_ARMOR_PLATE_UNDEAD",
                None
            )),
            RegearRole::Support
        );
        assert_eq!(
            classify_role(&eq_with("T8_2H_BOW_KEEPER", "T8_ARMOR_CLOTH_SET2", None)),
            RegearRole::RangedDps
        );
        assert_eq!(
            classify_role(&eq_with("T8_2H_AXE_AVALON", "T8_ARMOR_LEATHER_MORGANA", None)),
            RegearRole::MeleeDps
        );
        assert_eq!(
            classify_role(&eq_with(
                "T8_MAIN_MACE_HELL",
                "T8_ARMOR_PLATE_SET2",
                Some("T8_MOUNT_MAMMOTH_BATTLE")
            )),
            RegearRole::Battlemount
        );
    }

    #[test]
    fn flags_gank_vs_cta_using_assist_threshold() {
        let mut allowances = BTreeMap::new();
        allowances.insert("tank".to_string(), 1_200_000);

        let gank_ev = KillboardEventRaw {
            event_id: 1001,
            timestamp: "2026-03-14T20:10:00Z".to_string(),
            battle_id: 50,
            number_of_participants: 2,
            group_member_count: 2,
            killer: KillboardActor::default(),
            victim: KillboardActor {
                name: "TankOne".to_string(),
                guild_id: "g-1".to_string(),
                guild_name: "WhiteLedger".to_string(),
                average_item_power: 1420.5,
                equipment: eq_with("T8_2H_MACE_MORGANA", "T8_ARMOR_PLATE_SET3", None),
                ..Default::default()
            },
            participants: vec![],
        };

        let review = event_to_regear_review(
            &gank_ev,
            AlbionServer::Europe,
            None,
            5,
            &allowances,
        );
        assert!(review.is_gank_alert);
        assert_eq!(review.detected_role, "tank");
        assert_eq!(review.estimated_regear_silver, 1_200_000);
        assert_eq!(review.item_power, 1421);
    }
}

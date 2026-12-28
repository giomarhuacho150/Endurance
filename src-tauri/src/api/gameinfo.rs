//! Shared interpretation of GameInfo kill events for player and battle views.
use super::killboard::KillboardActor;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillAssist {
    pub name: String,
    pub guild: String,
    pub alliance: String,
    pub weapon: Option<String>,
    pub quality: u8,
    pub ip: i64,
    pub damage_pct: Option<f64>,
    pub healing_pct: Option<f64>,
}

// Only retain the per-kill fame credit. GroupMembers can include players with
// no damage or healing information and large nested equipment payloads.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillGroupMember {
    #[serde(alias = "Name", default)]
    pub name: Option<String>,
    #[serde(alias = "KillFame", default)]
    pub fame: Option<i64>,
}

// In large battles Participants can contain only four contributors. The credited
// party can overlap that sample, so never add the counts or infer assists from
// GroupMembers. Keep the source visible when party size is the larger figure.
pub fn participant_count(reported: u32, listed: usize, group: u32) -> (u32, u32) {
    let named_or_reported = reported.max(listed as u32);
    (named_or_reported.max(group).max(1), named_or_reported)
}

pub fn assists(participants: &[KillboardActor], killer: &str, victim: &str) -> Vec<KillAssist> {
    let mut seen = HashSet::new();
    let players: Vec<_> = participants
        .iter()
        .filter(|p| {
            let name = p.name.trim();
            !name.is_empty()
                && !name.eq_ignore_ascii_case(victim)
                && seen.insert(name.to_ascii_lowercase())
        })
        .collect();
    // Shares refer to the reported sample, including the killer when listed.
    let damage: f64 = players.iter().filter_map(|p| p.damage_done).sum();
    let healing: f64 = players.iter().filter_map(|p| p.healing_done).sum();
    let share =
        |value: Option<f64>, total: f64| value.filter(|_| total > 0.0).map(|v| 100.0 * v / total);
    players
        .into_iter()
        .filter(|p| !p.name.trim().eq_ignore_ascii_case(killer))
        .map(|p| {
            let weapon = p.equipment.main_hand.as_ref();
            KillAssist {
                name: p.name.trim().to_owned(),
                guild: p.guild_name.clone(),
                alliance: if p.alliance_tag.trim().is_empty() {
                    p.alliance_name.clone()
                } else {
                    p.alliance_tag.clone()
                },
                weapon: weapon.map(|w| w.item_type.clone()),
                quality: weapon.map_or(1, |w| w.quality.clamp(1, 5)),
                ip: p.average_item_power.round() as i64,
                damage_pct: share(p.damage_done, damage),
                healing_pct: share(p.healing_done, healing),
            }
        })
        .collect()
}

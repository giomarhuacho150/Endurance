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
    // Scale before summing so two independently finite values cannot overflow
    // their denominator. Invalid inputs are absent, zero is a valid observation.
    let totals = |get: fn(&KillboardActor) -> Option<f64>| {
        let values = players.iter().filter_map(|p| get(p)).filter(|n| n.is_finite() && *n >= 0.0);
        let max = values.clone().fold(0.0_f64, f64::max);
        let sum = if max > 0.0 { values.map(|n| n / max).sum::<f64>() } else { 0.0 };
        (max, sum)
    };
    let damage = totals(|p| p.damage_done);
    let healing = totals(|p| p.healing_done);
    let share = |value: Option<f64>, (max, sum): (f64, f64)| {
        value.filter(|v| v.is_finite() && *v >= 0.0 && sum > 0.0)
            .map(|v| (v / max / sum * 100.0).clamp(0.0, 100.0))
    };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contribution_handles_zero_invalid_and_very_large_damage() {
        let players: Vec<_> = [0.0, -1.0, f64::NAN, f64::MAX, f64::MAX]
            .into_iter().enumerate()
            .map(|(i, value)| KillboardActor {
                name: format!("Player{i}"), damage_done: Some(value), healing_done: Some(0.0),
                ..Default::default()
            }).collect();
        let stats = assists(&players, "Killer", "Victim");
        assert!(stats.iter().all(|p| p.healing_pct.is_none()));
        assert_eq!(stats[0].damage_pct, Some(0.0));
        assert_eq!(stats[1].damage_pct, None);
        assert_eq!(stats[2].damage_pct, None);
        assert_eq!(stats[3].damage_pct, Some(50.0));
        assert_eq!(stats[4].damage_pct, Some(50.0));
    }
}

//! Optional weapon history. A miss leaves the already displayed GameInfo fights intact.
use std::{sync::Arc, time::Duration};

use chrono::Utc;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    api::catalog::{CatalogSource, ItemCatalog},
    core::config::AlbionServer,
    storage::db::Database,
};

const TTL_SECONDS: i64 = 6 * 3600;
const TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Deserialize, Serialize)]
pub struct WeaponStat {
    weapon: String,
    usages: u64,
    average_item_power: f64,
    kill_fame: u64,
    death_fame: u64,
    kills: u64,
    deaths: u64,
    assists: u64,
    fame_ratio: Option<f64>,
    win_rate: f64,
}

#[derive(Deserialize, Serialize)]
struct CacheEntry {
    fetched: i64,
    weapons: Vec<WeaponStat>,
}

fn parse_weapons(payload: &Value, nick: &str) -> Option<Vec<WeaponStat>> {
    if !payload["player_name"].as_str()?.eq_ignore_ascii_case(nick) {
        return None;
    }
    let mut rows: Vec<_> = payload["weapons"]
        .as_array()?
        .iter()
        .filter_map(|row| serde_json::from_value::<WeaponStat>(row.clone()).ok())
        .filter_map(|mut row| {
            // Ledger groups all tiers under the MainHand family. Use its T8 icon.
            let id = row.weapon.trim().to_ascii_uppercase();
            let family = match id.as_bytes() {
                [b'T', b'1'..=b'8', b'_', ..] => &id[3..],
                _ => &id,
            };
            let family = family.split('@').next()?;
            let (kind, name) = family.split_once('_')?;
            if !matches!(kind, "MAIN" | "2H" | "1H")
                || name.is_empty()
                || matches!(name, "UNARMED" | "NONE" | "FISTS" | "EMPTY")
                || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                || row.usages == 0
                || row.average_item_power <= 2.0
                || !(0.0..=1.0).contains(&row.win_rate)
            {
                return None;
            }
            row.weapon = format!("T8_{family}");
            Some(row)
        })
        .collect();
    rows.sort_by_key(|row| std::cmp::Reverse(row.usages));
    let mut families = std::collections::HashSet::new();
    rows.retain(|row| families.insert(row.weapon.clone()));
    (!rows.is_empty()).then_some(rows)
}

fn player_url(server: AlbionServer, nick: &str, path: &[&str]) -> Option<Url> {
    let mut url = Url::parse("https://murderledger.albiononline2d.com/api/players").ok()?;
    url.path_segments_mut().ok()?.push(nick).extend(path);
    url.query_pairs_mut().append_pair("server", server.as_str());
    Some(url)
}

async fn get(client: &Client, url: Url) -> Option<Value> {
    client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()
}

async fn fetch(
    client: &Client,
    catalog: &ItemCatalog,
    server: AlbionServer,
    nick: &str,
    event_ids: &[i64],
) -> Option<Vec<WeaponStat>> {
    let mut url = player_url(server, nick, &["stats", "weapons"])?;
    url.query_pairs_mut().append_pair("lookback_days", "9999");
    let payload = get(client, url).await?;
    let mut weapons = parse_weapons(&payload, nick)?;
    // The small starter catalog omits many valid families. Once synced, only
    // show IDs that resolve to an actual item with a renderable icon.
    if !matches!(catalog.status(None).source, CatalogSource::Fallback) {
        weapons.retain(|row| catalog.get_by_id(&row.weapon).is_some());
    }
    weapons.truncate(5);
    if weapons.is_empty() {
        return None;
    }

    // The original Americas API has no region field and can ignore query
    // parameters. Never import an Americas namesake into a different region.
    match payload.get("server").or_else(|| payload.get("region")) {
        Some(region) if region.as_str()? != server.as_str() => return None,
        None if server != AlbionServer::Americas => {
            if event_ids.is_empty() {
                return None;
            }
            let mut url = player_url(server, nick, &["events"])?;
            url.query_pairs_mut().append_pair("show_assists", "false");
            let events = get(client, url).await?;
            if !events["events"]
                .as_array()?
                .iter()
                .filter_map(|event| event["id"].as_i64())
                .any(|id| event_ids.contains(&id))
            {
                return None;
            }
        }
        _ => {}
    }
    Some(weapons)
}

pub async fn history(
    db: Arc<Database>,
    client: &Client,
    catalog: &ItemCatalog,
    server: AlbionServer,
    nick: &str,
    event_ids: &[i64],
) -> Option<Vec<WeaponStat>> {
    let nick = nick.trim();
    if nick.is_empty() || matches!(nick, "." | "..") {
        return None;
    }
    cached_history(
        db,
        server,
        nick,
        fetch(client, catalog, server, nick, event_ids),
    )
    .await
}

async fn cached_history(
    db: Arc<Database>,
    server: AlbionServer,
    nick: &str,
    request: impl std::future::Future<Output = Option<Vec<WeaponStat>>>,
) -> Option<Vec<WeaponStat>> {
    let key = format!(
        "weapon_history_v1_{}_{}",
        server.as_str(),
        nick.to_ascii_lowercase()
    );
    let reader = Arc::clone(&db);
    let read_key = key.clone();
    // SQLite uses a shared blocking mutex. Keep both accesses off the runtime.
    let cached = tokio::task::spawn_blocking(move || reader.get_setting_raw(&read_key))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten();
    let now = Utc::now().timestamp();
    if let Some(entry) = cached
        .and_then(|raw| serde_json::from_str::<CacheEntry>(&raw).ok())
        .filter(|entry| {
            !entry.weapons.is_empty()
                && (0..TTL_SECONDS).contains(&now.saturating_sub(entry.fetched))
        })
    {
        return Some(entry.weapons);
    }
    let weapons = tokio::time::timeout(TIMEOUT, request).await.ok()??;
    let entry = CacheEntry {
        fetched: now,
        weapons,
    };
    if let Ok(raw) = serde_json::to_string(&entry) {
        let _ = tokio::task::spawn_blocking(move || db.set_setting_raw(&key, &raw)).await;
    }
    Some(entry.weapons)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(id: &str, ip: f64) -> Value {
        json!({"weapon": id, "usages": 10, "average_item_power": ip,
               "kill_fame": 51000, "death_fame": 15000, "kills": 5, "deaths": 2,
               "assists": 3, "fame_ratio": 3.4, "win_rate": 0.8})
    }

    #[test]
    fn parses_family_rates_and_optional_ratio() {
        let mut bow = row("2H_BOW", 1234.5);
        bow["fame_ratio"] = Value::Null;
        let payload = json!({"player_name":"Luna","weapons":[bow,row("T6_MAIN_AXE@2",999.0)]});
        let rows = parse_weapons(&payload, "luna").unwrap();
        assert_eq!(rows[0].weapon, "T8_2H_BOW");
        assert_eq!(rows[0].fame_ratio, None);
        assert_eq!(rows[0].average_item_power, 1234.5);
        assert_eq!(rows[1].weapon, "T8_MAIN_AXE");
        assert_eq!(
            (rows[1].win_rate, rows[1].assists, rows[1].fame_ratio),
            (0.8, 3, Some(3.4))
        );
    }

    #[test]
    fn filters_unarmed_and_bad_rows_before_ranking() {
        let payload = json!({"player_name":"Luna","weapons":[{},row("",1000.0),row("MAIN_UNARMED",1200.0),
            row("MAIN_AXE",0.0),row("2H_BOW",2.0),row("MAIN_SWORD",1150.0)]});
        let rows = parse_weapons(&payload, "Luna").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].weapon, "T8_MAIN_SWORD");
    }

    #[test]
    fn missing_mismatched_and_unusable_history_fall_back_to_recent() {
        for payload in [
            Value::Null,
            json!({"player_name":"Luna","weapons":[]}),
            json!({"player_name":"Luna","weapons":[row("NONE",1.0)]}),
            json!({"player_name":"Sol","weapons":[row("MAIN_AXE",1000.0)]}),
        ] {
            assert!(parse_weapons(&payload, "Luna").is_none());
        }
    }

    #[test]
    fn regional_urls_encode_the_nickname() {
        let url = player_url(AlbionServer::Europe, "A/B", &["stats", "weapons"]).unwrap();
        assert_eq!(url.path(), "/api/players/A%2FB/stats/weapons");
        assert_eq!(url.query(), Some("server=europe"));
    }

    #[tokio::test]
    async fn local_cache_is_scoped_and_offline_misses_fall_back() {
        use AlbionServer::{Asia, Europe};
        let db = Arc::new(Database::open_in_memory().unwrap());
        let online = async {
            parse_weapons(
                &json!({"player_name":"Luna","weapons":[row("MAIN_AXE",900.0)]}),
                "Luna",
            )
        };
        let offline = || async { None };
        assert!(cached_history(db.clone(), Europe, "Luna", online)
            .await
            .is_some());
        assert!(cached_history(db.clone(), Europe, "LUNA", offline())
            .await
            .is_some());
        assert!(cached_history(db.clone(), Asia, "Luna", offline())
            .await
            .is_none());
        assert!(cached_history(db.clone(), Europe, "Sol", offline())
            .await
            .is_none());

        let stale = json!({"fetched":0,"weapons":[row("T8_MAIN_AXE",900.0)]});
        db.set_setting_raw("weapon_history_v1_europe_luna", &stale.to_string())
            .unwrap();
        assert!(cached_history(db, Europe, "Luna", offline())
            .await
            .is_none());
    }
}

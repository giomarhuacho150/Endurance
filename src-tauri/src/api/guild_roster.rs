//! Guild membership is regional. GameInfo IDs are case sensitive, player names aren't.
use std::collections::HashSet;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use super::killboard::KillboardClient;
use crate::{core::config::AlbionServer, storage::db::Database};

const REFRESH_SECS: i64 = 300;
const MAX_OFFLINE_SECS: i64 = 86_400;

#[derive(Serialize, Deserialize)]
pub(crate) struct GuildRoster {
    fetched_at: i64,
    pub members: HashSet<String>,
}

fn cache_key(server: AlbionServer, guild_id: &str) -> String {
    format!("guild_roster_{}_{}", server.as_str(), guild_id.trim())
}

pub(crate) fn member_keys(names: &[String]) -> HashSet<String> {
    names
        .iter()
        .map(|n| n.trim().to_lowercase())
        .filter(|n| !n.is_empty())
        .collect()
}

impl GuildRoster {
    pub fn cached(db: &Database, server: AlbionServer, guild_id: &str) -> Option<Self> {
        let json = db.get_setting_raw(&cache_key(server, guild_id)).ok()??;
        let cached: Self = serde_json::from_str(&json).ok()?;
        let age = Utc::now().timestamp().saturating_sub(cached.fetched_at);
        (0..MAX_OFFLINE_SECS).contains(&age).then_some(cached)
    }

    fn save(db: &Database, server: AlbionServer, guild_id: &str, names: &[String]) -> Self {
        let roster = Self {
            fetched_at: Utc::now().timestamp(),
            members: member_keys(names),
        };
        if let Ok(json) = serde_json::to_string(&roster) {
            let _ = db.set_setting_raw(&cache_key(server, guild_id), &json);
        }
        roster
    }
}

impl KillboardClient {
    // Called off the packet thread. An outage never widens the scope to the party or map.
    pub(crate) async fn guild_roster(
        &self,
        db: &Database,
        server: AlbionServer,
        guild_id: &str,
    ) -> Option<GuildRoster> {
        let id = guild_id.trim();
        if id.is_empty() {
            return None;
        }
        let cached = GuildRoster::cached(db, server, id);
        if cached
            .as_ref()
            .is_some_and(|r| Utc::now().timestamp() - r.fetched_at < REFRESH_SECS)
        {
            return cached;
        }
        match self.fetch_guild_members(server, id).await {
            Ok(names) => Some(GuildRoster::save(db, server, id, &names)),
            Err(_) => cached,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_roster_is_scoped_and_folds_case_without_truncating_the_guild() {
        let db = Database::open_in_memory().unwrap();
        let mut names: Vec<_> = (0..300).map(|i| format!("Player{i}")).collect();
        names.extend([" PLAYER0 ".into(), " ".into()]);
        let server = AlbionServer::Europe;
        GuildRoster::save(&db, server, "Aa", &names);
        let roster = GuildRoster::cached(&db, server, "Aa").unwrap();
        assert_eq!(roster.members.len(), 300);
        assert!(roster.members.contains("player299"));
        assert!(GuildRoster::cached(&db, server, "aa").is_none());
        assert!(GuildRoster::cached(&db, AlbionServer::Asia, "Aa").is_none());
    }
}

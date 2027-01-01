use chrono::Utc;
use rusqlite::{params, Connection};

const MIGRATION_V1_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guild_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    server TEXT NOT NULL,
    guild_id TEXT,
    profile_json TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_sessions (
    id TEXT PRIMARY KEY,
    guild_profile_id TEXT,
    title TEXT NOT NULL,
    activity_type TEXT NOT NULL,
    status TEXT NOT NULL,
    raw_chest_logs TEXT NOT NULL,
    raw_loot_logs TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (guild_profile_id) REFERENCES guild_profiles(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS audit_items (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    item_name TEXT NOT NULL,
    item_id TEXT,
    enchantment INTEGER NOT NULL DEFAULT 0,
    quantity_looted INTEGER NOT NULL,
    quantity_deposited INTEGER NOT NULL,
    quantity_lost INTEGER NOT NULL,
    quantity_resolved INTEGER NOT NULL DEFAULT 0,
    quantity_missing INTEGER NOT NULL,
    estimated_unit_value INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    caller_source TEXT,
    notes TEXT,
    FOREIGN KEY (session_id) REFERENCES audit_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audit_items_session ON audit_items(session_id);
CREATE INDEX IF NOT EXISTS idx_audit_items_status ON audit_items(status);

CREATE TABLE IF NOT EXISTS split_records (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    guild_profile_id TEXT,
    title TEXT NOT NULL,
    activity_type TEXT NOT NULL,
    gross_silver INTEGER NOT NULL,
    valuation_mode TEXT NOT NULL,
    tab_discount_bps INTEGER NOT NULL,
    expenses_silver INTEGER NOT NULL,
    guild_tax_silver INTEGER NOT NULL,
    net_distributable_silver INTEGER NOT NULL,
    input_json TEXT NOT NULL,
    result_json TEXT NOT NULL,
    discord_markdown TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (session_id) REFERENCES audit_sessions(id) ON DELETE SET NULL,
    FOREIGN KEY (guild_profile_id) REFERENCES guild_profiles(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_split_records_created ON split_records(created_at DESC);

CREATE TABLE IF NOT EXISTS regear_reviews (
    id TEXT PRIMARY KEY,
    guild_profile_id TEXT,
    kill_event_id INTEGER NOT NULL UNIQUE,
    server TEXT NOT NULL,
    victim_name TEXT NOT NULL,
    guild_name TEXT NOT NULL,
    event_time_utc TEXT NOT NULL,
    assists_count INTEGER NOT NULL,
    is_gank_alert INTEGER NOT NULL DEFAULT 0,
    detected_role TEXT NOT NULL,
    item_power INTEGER NOT NULL DEFAULT 0,
    estimated_regear_silver INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    reviewer_notes TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (guild_profile_id) REFERENCES guild_profiles(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_regear_reviews_time ON regear_reviews(event_time_utc DESC);
CREATE INDEX IF NOT EXISTS idx_regear_reviews_server ON regear_reviews(server, guild_name);

CREATE TABLE IF NOT EXISTS price_cache (
    server TEXT NOT NULL,
    item_id TEXT NOT NULL,
    city TEXT NOT NULL,
    quality INTEGER NOT NULL,
    sell_price_min INTEGER NOT NULL,
    sell_price_min_date TEXT NOT NULL,
    buy_price_max INTEGER NOT NULL,
    buy_price_max_date TEXT NOT NULL,
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (server, item_id, city, quality)
);

CREATE INDEX IF NOT EXISTS idx_price_cache_lookup ON price_cache(server, item_id);
"#;

const MIGRATION_V2_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS ping_splits (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    activity_type TEXT NOT NULL,
    utc_stamp TEXT NOT NULL,
    gross_silver INTEGER NOT NULL,
    bank_repair_silver INTEGER NOT NULL,
    net_chest_silver INTEGER NOT NULL,
    participants_count INTEGER NOT NULL,
    party_cap INTEGER,
    caller_pct REAL NOT NULL DEFAULT 0,
    caller_silver INTEGER NOT NULL DEFAULT 0,
    scout_count INTEGER NOT NULL DEFAULT 0,
    scouts_total_silver INTEGER NOT NULL DEFAULT 0,
    per_scout_silver INTEGER NOT NULL DEFAULT 0,
    distributable_silver INTEGER NOT NULL,
    per_person_silver INTEGER NOT NULL,
    missing_players_json TEXT NOT NULL DEFAULT '[]',
    discord_markdown TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ping_splits_created ON ping_splits(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ping_splits_activity ON ping_splits(activity_type, created_at DESC);
"#;

const MIGRATION_V3_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS marketplace_listings (
    id TEXT PRIMARY KEY,
    server TEXT NOT NULL,
    kind TEXT NOT NULL,
    item_id TEXT NOT NULL,
    item_name_es TEXT NOT NULL,
    item_name_en TEXT NOT NULL,
    enchantment INTEGER NOT NULL DEFAULT 0,
    quality INTEGER NOT NULL DEFAULT 1,
    supports_quality INTEGER NOT NULL DEFAULT 1,
    quantity INTEGER NOT NULL DEFAULT 1,
    price_silver INTEGER NOT NULL,
    city TEXT NOT NULL,
    seller_name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_marketplace_listings_server
    ON marketplace_listings(server, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS marketplace_comments (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    offer_silver INTEGER,
    message TEXT NOT NULL,
    created_at_utc TEXT NOT NULL,
    FOREIGN KEY (listing_id) REFERENCES marketplace_listings(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_marketplace_comments_listing
    ON marketplace_comments(listing_id, created_at_utc ASC);
"#;

const MIGRATION_V4_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS daily_farming_stats (
    server TEXT NOT NULL,
    player_name_key TEXT NOT NULL,
    player_name TEXT NOT NULL,
    date_utc TEXT NOT NULL,
    estimated_silver INTEGER NOT NULL DEFAULT 0,
    active_minutes INTEGER NOT NULL DEFAULT 0,
    dungeons_completed INTEGER NOT NULL DEFAULT 0,
    chests_green INTEGER NOT NULL DEFAULT 0,
    chests_blue INTEGER NOT NULL DEFAULT 0,
    chests_purple INTEGER NOT NULL DEFAULT 0,
    chests_gold INTEGER NOT NULL DEFAULT 0,
    items_looted INTEGER NOT NULL DEFAULT 0,
    best_drop_item_id TEXT,
    best_drop_name_es TEXT,
    best_drop_name_en TEXT,
    best_drop_silver INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (server, player_name_key, date_utc)
);

CREATE INDEX IF NOT EXISTS idx_daily_farming_stats_lookup
    ON daily_farming_stats(server, player_name_key, date_utc DESC);
"#;

const MIGRATION_V5_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS news_translations (
    cache_key TEXT PRIMARY KEY,
    target_lang TEXT NOT NULL,
    provider TEXT NOT NULL,
    texts_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"#;

const MIGRATION_V6_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS news_article_bodies (
    url TEXT PRIMARY KEY,
    image_url TEXT,
    source TEXT NOT NULL,
    is_spanish INTEGER NOT NULL DEFAULT 0,
    body_blocks_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"#;

const MIGRATION_V7_SQL: &str = r#"
DELETE FROM news_article_bodies;
"#;

pub fn run_migrations(conn: &mut Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;
         CREATE TABLE IF NOT EXISTS schema_migrations (
             version INTEGER PRIMARY KEY,
             applied_at TEXT NOT NULL
         );",
    )?;

    let current_version: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?;

    if current_version < 1 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V1_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![1_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 2 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V2_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![2_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 3 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V3_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![3_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 4 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V4_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![4_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 5 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V5_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![5_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 6 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V6_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![6_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 7 {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V7_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![7_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 8 {
        let tx = conn.transaction()?;
        // NULL preserves the distinction between historical unknowns and measured zeroes.
        tx.execute_batch(
            "ALTER TABLE daily_farming_stats ADD COLUMN fame INTEGER;
             ALTER TABLE daily_farming_stats ADD COLUMN loot_bags INTEGER;",
        )?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![8_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 9 {
        let tx = conn.transaction()?;
        // A daily aggregate cannot recover individual sessions. Store one
        // revisable total per observed session, including late price updates.
        tx.execute_batch(
            "CREATE TABLE farming_sessions (
                server TEXT NOT NULL,
                player_name_key TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                date_utc TEXT NOT NULL,
                estimated_silver INTEGER NOT NULL,
                PRIMARY KEY(server, player_name_key, started_at)
             );",
        )?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![9_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    if current_version < 10 {
        let tx = conn.transaction()?;
        tx.execute_batch(
            "CREATE TABLE market_mail (
                server TEXT NOT NULL,
                player_name_key TEXT NOT NULL,
                mail_id INTEGER NOT NULL,
                date_utc TEXT NOT NULL,
                net_fp INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY(server, player_name_key, mail_id)
             );",
        )?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![10_i64, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
    }

    Ok(())
}

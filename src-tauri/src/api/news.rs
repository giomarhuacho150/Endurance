use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tokio::task::JoinSet;

use crate::core::config::AlbionServer;
use crate::core::i18n::Language;
use crate::storage::db::Database;

pub(crate) const NEWS_LIMIT: usize = 25;
const NEWS_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const SERVER_STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
const NEWS_USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const ALBION_NEWS_ES_URL: &str = "https://albiononline.com/es/news";
const ALBION_NEWS_EN_URL: &str = "https://albiononline.com/en/news";
const ALBION_RSS_ES_URL: &str = "https://albiononline.com/es/news.rss";
const ALBION_RSS_URL: &str = "https://albiononline.com/news.rss";
const GOOGLE_TRANSLATE_GTX_URL: &str = "https://translate.googleapis.com/translate_a/single";
const GOOGLE_TRANSLATE_CLIENTS5_URL: &str = "https://clients5.google.com/translate_a/t";
const MYMEMORY_TRANSLATE_URL: &str = "https://api.mymemory.translated.net/get";
const TRANSLATION_CACHE_MAX_ENTRIES: usize = 64;
const TRANSLATION_CHUNK_CHAR_BUDGET: usize = 950;
const TRANSLATION_CHUNK_MAX_ITEMS: usize = 8;
const TRANSLATION_MAX_CONCURRENCY: usize = 3;
const TRANSLATION_MARKER_BASE: usize = 9100;
const STEAM_ALBION_NEWS_API_URL: &str = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=761890&count=25&feeds=steam_community_announcements&maxlength=0&format=json";
const STEAM_ALBION_RSS_URL: &str = "https://steamcommunity.com/ogg/761890/announcements/rss";
const STEAM_CLAN_IMAGE_CDN: &str = "https://clan.fastly.steamstatic.com/images/";

const AMERICAS_STATUS_URLS: &[&str] = &[
    "https://serverstatus.albiononline.com/",
];
const EUROPE_STATUS_URLS: &[&str] = &[
    "https://serverstatus-ams.albiononline.com/",
];
const ASIA_STATUS_URLS: &[&str] = &[
    "https://serverstatus-sgp.albiononline.com/",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NewsBodyBlock {
    Heading { text: String },
    Paragraph { text: String },
    List { items: Vec<String> },
    Image { url: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AlbionNewsItem {
    pub id: String,
    pub title: String,
    pub url: String,
    pub published_at_utc: String,
    pub summary: String,
    pub image_url: Option<String>,
    pub category: String,
    pub source: String,
    #[serde(default)]
    pub body_blocks: Vec<NewsBodyBlock>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbionNewsResponse {
    pub items: Vec<AlbionNewsItem>,
    pub cached: bool,
    pub is_fallback: bool,
    pub fetched_at_utc: String,
    pub source_label: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ServerAvailability {
    Online,
    Maintenance,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegionServerStatus {
    pub server: AlbionServer,
    pub status: ServerAvailability,
    pub raw_status: String,
    pub message: String,
    pub checked_at_utc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AllServersStatusResponse {
    pub americas: RegionServerStatus,
    pub europe: RegionServerStatus,
    pub asia: RegionServerStatus,
    pub cached: bool,
    pub checked_at_utc: String,
}

#[derive(Debug, Clone)]
struct CachedNews {
    fetched_at: Instant,
    fetched_at_utc: String,
    items: Vec<AlbionNewsItem>,
    source_label: String,
}

#[derive(Debug, Clone)]
struct CachedServerStatus {
    fetched_at: Instant,
    checked_at_utc: String,
    americas: RegionServerStatus,
    europe: RegionServerStatus,
    asia: RegionServerStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslateNewsPayload {
    pub cache_key: String,
    pub texts: Vec<String>,
    #[serde(default = "default_target_lang")]
    pub target_lang: String,
}

fn default_target_lang() -> String {
    "es".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TranslateNewsResult {
    pub texts: Vec<String>,
    pub cached: bool,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NewsArticleBodyResult {
    pub body_blocks: Vec<NewsBodyBlock>,
    pub image_url: Option<String>,
    pub source: String,
    pub is_spanish: bool,
    pub blocked: bool,
    pub cached: bool,
}

#[derive(Debug, Clone)]
struct CachedTranslation {
    texts: Vec<String>,
    provider: String,
}

type ChunkTranslationOutput = (Vec<(usize, String)>, &'static str);

const ARTICLE_BODY_CACHE_MAX_ENTRIES: usize = 64;
const NEWS_MAX_REDIRECTS: usize = 5;

fn is_trusted_news_redirect_host(host: &str) -> bool {
    let normalized = host.trim_end_matches('.').to_ascii_lowercase();
    normalized == "albiononline.com"
        || normalized.ends_with(".albiononline.com")
        || matches!(
            normalized.as_str(),
            "api.steampowered.com"
                | "store.steampowered.com"
                | "steamcommunity.com"
                | "translate.googleapis.com"
                | "clients5.google.com"
        )
}

fn is_allowed_news_redirect_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.domain().is_some_and(is_trusted_news_redirect_host)
}

fn trusted_news_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() > NEWS_MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        if is_allowed_news_redirect_url(attempt.url()) {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

pub struct AlbionNewsClient {
    http: Client,
    article_http: Client,
    status_http: Client,
    translate_http: Client,
    cache: Mutex<HashMap<Language, CachedNews>>,
    status_cache: Mutex<Option<CachedServerStatus>>,
    translation_cache: Mutex<HashMap<String, CachedTranslation>>,
    article_body_cache: Mutex<HashMap<String, NewsArticleBodyResult>>,
    steam_feed_cache: Mutex<Option<(Instant, Vec<AlbionNewsItem>)>>,
}

impl Default for AlbionNewsClient {
    fn default() -> Self {
        Self::new()
    }
}

impl AlbionNewsClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .default_headers(super::http::json_headers())
            .redirect(trusted_news_redirect_policy())
            .user_agent(NEWS_USER_AGENT)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(8))
            .build()
            .unwrap_or_else(|_| Client::new());

        let article_http = Client::builder()
            .default_headers(super::http::json_headers())
            .redirect(trusted_news_redirect_policy())
            .user_agent(NEWS_USER_AGENT)
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_else(|_| Client::new());

        let status_http = Client::builder()
            .default_headers(super::http::json_headers())
            .redirect(trusted_news_redirect_policy())
            .user_agent(NEWS_USER_AGENT)
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_else(|_| Client::new());

        // 10s per-request timeout so long multi-paragraph batches never time out prematurely.
        let translate_http = Client::builder()
            .default_headers(super::http::json_headers())
            .redirect(trusted_news_redirect_policy())
            .user_agent(NEWS_USER_AGENT)
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            http,
            article_http,
            status_http,
            translate_http,
            cache: Mutex::new(HashMap::new()),
            status_cache: Mutex::new(None),
            translation_cache: Mutex::new(HashMap::new()),
            article_body_cache: Mutex::new(HashMap::new()),
            steam_feed_cache: Mutex::new(None),
        }
    }

    pub async fn translate_texts(
        &self,
        payload: &TranslateNewsPayload,
    ) -> Result<TranslateNewsResult, String> {
        self.translate_texts_with_db(None, payload).await
    }

    pub async fn translate_texts_with_db(
        &self,
        db: Option<&Database>,
        payload: &TranslateNewsPayload,
    ) -> Result<TranslateNewsResult, String> {
        let target_lang = normalize_translate_target(&payload.target_lang);
        if payload.texts.is_empty() {
            return Ok(TranslateNewsResult {
                texts: Vec::new(),
                cached: true,
                provider: "none".to_string(),
            });
        }

        let capped: Vec<String> = payload
            .texts
            .iter()
            .take(120)
            .map(|s| s.replace(['\r', '\n'], " ").trim().to_string())
            .collect();

        let key = build_translation_cache_key(&target_lang, &payload.cache_key, &capped);

        // 1) In-memory hot cache
        if let Ok(guard) = self.translation_cache.lock() {
            if let Some(hit) = guard.get(&key) {
                if hit.texts.len() == capped.len() {
                    return Ok(TranslateNewsResult {
                        texts: hit.texts.clone(),
                        cached: true,
                        provider: hit.provider.clone(),
                    });
                }
            }
        }

        // 2) Persistent SQLite cache (instantaneous reopen across app restarts)
        if let Some(database) = db {
            if let Ok(Some(record)) = database.get_news_translation(&key) {
                if record.texts.len() == capped.len() {
                    self.store_translation_cache(
                        key.clone(),
                        record.texts.clone(),
                        &record.provider,
                    );
                    return Ok(TranslateNewsResult {
                        texts: record.texts,
                        cached: true,
                        provider: record.provider,
                    });
                }
            }
        }

        // 3) Resilient chunked translation (max concurrency 3, POST primary + clients5/MyMemory fallback per chunk)
        if let Ok((translated, provider)) = self
            .translate_batch_resilient_concurrent(&capped, &target_lang)
            .await
        {
            self.store_translation_cache(key.clone(), translated.clone(), provider);
            if let Some(database) = db {
                let _ = database.save_news_translation(
                    &key,
                    &target_lang,
                    provider,
                    &translated,
                );
            }
            return Ok(TranslateNewsResult {
                texts: translated,
                cached: false,
                provider: provider.to_string(),
            });
        }

        Err("No se pudo traducir este artículo ahora. Comprueba tu conexión e inténtalo más tarde.".to_string())
    }

    fn store_translation_cache(&self, key: String, texts: Vec<String>, provider: &str) {
        if let Ok(mut guard) = self.translation_cache.lock() {
            if guard.len() >= TRANSLATION_CACHE_MAX_ENTRIES {
                guard.clear();
            }
            guard.insert(
                key,
                CachedTranslation {
                    texts,
                    provider: provider.to_string(),
                },
            );
        }
    }

    fn store_article_body_cache(&self, url: String, result: NewsArticleBodyResult) {
        if let Ok(mut guard) = self.article_body_cache.lock() {
            if guard.len() >= ARTICLE_BODY_CACHE_MAX_ENTRIES {
                guard.clear();
            }
            guard.insert(url, result);
        }
    }

    /// On-demand full article reader fetcher for official `albiononline.com` announcements.
    /// 1) Checks in-memory and SQLite caches for instant reopen.
    /// 2) Fetches the article page directly with browser-like Accept / Accept-Language headers (6s timeout).
    /// 3) If Cloudflare blocks (403) or returns no substantial body, matches against Steam's official
    ///    AppID 761890 feed and translates to Spanish when appropriate.
    pub async fn fetch_article_body(
        &self,
        db: Option<&Database>,
        url: &str,
        title: &str,
    ) -> Result<NewsArticleBodyResult, String> {
        let clean_url = news_url(url).ok_or("Enlace de noticias no válido.")?;
        let wants_spanish = clean_url.to_ascii_lowercase().contains("/es/news/")
            || !clean_url.to_ascii_lowercase().contains("/en/news/");

        // 1) In-memory hot cache
        if let Ok(guard) = self.article_body_cache.lock() {
            if let Some(hit) = guard.get(&clean_url) {
                let mut out = hit.clone();
                out.cached = true;
                return Ok(out);
            }
        }

        // 2) Persistent SQLite cache (reject stale/corrupted cached bodies automatically)
        if let Some(database) = db {
            if let Ok(Some(record)) = database.get_news_article_body(&clean_url) {
                if let Ok(blocks) = serde_json::from_str::<Vec<NewsBodyBlock>>(&record.body_blocks_json) {
                    if has_substantial_article_body(&blocks) && is_clean_article_body(&blocks) {
                        let cached_res = NewsArticleBodyResult {
                            body_blocks: blocks,
                            image_url: record.image_url,
                            source: record.source,
                            is_spanish: record.is_spanish,
                            blocked: false,
                            cached: true,
                        };
                        self.store_article_body_cache(clean_url.clone(), cached_res.clone());
                        return Ok(cached_res);
                    }
                }
            }
        }

        // 3) Direct fetch of the official article page (6s timeout)
        let accept_lang = if wants_spanish {
            "es-ES,es;q=0.9,en;q=0.3"
        } else {
            "en-US,en;q=0.9"
        };

        let mut blocked = false;
        let mut discovered_image: Option<String> = None;

        if let Ok(resp) = self
            .article_http
            .get(&clean_url)
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            )
            .header(reqwest::header::ACCEPT_LANGUAGE, accept_lang)
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .send()
            .await
        {
            let status = resp.status();
            let cf_mitigated = resp.headers().get("cf-mitigated").is_some();
            if status.is_success() {
                if let Ok(html) = resp.text().await {
                    if is_cloudflare_challenge_html(&html) {
                        blocked = true;
                    } else {
                        discovered_image = extract_og_image_from_html(&html);
                        let blocks =
                            extract_article_body_from_html(&html, discovered_image.as_deref());
                        if has_substantial_article_body(&blocks) {
                            let res = NewsArticleBodyResult {
                                body_blocks: blocks,
                                image_url: discovered_image,
                                source: "albiononline.com".to_string(),
                                is_spanish: wants_spanish,
                                blocked: false,
                                cached: false,
                            };
                            self.persist_article_body(db, &clean_url, &res);
                            return Ok(res);
                        }
                    }
                }
            } else if status.as_u16() == 403 || cf_mitigated {
                blocked = true;
            }
        }

        // 4) Graceful Steam AppID 761890 announcement fallback
        let steam_items = self.fetch_steam_announcements_cached().await;
        if let Some(matched) = find_matching_steam_article(&steam_items, &clean_url, title) {
            if has_substantial_article_body(&matched.body_blocks) {
                let mut final_blocks = matched.body_blocks.clone();
                let mut is_spanish = false;
                if wants_spanish {
                    if let Ok(translated) = self
                        .translate_body_blocks(db, &matched.id, &final_blocks, "es")
                        .await
                    {
                        final_blocks = translated;
                        is_spanish = true;
                    }
                }
                let res = NewsArticleBodyResult {
                    body_blocks: final_blocks,
                    image_url: discovered_image.or_else(|| matched.image_url.clone()),
                    source: "Albion Online Official".to_string(),
                    is_spanish,
                    blocked: false,
                    cached: false,
                };
                self.persist_article_body(db, &clean_url, &res);
                return Ok(res);
            }
        }

        // 5) Clean compact fallback state so modal offers direct external button without looking broken
        Ok(NewsArticleBodyResult {
            body_blocks: Vec::new(),
            image_url: discovered_image,
            source: "albiononline.com".to_string(),
            is_spanish: wants_spanish,
            blocked,
            cached: false,
        })
    }

    fn persist_article_body(
        &self,
        db: Option<&Database>,
        url: &str,
        res: &NewsArticleBodyResult,
    ) {
        self.store_article_body_cache(url.to_string(), res.clone());
        if let Some(database) = db {
            if let Ok(json) = serde_json::to_string(&res.body_blocks) {
                let _ = database.save_news_article_body(
                    url,
                    res.image_url.as_deref(),
                    &res.source,
                    res.is_spanish,
                    &json,
                );
            }
        }
    }

    async fn fetch_steam_announcements_cached(&self) -> Vec<AlbionNewsItem> {
        if let Ok(guard) = self.steam_feed_cache.lock() {
            if let Some((fetched_at, items)) = guard.as_ref() {
                if fetched_at.elapsed() < NEWS_CACHE_TTL {
                    return items.clone();
                }
            }
        }

        if let Ok(resp) = self.article_http.get(STEAM_ALBION_NEWS_API_URL).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let parsed = parse_steam_news_json(&body, NEWS_LIMIT);
                    if !parsed.is_empty() {
                        if let Ok(mut guard) = self.steam_feed_cache.lock() {
                            *guard = Some((Instant::now(), parsed.clone()));
                        }
                        return parsed;
                    }
                }
            }
        }
        Vec::new()
    }

    async fn translate_body_blocks(
        &self,
        db: Option<&Database>,
        cache_key: &str,
        blocks: &[NewsBodyBlock],
        target_lang: &str,
    ) -> Result<Vec<NewsBodyBlock>, String> {
        let mut segments: Vec<String> = Vec::new();
        for block in blocks {
            match block {
                NewsBodyBlock::Heading { text } | NewsBodyBlock::Paragraph { text } => {
                    segments.push(text.clone());
                }
                NewsBodyBlock::List { items } => {
                    for li in items {
                        segments.push(li.clone());
                    }
                }
                NewsBodyBlock::Image { .. } => {}
            }
        }
        if segments.is_empty() {
            return Ok(blocks.to_vec());
        }

        let translated = self
            .translate_texts_with_db(
                db,
                &TranslateNewsPayload {
                    cache_key: format!("body-{cache_key}"),
                    texts: segments,
                    target_lang: target_lang.to_string(),
                },
            )
            .await?;

        let mut cursor = 0usize;
        let out = blocks
            .iter()
            .map(|block| match block {
                NewsBodyBlock::Heading { text } => {
                    let next = translated
                        .texts
                        .get(cursor)
                        .filter(|s| !s.is_empty())
                        .cloned()
                        .unwrap_or_else(|| text.clone());
                    cursor += 1;
                    NewsBodyBlock::Heading { text: next }
                }
                NewsBodyBlock::Paragraph { text } => {
                    let next = translated
                        .texts
                        .get(cursor)
                        .filter(|s| !s.is_empty())
                        .cloned()
                        .unwrap_or_else(|| text.clone());
                    cursor += 1;
                    NewsBodyBlock::Paragraph { text: next }
                }
                NewsBodyBlock::List { items } => {
                    let next_items = items
                        .iter()
                        .map(|li| {
                            let next = translated
                                .texts
                                .get(cursor)
                                .filter(|s| !s.is_empty())
                                .cloned()
                                .unwrap_or_else(|| li.clone());
                            cursor += 1;
                            next
                        })
                        .collect();
                    NewsBodyBlock::List { items: next_items }
                }
                NewsBodyBlock::Image { url } => NewsBodyBlock::Image { url: url.clone() },
            })
            .collect();

        Ok(out)
    }

    async fn translate_batch_resilient_concurrent(
        &self,
        segments: &[String],
        target_lang: &str,
    ) -> Result<(Vec<String>, &'static str), String> {
        let pieces = expand_segments_to_safe_pieces(segments, TRANSLATION_CHUNK_CHAR_BUDGET);
        if pieces.is_empty() {
            return Ok((vec![String::new(); segments.len()], "none"));
        }

        let chunks = build_piece_translation_chunks(
            &pieces,
            TRANSLATION_CHUNK_CHAR_BUDGET,
            TRANSLATION_CHUNK_MAX_ITEMS,
        );
        let mut piece_results = vec![String::new(); pieces.len()];
        let mut primary_provider: &'static str = "google-gtx";

        let mut join_set: JoinSet<Result<ChunkTranslationOutput, String>> = JoinSet::new();
        let mut chunk_iter = chunks.into_iter();
        let target_owned = target_lang.to_string();

        // Bounded concurrency window (max 3 concurrent requests)
        for _ in 0..TRANSLATION_MAX_CONCURRENCY {
            if let Some(chunk) = chunk_iter.next() {
                let client = self.translate_http.clone();
                let tl = target_owned.clone();
                join_set.spawn(async move { translate_chunk_with_fallbacks(client, chunk, tl).await });
            }
        }

        while let Some(joined) = join_set.join_next().await {
            let (chunk_out, used_provider) = joined.map_err(|e| e.to_string())??;
            if used_provider != "google-gtx" {
                primary_provider = used_provider;
            }
            for (piece_idx, translated_text) in chunk_out {
                if let Some(slot) = piece_results.get_mut(piece_idx) {
                    *slot = translated_text;
                }
            }
            if let Some(next_chunk) = chunk_iter.next() {
                let client = self.translate_http.clone();
                let tl = target_owned.clone();
                join_set.spawn(async move { translate_chunk_with_fallbacks(client, next_chunk, tl).await });
            }
        }

        let reassembled = reassemble_translated_pieces(segments.len(), &pieces, &piece_results);
        Ok((reassembled, primary_provider))
    }

    pub async fn fetch_news(
        &self,
        language: Language,
        force_refresh: bool,
        limit: usize,
    ) -> AlbionNewsResponse {
        let limit = limit.clamp(1, NEWS_LIMIT);

        if !force_refresh {
            if let Some(resp) = self.read_fresh_cache(language, limit) {
                return resp;
            }
        }

        if let Some((items, source_label)) = self.fetch_live_waterfall(language).await {
            let items = recent_news(items);
            let now_utc = Utc::now().to_rfc3339();
            if let Ok(mut guard) = self.cache.lock() {
                guard.insert(
                    language,
                    CachedNews {
                        fetched_at: Instant::now(),
                        fetched_at_utc: now_utc.clone(),
                        items: items.clone(),
                        source_label: source_label.clone(),
                    },
                );
            }
            return AlbionNewsResponse {
                items: items.into_iter().take(limit).collect(),
                cached: false,
                is_fallback: false,
                fetched_at_utc: now_utc,
                source_label,
            };
        }

        if let Some(stale) = self.read_stale_cache(language, limit) {
            return stale;
        }

        AlbionNewsResponse {
            items: fallback_news_items(language, limit),
            cached: false,
            is_fallback: true,
            fetched_at_utc: Utc::now().to_rfc3339(),
            source_label: "offline-fallback".to_string(),
        }
    }

    pub async fn fetch_server_status(&self, force_refresh: bool) -> AllServersStatusResponse {
        if !force_refresh {
            if let Ok(guard) = self.status_cache.lock() {
                if let Some(cached) = guard.as_ref() {
                    if cached.fetched_at.elapsed() < SERVER_STATUS_CACHE_TTL {
                        return AllServersStatusResponse {
                            americas: cached.americas.clone(),
                            europe: cached.europe.clone(),
                            asia: cached.asia.clone(),
                            cached: true,
                            checked_at_utc: cached.checked_at_utc.clone(),
                        };
                    }
                }
            }
        }

        let now_utc = Utc::now().to_rfc3339();
        let (americas, europe, asia) = tokio::join!(
            self.probe_region_status(AlbionServer::Americas, AMERICAS_STATUS_URLS, &now_utc),
            self.probe_region_status(AlbionServer::Europe, EUROPE_STATUS_URLS, &now_utc),
            self.probe_region_status(AlbionServer::Asia, ASIA_STATUS_URLS, &now_utc),
        );

        let any_known = americas.status != ServerAvailability::Unknown
            || europe.status != ServerAvailability::Unknown
            || asia.status != ServerAvailability::Unknown;

        if any_known {
            if let Ok(mut guard) = self.status_cache.lock() {
                *guard = Some(CachedServerStatus {
                    fetched_at: Instant::now(),
                    checked_at_utc: now_utc.clone(),
                    americas: americas.clone(),
                    europe: europe.clone(),
                    asia: asia.clone(),
                });
            }
        } else if let Ok(guard) = self.status_cache.lock() {
            if let Some(stale) = guard.as_ref() {
                return AllServersStatusResponse {
                    americas: stale.americas.clone(),
                    europe: stale.europe.clone(),
                    asia: stale.asia.clone(),
                    cached: true,
                    checked_at_utc: stale.checked_at_utc.clone(),
                };
            }
        }

        AllServersStatusResponse {
            americas,
            europe,
            asia,
            cached: false,
            checked_at_utc: now_utc,
        }
    }

    async fn probe_region_status(
        &self,
        server: AlbionServer,
        urls: &[&str],
        checked_at_utc: &str,
    ) -> RegionServerStatus {
        for url in urls {
            if let Ok(resp) = self.status_http.get(*url).send().await {
                if resp.status().is_success() {
                    if let Ok(body) = resp.text().await {
                        if let Some(parsed) =
                            parse_albion_server_status_json(server, &body, checked_at_utc)
                        {
                            return parsed;
                        }
                    }
                }
            }
        }
        RegionServerStatus {
            server,
            status: ServerAvailability::Unknown,
            raw_status: "unknown".to_string(),
            message: String::new(),
            checked_at_utc: checked_at_utc.to_string(),
        }
    }

    fn read_fresh_cache(&self, language: Language, limit: usize) -> Option<AlbionNewsResponse> {
        let guard = self.cache.lock().ok()?;
        let cached = guard.get(&language)?;
        if cached.fetched_at.elapsed() >= NEWS_CACHE_TTL {
            return None;
        }
        Some(AlbionNewsResponse {
            items: cached.items.iter().take(limit).cloned().collect(),
            cached: true,
            is_fallback: false,
            fetched_at_utc: cached.fetched_at_utc.clone(),
            source_label: cached.source_label.clone(),
        })
    }

    fn read_stale_cache(&self, language: Language, limit: usize) -> Option<AlbionNewsResponse> {
        let guard = self.cache.lock().ok()?;
        let cached = guard.get(&language)?;
        Some(AlbionNewsResponse {
            items: cached.items.iter().take(limit).cloned().collect(),
            cached: true,
            is_fallback: false,
            fetched_at_utc: cached.fetched_at_utc.clone(),
            source_label: cached.source_label.clone(),
        })
    }

    async fn fetch_live_waterfall(
        &self,
        language: Language,
    ) -> Option<(Vec<AlbionNewsItem>, String)> {
        // Cache a full edition even when the first caller requests a smaller slice.
        let fetch_cap = NEWS_LIMIT;
        let accept_lang = match language {
            Language::Es => "es-ES,es;q=0.95,en;q=0.3",
            Language::En => "en-US,en;q=0.9",
        };

        // 1) Official Albion Online localized news portal (https://albiononline.com/{es|en}/news).
        // When UI language is `es`, prioritize official Spanish announcements if directly reachable.
        // If Cloudflare gates albiononline.com with HTTP 403/cf-mitigated, short-circuit straight
        // to the official Steam Announcements feed without waiting on redundant gated RSS calls.
        let web_url = official_news_url(language);
        let mut albion_web_items: Vec<AlbionNewsItem> = Vec::new();
        let mut albion_origin_challenged = false;
        if let Ok(resp) = self
            .http
            .get(web_url)
            .header(
                reqwest::header::ACCEPT,
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            )
            .header(reqwest::header::ACCEPT_LANGUAGE, accept_lang)
            .send()
            .await
        {
            let status = resp.status();
            let cf_mitigated = resp.headers().get("cf-mitigated").is_some();
            if status.is_success() {
                if let Ok(body) = resp.text().await {
                    let mut parsed = parse_albion_web_news_html(&body, language, fetch_cap);
                    if !parsed.is_empty() {
                        // Enrich missing cover thumbnails & full article bodies concurrently
                        // from the official localized article pages.
                        self.enrich_albion_articles(&mut parsed, accept_lang).await;
                        if parsed.len() >= fetch_cap
                            && (language == Language::Es
                                || parsed.iter().any(|item| item.image_url.is_some()))
                        {
                            return Some((parsed, "albiononline.com".to_string()));
                        }
                        albion_web_items = parsed;
                    }
                }
            } else if status.as_u16() == 429 || (status.as_u16() == 403 && cf_mitigated) {
                albion_origin_challenged = true;
            }
        }

        // 2) Official Albion Online localized RSS feed if the origin is not challenge-gated.
        if !albion_origin_challenged && albion_web_items.len() < fetch_cap {
            let rss_url = match language {
                Language::Es => ALBION_RSS_ES_URL,
                Language::En => ALBION_RSS_URL,
            };
            if let Ok(resp) = self
                .http
                .get(rss_url)
                .header(
                    reqwest::header::ACCEPT,
                    "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8",
                )
                .header(reqwest::header::ACCEPT_LANGUAGE, accept_lang)
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(body) = resp.text().await {
                        let parsed = parse_rss_or_atom(&body, "albiononline.com", fetch_cap);
                        if !parsed.is_empty() {
                            let before = albion_web_items.len();
                            merge_unique_news_items(&mut albion_web_items, parsed, fetch_cap);
                            if albion_web_items.len() > before {
                                self.enrich_albion_articles(&mut albion_web_items[before..], accept_lang)
                                    .await;
                            }
                            if albion_web_items.len() >= fetch_cap
                                && (language == Language::Es
                                    || albion_web_items.iter().any(|item| item.image_url.is_some()))
                            {
                                return Some((albion_web_items, "albiononline.com".to_string()));
                            }
                        }
                    }
                }
            }
        }

        // 3) Sandbox Interactive's official Steam Announcements JSON API (AppID 761890).
        if let Ok(resp) = self.http.get(STEAM_ALBION_NEWS_API_URL).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let parsed = parse_steam_news_json(&body, fetch_cap);
                    if !parsed.is_empty() {
                        if albion_web_items.is_empty() {
                            return Some((parsed, "Albion Online Official".to_string()));
                        }
                        merge_unique_news_items(&mut albion_web_items, parsed, fetch_cap);
                        return Some((albion_web_items, "albiononline.com".to_string()));
                    }
                }
            }
        }

        // 4) Official Steam Announcements RSS fallback.
        if let Ok(resp) = self.http.get(STEAM_ALBION_RSS_URL).header(reqwest::header::ACCEPT, "application/rss+xml, application/xml").send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let parsed = parse_rss_or_atom(&body, "Albion Online Official", fetch_cap);
                    if !parsed.is_empty() {
                        if albion_web_items.is_empty() {
                            return Some((parsed, "Albion Online Official".to_string()));
                        }
                        merge_unique_news_items(&mut albion_web_items, parsed, fetch_cap);
                        return Some((albion_web_items, "albiononline.com".to_string()));
                    }
                }
            }
        }

        if !albion_web_items.is_empty() {
            return Some((albion_web_items, "albiononline.com".to_string()));
        }

        None
    }

    async fn enrich_albion_articles(&self, items: &mut [AlbionNewsItem], accept_lang: &'static str) {
        let targets: Vec<(usize, String, Option<String>, bool, bool)> = items
            .iter()
            .enumerate()
            .filter(|(_, item)| {
                news_url(&item.url).is_some()
                    && (item.image_url.is_none() || item.body_blocks.is_empty())
            })
            // Defer older bodies to fetch_article_body to bound concurrent requests.
            .take(8)
            .map(|(idx, item)| {
                (
                    idx,
                    item.url.clone(),
                    item.image_url.clone(),
                    item.image_url.is_none(),
                    item.body_blocks.is_empty(),
                )
            })
            .collect();

        if targets.is_empty() {
            return;
        }

        let mut handles = Vec::with_capacity(targets.len());
        for (idx, url, existing_img, need_img, need_body) in targets {
            let client = self.status_http.clone();
            handles.push(tokio::spawn(async move {
                let Ok(resp) = client
                    .get(&url)
                    .header(reqwest::header::ACCEPT, "text/html")
                    .header(reqwest::header::ACCEPT_LANGUAGE, accept_lang)
                    .send()
                    .await
                else {
                    return (idx, None, Vec::new());
                };
                if !resp.status().is_success() {
                    return (idx, None, Vec::new());
                }
                let Ok(html) = resp.text().await else {
                    return (idx, None, Vec::new());
                };
                let found_img = if need_img {
                    extract_og_image_from_html(&html)
                } else {
                    None
                };
                let effective_cover = found_img.as_deref().or(existing_img.as_deref());
                let body_blocks = if need_body {
                    extract_article_body_from_html(&html, effective_cover)
                } else {
                    Vec::new()
                };
                (idx, found_img, body_blocks)
            }));
        }

        for handle in handles {
            if let Ok((idx, found_img, body_blocks)) = handle.await {
                if let Some(slot) = items.get_mut(idx) {
                    if slot.image_url.is_none() && found_img.is_some() {
                        slot.image_url = found_img;
                    }
                    if slot.body_blocks.is_empty() && !body_blocks.is_empty() {
                        if slot.summary.is_empty() {
                            if let Some(NewsBodyBlock::Paragraph { text }) = body_blocks
                                .iter()
                                .find(|b| matches!(b, NewsBodyBlock::Paragraph { .. }))
                            {
                                slot.summary = build_clean_summary(text, 155);
                            }
                        }
                        slot.body_blocks = body_blocks;
                    }
                }
            }
        }
    }
}

fn normalize_news_url_key(url: &str) -> String {
    url.trim()
        .to_ascii_lowercase()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("www.")
        .trim_end_matches('/')
        .to_string()
}

fn recent_news(items: Vec<AlbionNewsItem>) -> Vec<AlbionNewsItem> {
    // All paths, including a direct Steam fallback, share the same deduplication.
    let mut edition = Vec::new();
    merge_unique_news_items(&mut edition, items, usize::MAX);
    edition.sort_by_cached_key(|item| {
        std::cmp::Reverse(DateTime::parse_from_rfc3339(&item.published_at_utc).ok())
    });
    edition.truncate(NEWS_LIMIT);
    edition
}

fn merge_unique_news_items(
    base: &mut Vec<AlbionNewsItem>,
    extra: Vec<AlbionNewsItem>,
    cap: usize,
) {
    for item in extra {
        if base.len() >= cap {
            break;
        }
        let candidate_url = normalize_news_url_key(&item.url);
        let candidate_title = collapse_whitespace(&item.title).to_ascii_lowercase();
        let is_dup = base.iter().any(|existing| {
            (!item.id.is_empty() && existing.id == item.id)
                || (!candidate_url.is_empty() && normalize_news_url_key(&existing.url) == candidate_url)
                || (!candidate_title.is_empty()
                    && collapse_whitespace(&existing.title).to_ascii_lowercase() == candidate_title)
        }) || (item.source != "albiononline.com"
            && base.iter().any(|existing| {
                existing.source == "albiononline.com" && find_matching_steam_article(
                    std::slice::from_ref(&item),
                    &existing.url,
                    &existing.title,
                )
                .is_some()
            }));
        if !is_dup {
            base.push(item);
        }
    }
}

pub fn official_news_url(language: Language) -> &'static str {
    match language {
        Language::Es => ALBION_NEWS_ES_URL,
        Language::En => ALBION_NEWS_EN_URL,
    }
}

#[derive(Debug, Deserialize)]
struct RawServerStatusPayload {
    #[serde(default)]
    status: String,
    #[serde(default)]
    message: String,
}

/// Parses Albion Online's official live server status JSON response:
/// `{ "status" : "online", "message" : "Server is online." }`.
pub fn parse_albion_server_status_json(
    server: AlbionServer,
    raw: &str,
    checked_at_utc: &str,
) -> Option<RegionServerStatus> {
    let trimmed = raw.trim().trim_start_matches('\u{feff}');
    if trimmed.is_empty() {
        return None;
    }
    let parsed: RawServerStatusPayload = serde_json::from_str(trimmed).ok()?;
    let raw_status = parsed.status.trim().to_ascii_lowercase();
    if raw_status.is_empty() {
        return None;
    }
    let status = match raw_status.as_str() {
        "online" | "up" | "ok" => ServerAvailability::Online,
        "offline" | "maintenance" | "starting" | "restarting" | "down" => {
            ServerAvailability::Maintenance
        }
        _ => ServerAvailability::Unknown,
    };
    Some(RegionServerStatus {
        server,
        status,
        raw_status,
        message: collapse_whitespace(&parsed.message),
        checked_at_utc: checked_at_utc.to_string(),
    })
}

/// Parses official Albion Online web news HTML from `https://albiononline.com/es/news`
/// or `https://albiononline.com/en/news`, extracting real titles, article URLs, dates,
/// and official artwork URLs (`assets.albiononline.com`).
pub fn parse_albion_web_news_html(
    html: &str,
    language: Language,
    limit: usize,
) -> Vec<AlbionNewsItem> {
    if html.trim().is_empty() || limit == 0 {
        return Vec::new();
    }

    let mut out: Vec<AlbionNewsItem> = Vec::new();
    let mut index_by_url: HashMap<String, usize> = HashMap::new();

    // Strategy 1: Parse structured <article> blocks first (cleanest semantic boundaries).
    let article_blocks = extract_tag_blocks(html, "article");
    for block in &article_blocks {
        if let Some(candidate) = extract_albion_news_card(block, language) {
            merge_albion_news_item(&mut out, &mut index_by_url, candidate);
            if out.len() >= limit {
                break;
            }
        }
    }

    // Strategy 2: Parse anchor cards (`<a ... href="/es/news/...">...</a>`) when pages
    // wrap news cards directly in <a> tags or sibling card wrappers.
    if out.len() < limit {
        let anchor_blocks = extract_anchor_elements(html);
        for (start_byte, end_byte, full_anchor, open_tag, inner_html) in anchor_blocks {
            let Some(raw_href) = extract_attr_value(&open_tag, "href") else {
                continue;
            };
            let Some(url) = normalize_albion_article_url(&raw_href, language) else {
                continue;
            };

            let mut image_url = extract_albion_artwork_url(&full_anchor);
            if image_url.is_none() {
                // Check tightly scoped surrounding container bytes for sibling thumbnail divs/imgs
                let win_start = floor_char_boundary(html, start_byte.saturating_sub(700));
                let win_end = ceil_char_boundary(html, (end_byte + 450).min(html.len()));
                let window = &html[win_start..win_end];
                image_url = extract_albion_artwork_url(window);
            }
            let title = extract_card_title(&inner_html, &open_tag);
            let published_at_utc = extract_card_date(&inner_html);
            let summary = extract_card_summary(&inner_html, &title);

            if title.is_empty() && image_url.is_none() {
                continue;
            }

            let slug = url
                .rsplit('/')
                .next()
                .unwrap_or("article")
                .to_ascii_lowercase();
            let category = infer_category(&title, "");

            let candidate = AlbionNewsItem {
                id: format!("albion-{}", slug),
                title,
                url,
                published_at_utc,
                summary,
                image_url,
                category,
                source: "albiononline.com".to_string(),
                body_blocks: Vec::new(),
            };
            merge_albion_news_item(&mut out, &mut index_by_url, candidate);
        }
    }

    out.into_iter()
        .filter(|item| !item.title.is_empty())
        .take(limit)
        .collect()
}

fn merge_albion_news_item(
    out: &mut Vec<AlbionNewsItem>,
    index_by_url: &mut HashMap<String, usize>,
    candidate: AlbionNewsItem,
) {
    if let Some(&idx) = index_by_url.get(&candidate.url) {
        let existing = &mut out[idx];
        if existing.title.is_empty() && !candidate.title.is_empty() {
            existing.title = candidate.title;
            existing.category = infer_category(&existing.title, "");
        }
        if existing.image_url.is_none() && candidate.image_url.is_some() {
            existing.image_url = candidate.image_url;
        }
        if existing.published_at_utc.is_empty() && !candidate.published_at_utc.is_empty() {
            existing.published_at_utc = candidate.published_at_utc;
        }
        if existing.summary.is_empty() && !candidate.summary.is_empty() {
            existing.summary = candidate.summary;
        }
        if existing.body_blocks.is_empty() && !candidate.body_blocks.is_empty() {
            existing.body_blocks = candidate.body_blocks;
        }
    } else {
        let idx = out.len();
        index_by_url.insert(candidate.url.clone(), idx);
        out.push(candidate);
    }
}

fn extract_albion_news_card(block: &str, language: Language) -> Option<AlbionNewsItem> {
    let url = extract_first_albion_article_url(block, language)?;
    let title = extract_card_title(block, "");
    if title.is_empty() {
        return None;
    }
    let image_url = extract_albion_artwork_url(block);
    let published_at_utc = extract_card_date(block);
    let summary = extract_card_summary(block, &title);
    let slug = url
        .rsplit('/')
        .next()
        .unwrap_or("article")
        .to_ascii_lowercase();
    let category = infer_category(&title, "");

    Some(AlbionNewsItem {
        id: format!("albion-{}", slug),
        title,
        url,
        published_at_utc,
        summary,
        image_url,
        category,
        source: "albiononline.com".to_string(),
        body_blocks: Vec::new(),
    })
}

fn extract_first_albion_article_url(block: &str, language: Language) -> Option<String> {
    let lower = block.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("<a") {
        let start = cursor + rel;
        let next = block[start + 2..].chars().next();
        if !matches!(next, Some(' ') | Some('\t') | Some('\n') | Some('\r') | Some('>')) {
            cursor = start + 2;
            continue;
        }
        let Some(end_rel) = block[start..].find('>') else {
            break;
        };
        let open_tag = &block[start..=start + end_rel];
        if let Some(href) = extract_attr_value(open_tag, "href") {
            if let Some(url) = normalize_albion_article_url(&href, language) {
                return Some(url);
            }
        }
        cursor = start + end_rel + 1;
    }
    None
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn extract_anchor_elements(html: &str) -> Vec<(usize, usize, String, String, String)> {
    let lower = html.to_ascii_lowercase();
    let mut results = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("<a") {
        let start = cursor + rel;
        let next = html[start + 2..].chars().next();
        if !matches!(next, Some(' ') | Some('\t') | Some('\n') | Some('\r') | Some('>')) {
            cursor = start + 2;
            continue;
        }
        let Some(open_end_rel) = html[start..].find('>') else {
            break;
        };
        let open_end = start + open_end_rel;
        let open_tag = &html[start..=open_end];
        let Some(close_rel) = lower[open_end + 1..].find("</a>") else {
            break;
        };
        let content_end = open_end + 1 + close_rel;
        let inner = &html[open_end + 1..content_end];
        let full = &html[start..content_end + 4];
        results.push((
            start,
            content_end + 4,
            full.to_string(),
            open_tag.to_string(),
            inner.to_string(),
        ));
        cursor = content_end + 4;
    }
    results
}

fn normalize_albion_article_url(raw_href: &str, language: Language) -> Option<String> {
    let decoded = decode_xml_entities(raw_href).trim().to_string();
    if decoded.is_empty() || decoded.starts_with('#') || decoded.starts_with("javascript:") {
        return None;
    }
    let clean = decoded
        .split('#')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("")
        .trim_end_matches('/');

    let path = if let Some(rest) = clean.strip_prefix("https://albiononline.com") {
        rest
    } else if let Some(rest) = clean.strip_prefix("http://albiononline.com") {
        rest
    } else if let Some(rest) = clean.strip_prefix("https://www.albiononline.com") {
        rest
    } else if let Some(rest) = clean.strip_prefix("http://www.albiononline.com") {
        rest
    } else if clean.starts_with('/') {
        clean
    } else {
        return None;
    };

    let (section, slug) = if let Some(s) = path
        .strip_prefix("/es/news/")
        .or_else(|| path.strip_prefix("/en/news/"))
        .or_else(|| path.strip_prefix("/news/"))
    {
        ("news", s)
    } else {
        let slug = path
            .strip_prefix("/es/video/")
            .or_else(|| path.strip_prefix("/en/video/"))
            .or_else(|| path.strip_prefix("/video/"))?;
        ("video", slug)
    };

    if slug.is_empty()
        || slug.contains('/')
        || slug.eq_ignore_ascii_case("page")
        || slug.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }

    let lang_prefix = match language {
        Language::Es => "es",
        Language::En => "en",
    };

    let canonical_path = if path.starts_with("/es/news/")
        || path.starts_with("/en/news/")
        || path.starts_with("/es/video/")
        || path.starts_with("/en/video/")
    {
        path.to_string()
    } else {
        format!("/{}/{}/{}", lang_prefix, section, slug)
    };

    sanitize_http_url(&format!("https://albiononline.com{}", canonical_path))
}

fn normalize_candidate_image_url(raw: &str) -> Option<String> {
    let expanded = expand_steam_clan_image_tokens(&decode_xml_entities(raw));
    let trimmed = expanded.trim();
    if trimmed.is_empty() || trimmed.starts_with("data:") {
        return None;
    }
    // Pick the first URL if srcset format ("url1 1x, url2 2x") and trim stray delimiters.
    let first = trimmed
        .split(',')
        .next()
        .unwrap_or("")
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | ')' | '[' | ']' | '<' | '>' | ';'));
    let normalized = if first.starts_with("//") {
        format!("https:{}", first)
    } else if first.starts_with("/uploads/") || first.starts_with("/assets/") {
        format!("https://albiononline.com{}", first)
    } else {
        first.to_string()
    };
    if is_likely_image_url(&normalized) {
        sanitize_http_url(&normalized)
    } else {
        None
    }
}

/// Extracts `<meta property="og:image" content="...">` or `<meta name="twitter:image" content="...">`.
pub fn extract_og_image_from_html(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("<meta") {
        let start = cursor + rel;
        let Some(end_rel) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + end_rel];
        let prop = extract_attr_value(tag, "property")
            .or_else(|| extract_attr_value(tag, "name"))
            .unwrap_or_default()
            .to_ascii_lowercase();
        if matches!(
            prop.as_str(),
            "og:image" | "og:image:secure_url" | "twitter:image" | "twitter:image:src"
        ) {
            if let Some(content) = extract_attr_value(tag, "content") {
                if let Some(clean) = normalize_candidate_image_url(&content) {
                    return Some(clean);
                }
            }
        }
        cursor = start + end_rel + 1;
    }
    None
}

fn extract_albion_artwork_url(block: &str) -> Option<String> {
    // 1) Look for explicit official assets.albiononline.com / steamstatic image URLs anywhere in attributes/styles/text.
    let decoded = expand_steam_clan_image_tokens(&decode_xml_entities(block));
    let lower = decoded.to_ascii_lowercase();
    for needle in [
        "https://assets.albiononline.com/",
        "http://assets.albiononline.com/",
        "//assets.albiononline.com/",
        "https://cdn.albiononline.com/",
        "//cdn.albiononline.com/",
        "https://clan.fastly.steamstatic.com/",
        "//clan.fastly.steamstatic.com/",
        "https://shared.fastly.steamstatic.com/",
        "//shared.fastly.steamstatic.com/",
        "https://clan.akamai.steamstatic.com/",
        "//clan.akamai.steamstatic.com/",
        "https://shared.akamai.steamstatic.com/",
        "//shared.akamai.steamstatic.com/",
        "https://images.steamusercontent.com/",
        "//images.steamusercontent.com/",
    ] {
        let mut cursor = 0usize;
        while let Some(rel) = lower[cursor..].find(needle) {
            let start = cursor + rel;
            let rest = &decoded[start..];
            let end = rest
                .find(|c: char| {
                    c.is_whitespace()
                        || matches!(c, '"' | '\'' | ')' | '<' | '>' | ',' | '[' | ']' | '\\')
                })
                .unwrap_or(rest.len());
            let candidate = &rest[..end];
            if let Some(clean) = normalize_candidate_image_url(candidate) {
                return Some(clean);
            }
            cursor = start + end.max(1);
        }
    }

    // 2) Fallback to <img / <source data-src / data-lazy-src / srcset / src> inside the card.
    for tag_prefix in ["<img", "<source"] {
        let mut cursor = 0usize;
        while let Some(rel) = lower[cursor..].find(tag_prefix) {
            let start = cursor + rel;
            let Some(end_rel) = decoded[start..].find('>') else {
                break;
            };
            let tag = &decoded[start..=start + end_rel];
            for attr in [
                "data-src",
                "data-lazy-src",
                "data-original",
                "data-srcset",
                "srcset",
                "src",
            ] {
                if let Some(val) = extract_attr_value(tag, attr) {
                    if let Some(clean) = normalize_candidate_image_url(&val) {
                        return Some(clean);
                    }
                }
            }
            cursor = start + end_rel + 1;
        }
    }

    None
}

fn is_likely_image_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    if lower.contains("avatar") || lower.contains("favicon") || lower.ends_with(".svg") {
        return false;
    }
    let without_query = lower.split('?').next().unwrap_or(&lower);
    without_query.ends_with(".jpg")
        || without_query.ends_with(".jpeg")
        || without_query.ends_with(".png")
        || without_query.ends_with(".webp")
        || lower.contains("assets.albiononline.com/uploads/")
        || lower.contains("steamstatic.com/images/")
        || lower.contains("images.steamusercontent.com/")
}

fn extract_card_title(block: &str, open_tag: &str) -> String {
    for tag in ["h1", "h2", "h3", "h4"] {
        if let Some(inner) = extract_first_tag_inner(block, tag) {
            let cleaned = collapse_whitespace(&strip_html_and_bbcode(&decode_xml_entities(&inner)));
            if cleaned.chars().count() >= 4 {
                return cleaned;
            }
        }
    }

    if !open_tag.is_empty() {
        for attr in ["title", "aria-label"] {
            if let Some(val) = extract_attr_value(open_tag, attr) {
                let cleaned = collapse_whitespace(&decode_xml_entities(&val));
                if cleaned.chars().count() >= 4 {
                    return cleaned;
                }
            }
        }
    }

    // Fallback: check <div/span class="...title..."> or <img alt="...">
    let lower = block.to_ascii_lowercase();
    for attr in ["alt", "title"] {
        if let Some(pos) = lower.find("<img") {
            if let Some(end_rel) = block[pos..].find('>') {
                let tag = &block[pos..=pos + end_rel];
                if let Some(val) = extract_attr_value(tag, attr) {
                    let cleaned = collapse_whitespace(&decode_xml_entities(&val));
                    if cleaned.chars().count() >= 6 {
                        return cleaned;
                    }
                }
            }
        }
    }

    let plain = collapse_whitespace(&strip_html_and_bbcode(&decode_xml_entities(block)));
    if plain.chars().count() >= 6 && plain.chars().count() <= 140 {
        return plain;
    }

    String::new()
}

fn extract_card_summary(block: &str, title: &str) -> String {
    if let Some(p_inner) = extract_first_tag_inner(block, "p") {
        let candidate = build_clean_summary(&p_inner, 155);
        if !candidate.is_empty() && candidate != title {
            return candidate;
        }
    }
    String::new()
}

fn extract_card_date(block: &str) -> String {
    let lower = block.to_ascii_lowercase();
    if let Some(pos) = lower.find("<time") {
        if let Some(end_rel) = block[pos..].find('>') {
            let open_tag = &block[pos..=pos + end_rel];
            if let Some(dt_attr) = extract_attr_value(open_tag, "datetime") {
                let normalized = normalize_human_or_iso_date(&dt_attr);
                if !normalized.is_empty() {
                    return normalized;
                }
            }
            if let Some(inner) = extract_first_tag_inner(&block[pos..], "time") {
                let normalized = normalize_human_or_iso_date(&inner);
                if !normalized.is_empty() {
                    return normalized;
                }
            }
        }
    }

    // Scan text fragments for YYYY-MM-DD, DD.MM.YYYY, or Spanish/English month dates
    let stripped = collapse_whitespace(&strip_html_and_bbcode(&decode_xml_entities(block)));
    find_date_in_text(&stripped).unwrap_or_default()
}

fn normalize_human_or_iso_date(raw: &str) -> String {
    let trimmed = collapse_whitespace(&strip_html_and_bbcode(&decode_xml_entities(raw)));
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(&trimmed) {
        return dt.with_timezone(&Utc).to_rfc3339();
    }
    if let Ok(dt) = DateTime::parse_from_rfc2822(&trimmed) {
        return dt.with_timezone(&Utc).to_rfc3339();
    }
    if let Ok(date) = NaiveDate::parse_from_str(&trimmed, "%Y-%m-%d") {
        return Utc
            .from_utc_datetime(&date.and_hms_opt(12, 0, 0).unwrap_or_default())
            .to_rfc3339();
    }
    if let Ok(date) = NaiveDate::parse_from_str(&trimmed, "%d.%m.%Y") {
        return Utc
            .from_utc_datetime(&date.and_hms_opt(12, 0, 0).unwrap_or_default())
            .to_rfc3339();
    }
    find_date_in_text(&trimmed).unwrap_or_default()
}

fn parse_month_token(tok: &str) -> Option<u32> {
    let clean = tok
        .trim_matches(|c: char| !c.is_alphabetic())
        .to_ascii_lowercase();
    match clean.as_str() {
        "jan" | "january" | "ene" | "enero" => Some(1),
        "feb" | "february" | "febrero" => Some(2),
        "mar" | "march" | "marzo" => Some(3),
        "apr" | "april" | "abr" | "abril" => Some(4),
        "may" | "mayo" => Some(5),
        "jun" | "june" | "junio" => Some(6),
        "jul" | "july" | "julio" => Some(7),
        "aug" | "august" | "ago" | "agosto" => Some(8),
        "sep" | "sept" | "september" | "septiembre" | "setiembre" => Some(9),
        "oct" | "october" | "octubre" => Some(10),
        "nov" | "november" | "noviembre" => Some(11),
        "dec" | "december" | "dic" | "diciembre" => Some(12),
        _ => None,
    }
}

fn find_date_in_text(text: &str) -> Option<String> {
    let tokens: Vec<&str> = text.split_whitespace().collect();
    for tok in &tokens {
        let clean = tok.trim_matches(|c: char| matches!(c, ',' | '.' | ';' | '(' | ')'));
        if clean.len() == 10 {
            if let Ok(date) = NaiveDate::parse_from_str(clean, "%Y-%m-%d") {
                return Some(
                    Utc.from_utc_datetime(&date.and_hms_opt(12, 0, 0)?)
                        .to_rfc3339(),
                );
            }
            if let Ok(date) = NaiveDate::parse_from_str(clean, "%d.%m.%Y") {
                return Some(
                    Utc.from_utc_datetime(&date.and_hms_opt(12, 0, 0)?)
                        .to_rfc3339(),
                );
            }
        }
    }

    // Match "22 dic 2026" / "22 de diciembre de 2026" / "Dec 22, 2026"
    for i in 0..tokens.len() {
        let Some(month) = parse_month_token(tokens[i]) else {
            continue;
        };
        // Pattern A: "<day> [de] <month> [de] <year>"
        let day_before = i
            .checked_sub(1)
            .and_then(|idx| {
                if tokens[idx].eq_ignore_ascii_case("de") {
                    idx.checked_sub(1)
                } else {
                    Some(idx)
                }
            })
            .and_then(|idx| {
                tokens[idx]
                    .trim_matches(|c: char| !c.is_ascii_digit())
                    .parse::<u32>()
                    .ok()
            });
        let year_after = (i + 1..tokens.len().min(i + 4)).find_map(|idx| {
            let clean = tokens[idx].trim_matches(|c: char| !c.is_ascii_digit());
            if clean.len() == 4 {
                clean.parse::<i32>().ok().filter(|y| (2015..=2040).contains(y))
            } else {
                None
            }
        });
        if let (Some(day), Some(year)) = (day_before, year_after) {
            if let Some(date) = NaiveDate::from_ymd_opt(year, month, day) {
                return Some(
                    Utc.from_utc_datetime(&date.and_hms_opt(12, 0, 0)?)
                        .to_rfc3339(),
                );
            }
        }

        // Pattern B: "<month> <day>, <year>"
        let day_after = tokens.get(i + 1).and_then(|tok| {
            tok.trim_matches(|c: char| !c.is_ascii_digit())
                .parse::<u32>()
                .ok()
                .filter(|d| (1..=31).contains(d))
        });
        let year_after_b = tokens.get(i + 2).and_then(|tok| {
            let clean = tok.trim_matches(|c: char| !c.is_ascii_digit());
            if clean.len() == 4 {
                clean.parse::<i32>().ok().filter(|y| (2015..=2040).contains(y))
            } else {
                None
            }
        });
        if let (Some(day), Some(year)) = (day_after, year_after_b) {
            if let Some(date) = NaiveDate::from_ymd_opt(year, month, day) {
                return Some(
                    Utc.from_utc_datetime(&date.and_hms_opt(12, 0, 0)?)
                        .to_rfc3339(),
                );
            }
        }
    }

    None
}

#[derive(Debug, Deserialize)]
struct SteamNewsEnvelope {
    appnews: Option<SteamAppNews>,
}

#[derive(Debug, Deserialize)]
struct SteamAppNews {
    #[serde(default)]
    newsitems: Vec<SteamNewsRawItem>,
}

#[derive(Debug, Deserialize)]
struct SteamNewsRawItem {
    #[serde(default)]
    gid: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    contents: String,
    #[serde(default)]
    feedlabel: String,
    #[serde(default)]
    date: i64,
}

/// Parses Sandbox Interactive's official Steam Announcements JSON payload.
pub fn parse_steam_news_json(raw: &str, limit: usize) -> Vec<AlbionNewsItem> {
    let Ok(envelope) = serde_json::from_str::<SteamNewsEnvelope>(raw) else {
        return Vec::new();
    };
    let Some(appnews) = envelope.appnews else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in appnews.newsitems.into_iter() {
        let title = collapse_whitespace(&decode_xml_entities(&item.title));
        let url = news_url(&item.url);
        if title.is_empty() || url.is_none() {
            continue;
        }
        let image_url = extract_image_from_text(&item.contents);
        let summary = build_clean_summary(&item.contents, 155);
        let body_blocks = parse_article_body_blocks(&item.contents, image_url.as_deref());
        let published_at_utc = DateTime::from_timestamp(item.date, 0)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_default();
        let category = infer_category(&title, &item.feedlabel);
        let id = if item.gid.trim().is_empty() {
            format!("steam-{}", out.len() + 1)
        } else {
            format!("steam-{}", item.gid.trim())
        };

        out.push(AlbionNewsItem {
            id,
            title,
            url: url.unwrap_or_default(),
            published_at_utc,
            summary,
            image_url,
            category,
            source: "Albion Online".to_string(),
            body_blocks,
        });

        if out.len() >= limit {
            break;
        }
    }

    out
}

/// Parses RSS 2.0 (`<item>`) or Atom (`<entry>`) XML feeds into normalized Albion news entries.
pub fn parse_rss_or_atom(xml: &str, source: &str, limit: usize) -> Vec<AlbionNewsItem> {
    let mut blocks = extract_tag_blocks(xml, "item");
    if blocks.is_empty() {
        blocks = extract_tag_blocks(xml, "entry");
    }

    let mut out = Vec::new();
    for (idx, block) in blocks.into_iter().enumerate() {
        let raw_title = extract_first_tag_inner(&block, "title").unwrap_or_default();
        let title = collapse_whitespace(&decode_xml_entities(&strip_cdata(&raw_title)));
        if title.is_empty() {
            continue;
        }

        let raw_link = extract_first_tag_inner(&block, "link")
            .map(|s| decode_xml_entities(&strip_cdata(&s)))
            .filter(|s| !s.trim().is_empty())
            .or_else(|| extract_link_href(&block))
            .unwrap_or_default();

        let Some(url) = news_url(&raw_link) else {
            continue;
        };

        let raw_date = extract_first_tag_inner(&block, "pubDate")
            .or_else(|| extract_first_tag_inner(&block, "published"))
            .or_else(|| extract_first_tag_inner(&block, "updated"))
            .unwrap_or_default();
        let published_at_utc = normalize_feed_date(&strip_cdata(&raw_date));

        let raw_desc = extract_first_tag_inner(&block, "content:encoded")
            .or_else(|| extract_first_tag_inner(&block, "description"))
            .or_else(|| extract_first_tag_inner(&block, "summary"))
            .or_else(|| extract_first_tag_inner(&block, "content"))
            .unwrap_or_default();
        let desc_decoded = decode_xml_entities(&strip_cdata(&raw_desc));

        let image_url = extract_enclosure_or_media_image(&block)
            .or_else(|| extract_image_from_text(&desc_decoded));

        let summary = build_clean_summary(&desc_decoded, 155);
        let body_blocks = parse_article_body_blocks(&desc_decoded, image_url.as_deref());
        let raw_category = extract_first_tag_inner(&block, "category")
            .map(|c| collapse_whitespace(&decode_xml_entities(&strip_cdata(&c))))
            .unwrap_or_default();
        let category = infer_category(&title, &raw_category);

        let raw_guid = extract_first_tag_inner(&block, "guid")
            .or_else(|| extract_first_tag_inner(&block, "id"))
            .map(|g| strip_cdata(&g).trim().to_string())
            .filter(|g| !g.is_empty())
            .unwrap_or_else(|| format!("rss-{}", idx + 1));

        out.push(AlbionNewsItem {
            id: raw_guid,
            title,
            url,
            published_at_utc,
            summary,
            image_url,
            category,
            source: source.to_string(),
            body_blocks,
        });

        if out.len() >= limit {
            break;
        }
    }

    out
}

/// Curated offline/error fallback entries pointing to official Albion Online resources.
/// Never assigns fake/recycled local artwork as news thumbnails.
pub fn fallback_news_items(language: Language, limit: usize) -> Vec<AlbionNewsItem> {
    let is_es = language == Language::Es;
    let news_root = official_news_url(language);
    let items = vec![
        AlbionNewsItem {
            id: "fallback-albion-news".to_string(),
            title: if is_es {
                "Albion Online · Portal Oficial de Noticias".to_string()
            } else {
                "Albion Online · Official News Portal".to_string()
            },
            url: news_root.to_string(),
            published_at_utc: String::new(),
            summary: if is_es {
                "Últimos anuncios, eventos de temporada, desafíos mensuales y novedades oficiales de Sandbox Interactive.".to_string()
            } else {
                "Latest announcements, guild seasons, monthly challenges, and official updates from Sandbox Interactive.".to_string()
            },
            image_url: None,
            category: if is_es { "Oficial" } else { "Official" }.to_string(),
            source: "albiononline.com".to_string(),
            body_blocks: vec![NewsBodyBlock::Paragraph {
                text: if is_es {
                    "Sin conexión temporal al feed en vivo. Puedes actualizar más tarde o abrir el portal oficial de noticias de Albion Online.".to_string()
                } else {
                    "Live news feed temporarily unavailable. You can refresh later or open the official Albion Online news portal.".to_string()
                },
            }],
        },
        AlbionNewsItem {
            id: "fallback-albion-changelog".to_string(),
            title: if is_es {
                "Notas de Parche y Balance de Combate".to_string()
            } else {
                "Patch Notes & Combat Balance".to_string()
            },
            url: "https://albiononline.com/changelog".to_string(),
            published_at_utc: String::new(),
            summary: if is_es {
                "Consulta los cambios más recientes de armas, armaduras, economía y ajustes de regiones.".to_string()
            } else {
                "Review the latest weapon, armor, economy, and regional balance updates.".to_string()
            },
            image_url: None,
            category: if is_es { "Parches" } else { "Patches" }.to_string(),
            source: "albiononline.com".to_string(),
            body_blocks: vec![NewsBodyBlock::Paragraph {
                text: if is_es {
                    "Consulta las notas de parche y ajustes de balance más recientes directamente en el portal oficial.".to_string()
                } else {
                    "Review the latest official patch notes and combat balance adjustments on albiononline.com.".to_string()
                },
            }],
        },
        AlbionNewsItem {
            id: "fallback-albion-seasons".to_string(),
            title: if is_es {
                "Temporadas de Gremios y Clasificaciones".to_string()
            } else {
                "Guild Seasons & Leaderboards".to_string()
            },
            url: news_root.to_string(),
            published_at_utc: String::new(),
            summary: if is_es {
                "Calendario de días de invasión, territorios, castillos y recompensas de temporada.".to_string()
            } else {
                "Invasion Day schedule, territories, castles, and seasonal guild rewards.".to_string()
            },
            image_url: None,
            category: if is_es { "Temporada" } else { "Season" }.to_string(),
            source: "albiononline.com".to_string(),
            body_blocks: vec![NewsBodyBlock::Paragraph {
                text: if is_es {
                    "Revisa el calendario de invasiones, territorios y recompensas de temporada de Albion Online.".to_string()
                } else {
                    "Check the Albion Online Invasion Day schedule, territories, and seasonal guild rewards.".to_string()
                },
            }],
        },
        AlbionNewsItem {
            id: "fallback-albion-wiki".to_string(),
            title: if is_es {
                "Wiki Oficial y Guías de Albion Online".to_string()
            } else {
                "Official Albion Online Wiki & Guides".to_string()
            },
            url: "https://wiki.albiononline.com".to_string(),
            published_at_utc: String::new(),
            summary: if is_es {
                "Referencia comunitaria de builds, mazmorras avalonianas, caminos de Avalon y mecánicas.".to_string()
            } else {
                "Community reference for builds, Avalonian dungeons, Roads of Avalon, and game mechanics.".to_string()
            },
            image_url: None,
            category: if is_es { "Comunidad" } else { "Community" }.to_string(),
            source: "wiki.albiononline.com".to_string(),
            body_blocks: vec![NewsBodyBlock::Paragraph {
                text: if is_es {
                    "Explora guías comunitarias sobre builds, mazmorras avalonianas, economía y mecánicas.".to_string()
                } else {
                    "Explore community guides covering builds, Avalonian dungeons, economy, and game mechanics.".to_string()
                },
            }],
        },
    ];
    items.into_iter().take(limit).collect()
}

fn extract_tag_blocks(xml: &str, tag: &str) -> Vec<String> {
    let open_prefix = format!("<{}", tag);
    let close_tag = format!("</{}>", tag);
    let lower = xml.to_ascii_lowercase();
    let lower_open = open_prefix.to_ascii_lowercase();
    let lower_close = close_tag.to_ascii_lowercase();
    let mut blocks = Vec::new();
    let mut cursor = 0usize;

    while let Some(rel_start) = lower[cursor..].find(&lower_open) {
        let start = cursor + rel_start;
        let after_name = start + lower_open.len();
        let next_char = xml[after_name..].chars().next();
        if !matches!(next_char, Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r')) {
            cursor = after_name;
            continue;
        }
        let Some(open_end_rel) = xml[after_name..].find('>') else {
            break;
        };
        let content_start = after_name + open_end_rel + 1;
        let Some(close_rel) = lower[content_start..].find(&lower_close) else {
            break;
        };
        let content_end = content_start + close_rel;
        blocks.push(xml[content_start..content_end].to_string());
        cursor = content_end + lower_close.len();
    }

    blocks
}

fn extract_first_tag_inner(block: &str, tag: &str) -> Option<String> {
    extract_tag_blocks(block, tag).into_iter().next()
}

fn extract_link_href(block: &str) -> Option<String> {
    let mut cursor = 0usize;
    while let Some(rel) = block[cursor..].find("<link") {
        let start = cursor + rel;
        let end = block[start..].find('>')? + start;
        let tag_str = &block[start..=end];
        if let Some(href) = extract_attr_value(tag_str, "href") {
            let decoded = decode_xml_entities(&href);
            if !decoded.trim().is_empty() {
                return Some(decoded);
            }
        }
        cursor = end + 1;
    }
    None
}

fn expand_steam_clan_image_tokens(raw: &str) -> String {
    raw.replace("{STEAM_CLAN_IMAGE}/", STEAM_CLAN_IMAGE_CDN)
        .replace(
            "{STEAM_CLAN_IMAGE}",
            STEAM_CLAN_IMAGE_CDN.trim_end_matches('/'),
        )
}

fn extract_enclosure_or_media_image(block: &str) -> Option<String> {
    let lower = block.to_ascii_lowercase();
    for tag_prefix in ["<media:content", "<media:thumbnail", "<enclosure"] {
        let mut cursor = 0usize;
        while let Some(rel) = lower[cursor..].find(tag_prefix) {
            let start = cursor + rel;
            let Some(end_rel) = block[start..].find('>') else {
                break;
            };
            let tag_str = &block[start..=start + end_rel];
            if let Some(url) = extract_attr_value(tag_str, "url") {
                let expanded = expand_steam_clan_image_tokens(&decode_xml_entities(&url));
                if let Some(clean) = normalize_candidate_image_url(&expanded)
                    .or_else(|| sanitize_http_url(&expanded))
                {
                    return Some(clean);
                }
            }
            cursor = start + end_rel + 1;
        }
    }
    None
}

fn extract_attr_value(tag: &str, attr: &str) -> Option<String> {
    let lower_tag = tag.to_ascii_lowercase();
    let lower_attr = attr.to_ascii_lowercase();
    for quote in ['"', '\''] {
        let needle = format!("{}={}", lower_attr, quote);
        if let Some(idx) = lower_tag.find(&needle) {
            let val_start = idx + needle.len();
            if let Some(end_rel) = tag[val_start..].find(quote) {
                return Some(tag[val_start..val_start + end_rel].to_string());
            }
        }
    }
    None
}

fn extract_image_from_text(raw: &str) -> Option<String> {
    let expanded = expand_steam_clan_image_tokens(&decode_xml_entities(raw));
    let lower = expanded.to_ascii_lowercase();

    // 1) Steam BBCode [img]...[/img] or [img src="..."]
    let mut bb_cursor = 0usize;
    while let Some(rel) = lower[bb_cursor..].find("[img") {
        let start = bb_cursor + rel;
        let Some(open_end_rel) = expanded[start..].find(']') else {
            break;
        };
        let open_tag = &expanded[start..=start + open_end_rel];
        if let Some(src) = extract_attr_value(open_tag, "src") {
            if let Some(url) = normalize_candidate_image_url(&src) {
                return Some(url);
            }
        }
        let content_start = start + open_end_rel + 1;
        if let Some(end_rel) = lower[content_start..].find("[/img]") {
            let candidate = expanded[content_start..content_start + end_rel].trim();
            if let Some(url) = normalize_candidate_image_url(candidate) {
                return Some(url);
            }
            bb_cursor = content_start + end_rel + 6;
        } else {
            bb_cursor = content_start;
        }
    }

    // 2) HTML <img ... data-src / src="...">
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("<img") {
        let start = cursor + rel;
        let Some(end_rel) = expanded[start..].find('>') else {
            break;
        };
        let tag = &expanded[start..=start + end_rel];
        for attr in ["data-src", "data-lazy-src", "srcset", "src"] {
            if let Some(src) = extract_attr_value(tag, attr) {
                if let Some(url) = normalize_candidate_image_url(&src) {
                    return Some(url);
                }
            }
        }
        cursor = start + end_rel + 1;
    }

    // 3) Direct assets.albiononline.com / Steam CDN artwork URL embedded in text
    extract_albion_artwork_url(&expanded)
}

fn strip_cdata(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(inner) = trimmed
        .strip_prefix("<![CDATA[")
        .and_then(|s| s.strip_suffix("]]>"))
    {
        inner.to_string()
    } else {
        trimmed.to_string()
    }
}

fn decode_xml_entities(input: &str) -> String {
    let named = input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
        .replace("&ndash;", "–")
        .replace("&mdash;", "—")
        .replace("&lsquo;", "‘")
        .replace("&rsquo;", "’")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&hellip;", "…")
        .replace("&aacute;", "á")
        .replace("&eacute;", "é")
        .replace("&iacute;", "í")
        .replace("&oacute;", "ó")
        .replace("&uacute;", "ú")
        .replace("&ntilde;", "ñ")
        .replace("&uuml;", "ü")
        .replace("&Aacute;", "Á")
        .replace("&Eacute;", "É")
        .replace("&Iacute;", "Í")
        .replace("&Oacute;", "Ó")
        .replace("&Uacute;", "Ú")
        .replace("&Ntilde;", "Ñ")
        .replace("&Uuml;", "Ü")
        .replace("&iquest;", "¿")
        .replace("&iexcl;", "¡")
        .replace("&laquo;", "«")
        .replace("&raquo;", "»")
        .replace("&copy;", "©")
        .replace("&reg;", "®")
        .replace("&trade;", "™")
        .replace("&#8217;", "’")
        .replace("&#8216;", "‘")
        .replace("&#8220;", "“")
        .replace("&#8221;", "”")
        .replace("&#8211;", "–")
        .replace("&#8212;", "—")
        .replace("&#8230;", "…");

    decode_numeric_html_entities(&named)
}

fn decode_numeric_html_entities(input: &str) -> String {
    if !input.contains("&#") {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    while let Some(rel) = input[cursor..].find("&#") {
        let start = cursor + rel;
        out.push_str(&input[cursor..start]);
        let rest = &input[start + 2..];
        if let Some(semi_rel) = rest.find(';') {
            if semi_rel > 0 && semi_rel <= 8 {
                let code_str = &rest[..semi_rel];
                let parsed = if let Some(hex) = code_str
                    .strip_prefix('x')
                    .or_else(|| code_str.strip_prefix('X'))
                {
                    u32::from_str_radix(hex, 16).ok()
                } else {
                    code_str.parse::<u32>().ok()
                };
                if let Some(ch) = parsed.and_then(char::from_u32) {
                    if ch == '\u{00a0}' {
                        out.push(' ');
                    } else if !ch.is_control() {
                        out.push(ch);
                    }
                    cursor = start + 2 + semi_rel + 1;
                    continue;
                }
            }
        }
        out.push_str("&#");
        cursor = start + 2;
    }
    out.push_str(&input[cursor..]);
    out
}

fn remove_bbcode_media_blocks(raw: &str) -> String {
    let mut current = raw.to_string();
    for tag in ["img", "previewyoutube", "youtube", "video"] {
        let open_pat = format!("[{}", tag);
        let close_pat = format!("[/{}]", tag);
        loop {
            let lower = current.to_ascii_lowercase();
            let Some(start) = lower.find(&open_pat) else {
                break;
            };
            let after_name = start + open_pat.len();
            let next_ch = current[after_name..].chars().next();
            if !matches!(next_ch, Some(']') | Some(' ') | Some('=')) {
                break;
            }
            let Some(close_rel) = lower[after_name..].find(&close_pat) else {
                // Unclosed media tag: strip up to the closing ']' of the opening tag if present.
                if let Some(end_bracket) = current[after_name..].find(']') {
                    current.replace_range(start..=after_name + end_bracket, " ");
                    continue;
                }
                break;
            };
            let end = after_name + close_rel + close_pat.len();
            current.replace_range(start..end, " ");
        }
    }
    current
}

fn strip_html_and_bbcode(raw: &str) -> String {
    let without_media = remove_bbcode_media_blocks(raw);
    let mut out = String::with_capacity(without_media.len());
    let mut in_angle = false;
    let mut in_bracket = false;

    for ch in without_media.chars() {
        match ch {
            '<' => {
                in_angle = true;
                out.push(' ');
            }
            '>' if in_angle => {
                in_angle = false;
            }
            '[' if !in_angle => {
                in_bracket = true;
                out.push(' ');
            }
            ']' if in_bracket => {
                in_bracket = false;
            }
            _ if !in_angle && !in_bracket => out.push(ch),
            _ => {}
        }
    }

    out
}

fn is_raw_url_or_media_token(token: &str) -> bool {
    let cleaned = token
        .trim_matches(|c: char| matches!(c, '(' | ')' | '<' | '>' | '"' | '\'' | ',' | ';'))
        .to_ascii_lowercase();
    if cleaned.is_empty() {
        return false;
    }
    if cleaned.starts_with("http://")
        || cleaned.starts_with("https://")
        || cleaned.starts_with("//")
        || cleaned.starts_with("www.")
        || cleaned.contains("{steam_clan_image}")
        || cleaned.contains("assets.albiononline.com/")
        || cleaned.contains("cdn.albiononline.com/")
        || cleaned.contains("steamstatic.com/")
        || cleaned.contains("steamusercontent.com/")
    {
        return true;
    }
    let without_query = cleaned.split('?').next().unwrap_or(&cleaned);
    (without_query.contains('/') || without_query.contains('.'))
        && (without_query.ends_with(".jpg")
            || without_query.ends_with(".jpeg")
            || without_query.ends_with(".png")
            || without_query.ends_with(".webp")
            || without_query.ends_with(".gif"))
}

fn strip_raw_urls_from_text(input: &str) -> String {
    input
        .split_whitespace()
        .filter(|tok| !is_raw_url_or_media_token(tok))
        .collect::<Vec<_>>()
        .join(" ")
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn build_clean_summary(raw: &str, max_chars: usize) -> String {
    let decoded = decode_xml_entities(raw);
    let stripped = strip_html_and_bbcode(&decoded);
    let collapsed = strip_raw_urls_from_text(&stripped);
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let truncated: String = collapsed.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", truncated.trim_end())
}

fn strip_html_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0usize;
    while let Some(rel) = raw[cursor..].find("<!--") {
        let start = cursor + rel;
        out.push_str(&raw[cursor..start]);
        let after = start + 4;
        if let Some(end_rel) = raw[after..].find("-->") {
            cursor = after + end_rel + 3;
        } else {
            return out;
        }
    }
    out.push_str(&raw[cursor..]);
    out
}

fn find_tag_close_gt(raw: &str, start: usize) -> Option<usize> {
    let bytes = raw.as_bytes();
    let mut i = start;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(q) => {
                if b == q {
                    quote = None;
                }
            }
            None => {
                if b == b'"' || b == b'\'' {
                    quote = Some(b);
                } else if b == b'>' {
                    return Some(i);
                }
            }
        }
        i += 1;
    }
    None
}

fn is_tag_name_boundary(raw: &str, pos: usize) -> bool {
    matches!(
        raw.as_bytes().get(pos).copied(),
        Some(b'>') | Some(b'/') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r')
    )
}

fn find_balanced_element_end(lower: &str, raw: &str, tag: &str, open_end_gt: usize) -> usize {
    let open_tag_slice = &raw[..=open_end_gt];
    let trimmed_open = open_tag_slice.trim_end_matches('>').trim_end();
    if trimmed_open.ends_with('/') {
        return open_end_gt + 1;
    }

    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}");
    let mut depth: usize = 1;
    let mut scan = open_end_gt + 1;

    while scan < lower.len() && depth > 0 {
        let next_open = lower[scan..].find(&open_pat).map(|r| scan + r);
        let next_close = lower[scan..].find(&close_pat).map(|r| scan + r);

        match (next_open, next_close) {
            (Some(o), Some(c)) if o < c => {
                let after = o + open_pat.len();
                if is_tag_name_boundary(lower, after) {
                    if let Some(gt) = find_tag_close_gt(raw, after) {
                        let is_self_closing = raw[o..gt].trim_end().ends_with('/');
                        if !is_self_closing {
                            depth += 1;
                        }
                        scan = gt + 1;
                        continue;
                    }
                }
                scan = after;
            }
            (_, Some(c)) => {
                let after = c + close_pat.len();
                if is_tag_name_boundary(lower, after) {
                    let end = find_tag_close_gt(raw, after)
                        .map(|gt| gt + 1)
                        .unwrap_or(after);
                    depth = depth.saturating_sub(1);
                    scan = end;
                    if depth == 0 {
                        return scan;
                    }
                    continue;
                }
                scan = after;
            }
            _ => return raw.len(),
        }
    }

    scan.min(raw.len())
}

fn strip_html_tag_containers(raw: &str, tags: &[&str]) -> String {
    let mut current = strip_html_comments(raw);
    for tag in tags {
        let open_pat = format!("<{tag}");
        let lower = current.to_ascii_lowercase();
        let mut out = String::with_capacity(current.len());
        let mut cursor = 0usize;
        let mut changed = false;

        while let Some(rel) = lower[cursor..].find(&open_pat) {
            let start = cursor + rel;
            let after_name = start + open_pat.len();
            if !is_tag_name_boundary(&lower, after_name) {
                out.push_str(&current[cursor..after_name]);
                cursor = after_name;
                continue;
            }
            let Some(open_gt) = find_tag_close_gt(&current, after_name) else {
                out.push_str(&current[cursor..start]);
                cursor = current.len();
                changed = true;
                break;
            };
            out.push_str(&current[cursor..start]);
            out.push('\n');
            cursor = find_balanced_element_end(&lower, &current, tag, open_gt);
            changed = true;
        }
        if changed {
            out.push_str(&current[cursor..]);
            current = out;
        }
    }
    current
}

fn strip_elements_by_attr_patterns(raw: &str, tags: &[&str], patterns: &[&str]) -> String {
    let mut current = raw.to_string();
    for tag in tags {
        let open_pat = format!("<{tag}");
        let lower = current.to_ascii_lowercase();
        let mut out = String::with_capacity(current.len());
        let mut cursor = 0usize;
        let mut changed = false;

        while let Some(rel) = lower[cursor..].find(&open_pat) {
            let start = cursor + rel;
            let after_name = start + open_pat.len();
            if !is_tag_name_boundary(&lower, after_name) {
                out.push_str(&current[cursor..after_name]);
                cursor = after_name;
                continue;
            }
            let Some(open_gt) = find_tag_close_gt(&current, after_name) else {
                out.push_str(&current[cursor..]);
                cursor = current.len();
                break;
            };
            let open_tag = &current[start..=open_gt];
            let class_val = extract_attr_value(open_tag, "class")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let id_val = extract_attr_value(open_tag, "id")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let role_val = extract_attr_value(open_tag, "role")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let attr_blob = format!("{class_val} {id_val} {role_val}");

            if patterns.iter().any(|p| attr_blob.contains(p)) {
                out.push_str(&current[cursor..start]);
                out.push('\n');
                cursor = find_balanced_element_end(&lower, &current, tag, open_gt);
                changed = true;
            } else {
                out.push_str(&current[cursor..=open_gt]);
                cursor = open_gt + 1;
            }
        }
        if changed {
            out.push_str(&current[cursor..]);
            current = out;
        }
    }
    current
}

fn extract_balanced_elements_by_attr(
    raw: &str,
    tags: &[&str],
    attr_markers: &[&str],
) -> Vec<String> {
    let lower = raw.to_ascii_lowercase();
    let mut found = Vec::new();

    for tag in tags {
        let open_pat = format!("<{tag}");
        let mut cursor = 0usize;
        while let Some(rel) = lower[cursor..].find(&open_pat) {
            let start = cursor + rel;
            let after_name = start + open_pat.len();
            if !is_tag_name_boundary(&lower, after_name) {
                cursor = after_name;
                continue;
            }
            let Some(open_gt) = find_tag_close_gt(raw, after_name) else {
                break;
            };
            let open_tag = &raw[start..=open_gt];
            let open_lower = open_tag.to_ascii_lowercase();
            let matches_marker = attr_markers.iter().any(|m| open_lower.contains(m));
            if matches_marker {
                let end = find_balanced_element_end(&lower, raw, tag, open_gt);
                // A truncated article may have no closing tag at all. Never
                // subtract a guessed ASCII length from the last UTF-8 codepoint.
                let inner = &raw[open_gt + 1..end];
                let body = inner.rsplit_once("</")
                    .filter(|(_, suffix)| suffix.trim_end_matches('>').trim().eq_ignore_ascii_case(tag))
                    .map_or(inner, |(body, _)| body);
                found.push(body.to_owned());
                cursor = end;
            } else {
                cursor = open_gt + 1;
            }
        }
    }
    found
}

fn replace_tag_with_marker_case_insensitive(raw: &str, tag_open: &str, marker: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let needle = tag_open.to_ascii_lowercase();
    let mut out = String::with_capacity(raw.len() + 32);
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find(&needle) {
        let start = cursor + rel;
        let after_name = start + needle.len();
        if !is_tag_name_boundary(&lower, after_name) {
            out.push_str(&raw[cursor..after_name]);
            cursor = after_name;
            continue;
        }
        out.push_str(&raw[cursor..start]);
        let Some(gt) = find_tag_close_gt(raw, after_name) else {
            return out;
        };
        out.push_str(marker);
        cursor = gt + 1;
    }
    out.push_str(&raw[cursor..]);
    out
}

/// Strips ALL HTML tags (including multiline tags with quoted attributes such as
/// `<svg\n xmlns="http://www.w3.org/2000/svg">` or `<a\n target="_blank"\n href="...">`)
/// across the full document BEFORE line splitting so attribute fragments can never leak.
fn strip_all_html_tags_multiline(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    let mut last_copy = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            let next = bytes.get(i + 1).copied();
            let looks_like_tag = matches!(
                next,
                Some(b'a'..=b'z')
                    | Some(b'A'..=b'Z')
                    | Some(b'/')
                    | Some(b'!')
                    | Some(b'?')
            );
            if looks_like_tag {
                out.push_str(&raw[last_copy..i]);
                if let Some(gt) = find_tag_close_gt(raw, i + 1) {
                    // Check if this tag was the only thing on its line (indented inline tag like
                    // `\n  <a\n    href="...">\n` or `\n  </a>\n`). If so, trim the line-only
                    // whitespace/newline so stripping an inline tag never splits a paragraph.
                    let only_ws_since_nl = out
                        .rfind('\n')
                        .is_some_and(|nl| out[nl + 1..].bytes().all(|b| b == b' ' || b == b'\t'));
                    let mut next_i = gt + 1;
                    if only_ws_since_nl {
                        let mut probe = next_i;
                        while probe < bytes.len()
                            && matches!(bytes[probe], b' ' | b'\t' | b'\r')
                        {
                            probe += 1;
                        }
                        if probe < bytes.len() && bytes[probe] == b'\n' {
                            next_i = probe + 1;
                        } else {
                            out.push(' ');
                        }
                    } else {
                        out.push(' ');
                    }
                    i = next_i;
                    last_copy = i;
                    continue;
                } else {
                    // Unclosed trailing tag fragment: drop it completely.
                    last_copy = bytes.len();
                    break;
                }
            }
        }
        i += 1;
    }

    if last_copy < raw.len() {
        out.push_str(&raw[last_copy..]);
    }
    out
}

fn image_dedupe_parts(url: &str) -> (String, Option<String>) {
    let trimmed = url.trim().to_ascii_lowercase();
    let no_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .or_else(|| trimmed.strip_prefix("//"))
        .unwrap_or(&trimmed);
    let no_query = no_scheme
        .split(['?', '#'])
        .next()
        .unwrap_or(no_scheme)
        .trim_end_matches('/')
        .to_string();

    let basename = no_query
        .rsplit('/')
        .next()
        .filter(|file| {
            file.len() >= 8
                && (file.ends_with(".jpg")
                    || file.ends_with(".jpeg")
                    || file.ends_with(".png")
                    || file.ends_with(".webp")
                    || file.ends_with(".gif"))
        })
        .map(str::to_string);

    (no_query, basename)
}

fn same_article_image(a: &str, b: &str) -> bool {
    let (norm_a, base_a) = image_dedupe_parts(a);
    let (norm_b, base_b) = image_dedupe_parts(b);
    if norm_a == norm_b {
        return true;
    }
    if let (Some(fa), Some(fb)) = (base_a, base_b) {
        if fa == fb {
            return true;
        }
    }
    false
}

fn fold_spanish_ascii(input: &str) -> String {
    input
        .to_ascii_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            _ => c,
        })
        .collect()
}

fn looks_like_leaked_markup(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("xmlns=")
        || lower.contains("xmlns:")
        || lower.contains("target=\"_blank\"")
        || lower.contains("target='_blank'")
        || lower.contains("href=\"http")
        || lower.contains("href='http")
        || lower.contains("viewbox=")
        || lower.contains("stroke-width=")
        || lower.contains("aria-label=")
        || lower.contains("</svg")
        || lower.contains("<svg")
}

fn is_article_stop_marker(text: &str, is_heading_or_list: bool) -> bool {
    let folded = fold_spanish_ascii(text);
    let trimmed = folded.trim();
    if trimmed.is_empty() {
        return false;
    }

    const ALWAYS_STOP_PHRASES: &[&str] = &[
        "noticias recientes",
        "recent news",
        "albion online en twitch",
        "albion online on twitch",
        "videos recientes",
        "recent videos",
        "sandbox interactive gmbh",
        "todos los derechos reservados",
        "all rights reserved",
        "compartir en redes",
        "share this article",
    ];
    if ALWAYS_STOP_PHRASES
        .iter()
        .any(|p| trimmed == *p || trimmed.starts_with(p) || (trimmed.len() <= 90 && trimmed.contains(p)))
    {
        return true;
    }

    // Short / standalone legal footer, app store badge, and navigation markers
    if is_heading_or_list || trimmed.len() <= 75 {
        const FOOTER_MARKERS: &[&str] = &[
            "trabajos",
            "google play",
            "app store",
            "política de privacidad",
            "politica de privacidad",
            "privacy policy",
            "terminos y condiciones",
            "terms and conditions",
            "aviso legal",
            "imprint",
            "descargar en google play",
            "download on the app store",
        ];
        if FOOTER_MARKERS
            .iter()
            .any(|m| trimmed == *m || trimmed.starts_with(m) || trimmed.contains(m))
        {
            return true;
        }
        if trimmed == "apple" || trimmed == "jobs" || trimmed == "careers" || trimmed == "legal" {
            return true;
        }
    }

    false
}

/// Checks whether a parsed/cached article body is free from leaked HTML/SVG markup or
/// `albiononline.com` sidebar/footer pollution.
pub fn is_clean_article_body(blocks: &[NewsBodyBlock]) -> bool {
    for block in blocks {
        match block {
            NewsBodyBlock::Heading { text } => {
                if looks_like_leaked_markup(text) || is_article_stop_marker(text, true) {
                    return false;
                }
            }
            NewsBodyBlock::Paragraph { text } => {
                if looks_like_leaked_markup(text) || is_article_stop_marker(text, false) {
                    return false;
                }
            }
            NewsBodyBlock::List { items } => {
                for li in items {
                    if looks_like_leaked_markup(li) || is_article_stop_marker(li, true) {
                        return false;
                    }
                }
            }
            NewsBodyBlock::Image { .. } => {}
        }
    }
    true
}

fn replace_bbcode_images_with_markers(raw: &str) -> String {
    let mut current = raw.to_string();
    loop {
        let lower = current.to_ascii_lowercase();
        let Some(start) = lower.find("[img") else {
            break;
        };
        let Some(open_end_rel) = current[start..].find(']') else {
            break;
        };
        let open_end = start + open_end_rel;
        let open_tag = current[start..=open_end].to_string();
        let mut extracted_url = extract_attr_value(&open_tag, "src")
            .and_then(|s| normalize_candidate_image_url(&s));
        let replace_end = if let Some(close_rel) = lower[open_end + 1..].find("[/img]") {
            let inner = current[open_end + 1..open_end + 1 + close_rel].trim();
            if extracted_url.is_none() {
                extracted_url = normalize_candidate_image_url(inner);
            }
            open_end + 1 + close_rel + 6
        } else {
            open_end + 1
        };

        let replacement = match extracted_url {
            Some(url) => format!("\n@@IMG:{url}@@\n"),
            None => "\n".to_string(),
        };
        current.replace_range(start..replace_end, &replacement);
    }
    current
}

fn replace_html_images_with_markers(raw: &str) -> String {
    let mut current = raw.to_string();
    let mut search_from = 0usize;
    loop {
        let lower = current.to_ascii_lowercase();
        let Some(rel) = lower[search_from..].find("<img") else {
            break;
        };
        let start = search_from + rel;
        let after_name = start + 4;
        if !is_tag_name_boundary(&lower, after_name) {
            search_from = after_name;
            continue;
        }
        let Some(end_gt) = find_tag_close_gt(&current, after_name) else {
            break;
        };
        let end = end_gt + 1;
        let tag = current[start..end].to_string();
        let mut extracted_url = None;
        for attr in ["data-src", "data-lazy-src", "data-original", "srcset", "src"] {
            if let Some(val) = extract_attr_value(&tag, attr) {
                if let Some(url) = normalize_candidate_image_url(&val) {
                    extracted_url = Some(url);
                    break;
                }
            }
        }
        let replacement = match extracted_url {
            Some(url) => format!("\n@@IMG:{url}@@\n"),
            None => "\n".to_string(),
        };
        current.replace_range(start..end, &replacement);
        search_from = start + replacement.len();
    }
    current
}

fn clean_block_text(raw: &str) -> String {
    let stripped = strip_html_and_bbcode(raw);
    let decoded = decode_xml_entities(&stripped);
    let cleaned = strip_raw_urls_from_text(&decoded);
    if looks_like_leaked_markup(&cleaned) {
        return String::new();
    }
    cleaned
}

/// Converts raw Steam BBCode or HTML article bodies into structured headings, paragraphs,
/// list items, and normalized HTTPS inline images, cleanly stripping BBCode/HTML tags.
pub fn parse_article_body_blocks(raw: &str, cover_image_url: Option<&str>) -> Vec<NewsBodyBlock> {
    if raw.trim().is_empty() {
        return Vec::new();
    }

    // If an RSS/XML feed entity-encoded HTML tags (`&lt;p&gt;`), decode those first so
    // structural HTML parsing works; plain HTML pages keep entities decoded after tag stripping.
    let initial = if raw.contains("&lt;") && !raw.contains("<p") && !raw.contains("<div") {
        decode_xml_entities(raw)
    } else {
        raw.to_string()
    };

    let mut text = expand_steam_clan_image_tokens(&initial);
    text = strip_html_tag_containers(
        &text,
        &[
            "script", "style", "noscript", "svg", "iframe", "header", "nav", "footer", "aside",
            "form", "button", "template", "select", "textarea",
        ],
    );
    text = replace_bbcode_images_with_markers(&text);
    text = replace_html_images_with_markers(&text);
    text = remove_bbcode_media_blocks(&text);

    // Mark BBCode & HTML headings
    for h in ["h1", "h2", "h3", "h4"] {
        let open_bb = format!("[{h}]");
        let close_bb = format!("[/{h}]");
        text = replace_ci_literal(&text, &open_bb, "\n@@H:");
        text = replace_ci_literal(&text, &close_bb, "@@\n");
        text = replace_tag_with_marker_case_insensitive(&text, &format!("<{h}"), "\n@@H:");
        text = replace_ci_literal(&text, &format!("</{h}>"), "@@\n");
    }

    // Mark BBCode & HTML list items
    text = replace_ci_literal(&text, "[*]", "\n@@LI:");
    text = replace_ci_literal(&text, "[/*]", "\n");
    text = replace_ci_literal(&text, "[list]", "\n@@ENDLIST@@\n");
    text = replace_ci_literal(&text, "[/list]", "\n@@ENDLIST@@\n");
    text = replace_ci_literal(&text, "[olist]", "\n@@ENDLIST@@\n");
    text = replace_ci_literal(&text, "[/olist]", "\n@@ENDLIST@@\n");
    text = replace_tag_with_marker_case_insensitive(&text, "<ul", "\n@@ENDLIST@@\n");
    text = replace_tag_with_marker_case_insensitive(&text, "<ol", "\n@@ENDLIST@@\n");
    text = replace_tag_with_marker_case_insensitive(&text, "<li", "\n@@LI:");
    text = replace_ci_literal(&text, "</li>", "\n");
    text = replace_ci_literal(&text, "</ul>", "\n@@ENDLIST@@\n");
    text = replace_ci_literal(&text, "</ol>", "\n@@ENDLIST@@\n");

    // Paragraph & line breaks
    text = replace_tag_with_marker_case_insensitive(&text, "<p", "\n\n");
    text = replace_ci_literal(&text, "</p>", "\n\n");
    text = replace_tag_with_marker_case_insensitive(&text, "<blockquote", "\n\n");
    text = replace_ci_literal(&text, "</blockquote>", "\n\n");
    text = replace_tag_with_marker_case_insensitive(&text, "<div", "\n");
    text = replace_ci_literal(&text, "</div>", "\n");
    text = replace_tag_with_marker_case_insensitive(&text, "<br", "\n");
    text = replace_ci_literal(&text, "[hr][/hr]", "\n\n");

    // Strip ALL remaining HTML tags (including multiline `<a\n target="_blank"\n href=...>` and
    // `<svg\n xmlns=...>`) BEFORE splitting into lines so attributes can NEVER leak as prose.
    text = strip_all_html_tags_multiline(&text);
    text = text.replace("\r\n", "\n").replace('\r', "\n");

    let mut blocks: Vec<NewsBodyBlock> = Vec::new();
    let mut pending_list: Vec<String> = Vec::new();
    let mut pending_para: Vec<String> = Vec::new();
    let mut seen_images: Vec<String> = cover_image_url
        .map(|u| vec![u.trim().to_string()])
        .unwrap_or_default();

    let flush_list = |pending: &mut Vec<String>, out: &mut Vec<NewsBodyBlock>| {
        if !pending.is_empty() {
            out.push(NewsBodyBlock::List {
                items: std::mem::take(pending),
            });
        }
    };
    let flush_para = |pending: &mut Vec<String>, out: &mut Vec<NewsBodyBlock>| {
        if !pending.is_empty() {
            let joined = collapse_whitespace(&pending.join(" "));
            pending.clear();
            if !joined.is_empty() && !looks_like_leaked_markup(&joined) {
                out.push(NewsBodyBlock::Paragraph { text: joined });
            }
        }
    };

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            flush_para(&mut pending_para, &mut blocks);
            continue;
        }

        if trimmed == "@@ENDLIST@@" {
            flush_para(&mut pending_para, &mut blocks);
            flush_list(&mut pending_list, &mut blocks);
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("@@IMG:") {
            flush_para(&mut pending_para, &mut blocks);
            flush_list(&mut pending_list, &mut blocks);
            let url = rest.trim_end_matches("@@").trim();
            if let Some(clean_url) = normalize_candidate_image_url(url) {
                if !seen_images.iter().any(|u| same_article_image(u, &clean_url)) {
                    seen_images.push(clean_url.clone());
                    blocks.push(NewsBodyBlock::Image { url: clean_url });
                }
            }
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("@@H:") {
            flush_para(&mut pending_para, &mut blocks);
            flush_list(&mut pending_list, &mut blocks);
            let cleaned = clean_block_text(rest.trim_end_matches("@@"));
            if !cleaned.is_empty() {
                if is_article_stop_marker(&cleaned, true) {
                    break;
                }
                blocks.push(NewsBodyBlock::Heading { text: cleaned });
            }
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("@@LI:") {
            flush_para(&mut pending_para, &mut blocks);
            let cleaned = clean_block_text(rest);
            if !cleaned.is_empty() {
                if is_article_stop_marker(&cleaned, true) {
                    break;
                }
                pending_list.push(cleaned);
            }
            continue;
        }

        // Plain text line -> flush any open list and accumulate paragraph
        flush_list(&mut pending_list, &mut blocks);
        let cleaned = clean_block_text(trimmed);
        if !cleaned.is_empty() {
            if is_article_stop_marker(&cleaned, false) {
                break;
            }
            pending_para.push(cleaned);
        }
    }

    flush_para(&mut pending_para, &mut blocks);
    flush_list(&mut pending_list, &mut blocks);

    blocks.truncate(80);
    blocks
}

fn replace_ci_literal(raw: &str, needle: &str, replacement: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let lower_needle = needle.to_ascii_lowercase();
    if lower_needle.is_empty() {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find(&lower_needle) {
        let start = cursor + rel;
        out.push_str(&raw[cursor..start]);
        out.push_str(replacement);
        cursor = start + lower_needle.len();
    }
    out.push_str(&raw[cursor..]);
    out
}

/// Returns true if an HTML response is a Cloudflare / anti-bot interstitial challenge.
pub fn is_cloudflare_challenge_html(html: &str) -> bool {
    let lower = html.to_ascii_lowercase();
    lower.contains("just a moment...")
        || lower.contains("cf-browser-verification")
        || lower.contains("cf_chl_opt")
        || lower.contains("enable javascript and cookies to continue")
        || lower.contains("attention required! | cloudflare")
}

/// Checks whether extracted article blocks contain a meaningful article body
/// rather than a single short teaser sentence.
pub fn has_substantial_article_body(blocks: &[NewsBodyBlock]) -> bool {
    let mut text_blocks = 0usize;
    let mut total_chars = 0usize;
    for block in blocks {
        match block {
            NewsBodyBlock::Paragraph { text } | NewsBodyBlock::Heading { text } => {
                let len = text.trim().chars().count();
                if len >= 20 {
                    text_blocks += 1;
                    total_chars += len;
                }
            }
            NewsBodyBlock::List { items } => {
                for li in items {
                    let len = li.trim().chars().count();
                    if len >= 10 {
                        text_blocks += 1;
                        total_chars += len;
                    }
                }
            }
            NewsBodyBlock::Image { .. } => {}
        }
    }
    (text_blocks >= 2 && total_chars >= 160) || total_chars >= 260
}

fn normalize_match_token(raw: &str) -> String {
    let lowered = raw.to_ascii_lowercase();
    let folded: String = lowered
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            _ => c,
        })
        .collect();
    match folded.as_str() {
        "parche" | "parches" => "patch".to_string(),
        "notas" => "notes".to_string(),
        "temporada" | "temporadas" => "season".to_string(),
        "desafio" | "desafios" => "challenge".to_string(),
        "reinos" | "reino" => "realm".to_string(),
        "divididos" | "dividido" => "divided".to_string(),
        "charla" => "talk".to_string(),
        "invierno" => "winter".to_string(),
        "verano" => "summer".to_string(),
        "primavera" => "spring".to_string(),
        "otono" => "autumn".to_string(),
        "gremio" | "gremios" => "guild".to_string(),
        "guerra" => "warfare".to_string(),
        "faccion" | "facciones" => "faction".to_string(),
        "evento" | "eventos" => "event".to_string(),
        "actualizacion" => "update".to_string(),
        "sangre" => "blood".to_string(),
        "salvaje" => "wild".to_string(),
        "cristal" => "crystal".to_string(),
        "nuevo" | "nueva" | "nuevos" | "nuevas" => "new".to_string(),
        _ => folded,
    }
}

fn extract_significant_tokens(text: &str) -> Vec<String> {
    const STOPWORDS: &[&str] = &[
        "the", "and", "for", "with", "from", "this", "that", "into", "your", "albion", "online",
        "news", "los", "las", "del", "con", "por", "para", "una", "uno", "unos", "unas", "que",
        "sus", "esta", "este", "sobre",
    ];
    let mut out = Vec::new();
    for part in text.split(|c: char| !c.is_alphanumeric()) {
        if part.len() < 2 {
            continue;
        }
        let norm = normalize_match_token(part);
        if norm.len() < 2 || STOPWORDS.contains(&norm.as_str()) {
            continue;
        }
        if !out.contains(&norm) {
            out.push(norm);
        }
    }
    out
}

/// Matches an `albiononline.com` announcement against Steam's official AppID 761890 feed
/// using slug/URL references and normalized bilingual keyword overlap.
pub fn find_matching_steam_article<'a>(
    steam_items: &'a [AlbionNewsItem],
    article_url: &str,
    title: &str,
) -> Option<&'a AlbionNewsItem> {
    let slug = article_url
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    if slug.len() >= 6 {
        for item in steam_items {
            if item.url.to_ascii_lowercase().contains(&slug) {
                return Some(item);
            }
        }
    }

    let query_tokens = extract_significant_tokens(&format!("{} {}", title, slug.replace('-', " ")));
    if query_tokens.is_empty() {
        return None;
    }

    let mut best: Option<(usize, &AlbionNewsItem)> = None;
    for item in steam_items {
        let item_tokens = extract_significant_tokens(&format!("{} {}", item.title, item.summary));
        if item_tokens.is_empty() {
            continue;
        }
        let mut score = 0usize;
        let mut matched_count = 0usize;
        for tok in &query_tokens {
            if item_tokens.iter().any(|t| t == tok || (tok.len() >= 5 && t.starts_with(tok))) {
                matched_count += 1;
                // Give extra weight to numbers (patch/season IDs) and distinctive words
                score += if tok.chars().all(|c| c.is_ascii_digit()) {
                    3
                } else {
                    2
                };
            }
        }
        if matched_count >= 2
            && score >= 4
            && best.is_none_or(|(best_score, _)| score > best_score)
        {
            best = Some((score, item));
        }
    }

    best.map(|(_, item)| item)
}

/// Extracts the full structured article body from an official Albion Online HTML article page.
pub fn extract_article_body_from_html(
    html: &str,
    cover_image_url: Option<&str>,
) -> Vec<NewsBodyBlock> {
    if is_cloudflare_challenge_html(html) {
        return Vec::new();
    }

    let mut stripped = strip_html_tag_containers(
        html,
        &[
            "script", "style", "noscript", "svg", "iframe", "header", "nav", "footer", "aside",
            "form", "button", "template", "select", "textarea",
        ],
    );

    // Strip sidebar, social share, related/recent news, Twitch/video widgets, and legal footer containers.
    const NON_ARTICLE_CONTAINER_PATTERNS: &[&str] = &[
        "sidebar",
        "side-bar",
        "side_bar",
        "recent-news",
        "recent_news",
        "news-recent",
        "related-news",
        "related_news",
        "more-news",
        "news-sidebar",
        "social-share",
        "share-buttons",
        "share-links",
        "social-links",
        "social-bar",
        "social-icons",
        "social-media",
        "share-bar",
        "twitch",
        "recent-videos",
        "video-widget",
        "footer",
        "legal",
        "copyright",
        "cookie",
        "newsletter",
        "app-store",
        "store-badges",
        "google-play",
    ];
    stripped = strip_elements_by_attr_patterns(
        &stripped,
        &["div", "section", "ul"],
        NON_ARTICLE_CONTAINER_PATTERNS,
    );

    // Prefer dedicated article-body containers on albiononline.com / CMS pages first,
    // then longest <article>, then <main>, then <body>.
    const ARTICLE_BODY_MARKERS: &[&str] = &[
        "itemprop=\"articlebody\"",
        "itemprop='articlebody'",
        "news-item__body",
        "news-item__content",
        "news-detail__body",
        "news-detail__content",
        "news-article__body",
        "news-article__content",
        "article-body",
        "article__body",
        "article-content",
        "article__content",
        "news-content",
        "news-body",
        "post-content",
        "entry-content",
        "rich-text",
        "richtext",
        "ckeditor",
    ];

    let candidate = extract_balanced_elements_by_attr(
        &stripped,
        &["div", "section", "article"],
        ARTICLE_BODY_MARKERS,
    )
    .into_iter()
    .max_by_key(|b| b.len())
    .filter(|b| b.len() >= 80)
    .or_else(|| {
        extract_tag_blocks(&stripped, "article")
            .into_iter()
            .max_by_key(|b| b.len())
    })
    .or_else(|| {
        extract_tag_blocks(&stripped, "main")
            .into_iter()
            .max_by_key(|b| b.len())
    })
    .or_else(|| extract_first_tag_inner(&stripped, "body"))
    .unwrap_or(stripped);

    parse_article_body_blocks(&candidate, cover_image_url)
}

fn normalize_feed_date(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(dt) = DateTime::parse_from_rfc2822(trimmed) {
        return dt.with_timezone(&Utc).to_rfc3339();
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return dt.with_timezone(&Utc).to_rfc3339();
    }
    trimmed.to_string()
}

fn sanitize_http_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let normalized = if trimmed.starts_with("//") {
        format!("https:{}", trimmed)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{}", rest)
    } else if trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        return None;
    };
    if !normalized.chars().any(char::is_whitespace) {
        return Some(normalized);
    }
    None
}

fn infer_category(title: &str, raw_cat: &str) -> String {
    let lower_title = title.to_ascii_lowercase();
    let lower_cat = raw_cat.to_ascii_lowercase();
    if lower_title.contains("patch")
        || lower_title.contains("hotfix")
        || lower_title.contains("parche")
        || lower_cat.contains("patch")
    {
        return "Patch Notes".to_string();
    }
    if lower_title.contains("dev talk")
        || lower_title.contains("charla")
        || lower_title.contains("dev ")
    {
        return "Dev Talk".to_string();
    }
    if lower_title.contains("season") || lower_title.contains("temporada") {
        return "Season".to_string();
    }
    if lower_title.contains("twitch")
        || lower_title.contains("event")
        || lower_title.contains("evento")
        || lower_title.contains("challenge")
        || lower_title.contains("desafío")
    {
        return "Event".to_string();
    }
    "News".to_string()
}

fn normalize_translate_target(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "en" | "en-us" | "en-gb" => "en".to_string(),
        _ => "es".to_string(),
    }
}

/// Splits an oversized single paragraph cleanly at sentence boundaries (`. `, `! `, `? `, `; `)
/// or word boundaries so no individual piece exceeds `max_chars`.
pub fn split_long_paragraph(text: &str, max_chars: usize) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let limit = max_chars.max(80);
    if trimmed.chars().count() <= limit {
        return vec![trimmed.to_string()];
    }

    let mut out = Vec::new();
    let mut remaining = trimmed;

    while !remaining.is_empty() {
        if remaining.chars().count() <= limit {
            out.push(remaining.trim().to_string());
            break;
        }

        // Byte index corresponding to at most `limit` chars
        let hard_byte = remaining
            .char_indices()
            .nth(limit)
            .map(|(i, _)| i)
            .unwrap_or(remaining.len());
        let window = &remaining[..hard_byte];

        // Prefer a sentence boundary in the latter half of the window
        let min_sentence_byte = hard_byte / 2;
        let split_at = [". ", "! ", "? ", "; "]
            .iter()
            .filter_map(|pat| window.rfind(pat).map(|pos| pos + pat.len()))
            .filter(|&pos| pos >= min_sentence_byte)
            .max()
            .or_else(|| window.rfind(char::is_whitespace).filter(|&pos| pos > 0))
            .unwrap_or(hard_byte);

        let piece = remaining[..split_at].trim();
        if !piece.is_empty() {
            out.push(piece.to_string());
        }
        remaining = remaining[split_at..].trim_start();
    }

    out
}

/// Flattens input paragraphs into safe pieces `<= max_chars` while tracking each piece's parent segment index.
pub fn expand_segments_to_safe_pieces(segments: &[String], max_chars: usize) -> Vec<(usize, String)> {
    let mut pieces = Vec::new();
    for (seg_idx, seg) in segments.iter().enumerate() {
        for part in split_long_paragraph(seg, max_chars) {
            pieces.push((seg_idx, part));
        }
    }
    pieces
}

/// Groups pre-split pieces into bounded batches up to `max_chars` and `max_items` per request.
pub fn build_piece_translation_chunks(
    pieces: &[(usize, String)],
    max_chars: usize,
    max_items: usize,
) -> Vec<Vec<(usize, String)>> {
    let mut chunks: Vec<Vec<(usize, String)>> = Vec::new();
    let mut current: Vec<(usize, String)> = Vec::new();
    let mut char_budget = 0usize;

    for (piece_idx, (_, text)) in pieces.iter().enumerate() {
        let seg_len = text.chars().count();
        let add_cost = seg_len + if current.is_empty() { 0 } else { 14 };
        if !current.is_empty()
            && (current.len() >= max_items || char_budget + add_cost > max_chars)
        {
            chunks.push(std::mem::take(&mut current));
            char_budget = 0;
        }
        char_budget += if current.is_empty() { seg_len } else { add_cost };
        current.push((piece_idx, text.clone()));
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Reassembles translated sub-pieces back into the original paragraph slots in order.
pub fn reassemble_translated_pieces(
    original_len: usize,
    pieces: &[(usize, String)],
    translated_pieces: &[String],
) -> Vec<String> {
    let mut grouped: Vec<Vec<&str>> = vec![Vec::new(); original_len];
    for (piece_idx, (orig_idx, _)) in pieces.iter().enumerate() {
        if let Some(text) = translated_pieces.get(piece_idx) {
            let clean = text.trim();
            if !clean.is_empty() {
                if let Some(bucket) = grouped.get_mut(*orig_idx) {
                    bucket.push(clean);
                }
            }
        }
    }
    grouped.into_iter().map(|parts| parts.join(" ")).collect()
}

/// Groups non-empty text blocks into chunks up to `max_chars` (~950 chars)
/// and `max_items` per batch so we minimize round trips while staying safely inside
/// translation endpoint payload limits.
pub fn build_translation_chunks(
    segments: &[String],
    max_chars: usize,
    max_items: usize,
) -> Vec<Vec<(usize, String)>> {
    let mut chunks: Vec<Vec<(usize, String)>> = Vec::new();
    let mut current: Vec<(usize, String)> = Vec::new();
    let mut char_budget = 0usize;

    for (idx, seg) in segments.iter().enumerate() {
        let trimmed = seg.trim();
        if trimmed.is_empty() {
            continue;
        }
        let seg_len = trimmed.chars().count();
        // Account for the 14-char marker separator `\n[[[9101]]]\n`
        let add_cost = seg_len + if current.is_empty() { 0 } else { 14 };
        if !current.is_empty()
            && (current.len() >= max_items || char_budget + add_cost > max_chars)
        {
            chunks.push(std::mem::take(&mut current));
            char_budget = 0;
        }
        char_budget += if current.is_empty() { seg_len } else { add_cost };
        current.push((idx, trimmed.to_string()));
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Joins chunk texts with distinct numeric markers (`[[[9101]]]`, `[[[9102]]]`, ...)
/// so Google Translate does not translate or collapse segment boundaries.
pub fn join_chunk_with_markers(texts: &[&str]) -> String {
    if texts.len() <= 1 {
        return texts.first().copied().unwrap_or_default().to_string();
    }
    let mut out = String::new();
    for (idx, text) in texts.iter().enumerate() {
        if idx > 0 {
            let marker_id = TRANSLATION_MARKER_BASE + idx;
            out.push_str(&format!("\n[[[{marker_id}]]]\n"));
        }
        out.push_str(text);
    }
    out
}

/// Splits a marker-joined translation back into exactly `expected_count` strings,
/// tolerating optional whitespace or bracket adjustments injected by translation engines.
pub fn split_chunk_by_markers(translated: &str, expected_count: usize) -> Option<Vec<String>> {
    if expected_count == 0 {
        return Some(Vec::new());
    }
    if expected_count == 1 {
        return Some(vec![translated.trim().to_string()]);
    }

    let mut parts = Vec::with_capacity(expected_count);
    let mut cursor = 0usize;

    for sep_idx in 1..expected_count {
        let num_str = (TRANSLATION_MARKER_BASE + sep_idx).to_string();
        let (match_start, match_end) = find_marker_span(translated, cursor, &num_str)?;
        parts.push(translated[cursor..match_start].trim().to_string());
        cursor = match_end;
    }
    parts.push(translated[cursor..].trim().to_string());

    if parts.len() == expected_count {
        Some(parts)
    } else {
        None
    }
}

fn find_marker_span(haystack: &str, from: usize, marker_digits: &str) -> Option<(usize, usize)> {
    let mut search_pos = from;
    while let Some(rel) = haystack[search_pos..].find(marker_digits) {
        let num_start = search_pos + rel;
        let num_end = num_start + marker_digits.len();

        // Walk left over optional spaces and opening brackets `[`
        let prefix = &haystack[from..num_start];
        let mut span_start = num_start;
        let mut open_brackets = 0usize;
        for (byte_idx, ch) in prefix.char_indices().rev() {
            if ch == '[' {
                open_brackets += 1;
                span_start = from + byte_idx;
            } else if ch.is_whitespace() && open_brackets < 3 {
                span_start = from + byte_idx;
            } else {
                break;
            }
        }

        // Walk right over optional spaces and closing brackets `]`
        let suffix = &haystack[num_end..];
        let mut span_end = num_end;
        let mut close_brackets = 0usize;
        for (byte_idx, ch) in suffix.char_indices() {
            if ch == ']' {
                close_brackets += 1;
                span_end = num_end + byte_idx + ch.len_utf8();
            } else if ch.is_whitespace() && close_brackets < 3 {
                span_end = num_end + byte_idx + ch.len_utf8();
            } else {
                break;
            }
        }

        if open_brackets >= 1 && close_brackets >= 1 {
            return Some((span_start, span_end));
        }

        search_pos = num_end;
    }
    None
}

async fn translate_single_gtx_request(
    client: &Client,
    text: &str,
    target_lang: &str,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }

    // Use HTTP POST with form-encoded `q` so long paragraphs never hit GET URL-length limits (HTTP 414/400).
    let post_resp = client
        .post(GOOGLE_TRANSLATE_GTX_URL)
        .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
        .query(&[
            ("client", "gtx"),
            ("sl", "auto"),
            ("tl", target_lang),
            ("dt", "t"),
        ])
        .form(&[("q", trimmed)])
        .send()
        .await;

    if let Ok(resp) = post_resp {
        if resp.status().is_success() {
            if let Ok(body) = resp.text().await {
                if let Some(parsed) = parse_google_gtx_response(&body) {
                    return Ok(parsed);
                }
            }
        }
    }

    // Fallback to GET for short payloads if POST was rejected by a proxy/intermediary.
    if trimmed.len() <= 900 {
        let get_resp = client
            .get(GOOGLE_TRANSLATE_GTX_URL)
            .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
            .query(&[
                ("client", "gtx"),
                ("sl", "auto"),
                ("tl", target_lang),
                ("dt", "t"),
                ("q", trimmed),
            ])
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !get_resp.status().is_success() {
            return Err(format!("HTTP {}", get_resp.status().as_u16()));
        }
        let body = get_resp.text().await.map_err(|e| e.to_string())?;
        return parse_google_gtx_response(&body)
            .ok_or_else(|| "invalid translation response".to_string());
    }

    Err("google-gtx request failed".to_string())
}

async fn translate_single_clients5_request(
    client: &Client,
    text: &str,
    target_lang: &str,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let resp = client
        .post(GOOGLE_TRANSLATE_CLIENTS5_URL)
        .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
        .query(&[
            ("client", "dict-chrome-ex"),
            ("sl", "auto"),
            ("tl", target_lang),
        ])
        .form(&[("q", trimmed)])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    parse_google_clients5_response(&body)
        .ok_or_else(|| "invalid clients5 translation response".to_string())
}

async fn translate_single_item_with_fallbacks(
    client: &Client,
    text: &str,
    target_lang: &str,
) -> Result<(String, &'static str), String> {
    if let Ok(out) = translate_single_gtx_request(client, text, target_lang).await {
        return Ok((out, "google-gtx"));
    }
    if let Ok(out) = translate_single_clients5_request(client, text, target_lang).await {
        return Ok((out, "google-clients5"));
    }
    let langpair = if target_lang == "en" { "es|en" } else { "en|es" };
    let out = translate_mymemory_segment(client, text, langpair).await?;
    Ok((out, "mymemory"))
}

async fn translate_chunk_with_fallbacks(
    client: Client,
    chunk: Vec<(usize, String)>,
    target_lang: String,
) -> Result<ChunkTranslationOutput, String> {
    let refs: Vec<&str> = chunk.iter().map(|(_, s)| s.as_str()).collect();
    let joined = join_chunk_with_markers(&refs);

    // 1) Primary: batched POST to Google GTX
    if let Ok(translated_joined) = translate_single_gtx_request(&client, &joined, &target_lang).await {
        if let Some(parts) = split_chunk_by_markers(&translated_joined, chunk.len()) {
            return Ok((
                chunk
                    .into_iter()
                    .zip(parts)
                    .map(|((slot_idx, _), text)| (slot_idx, text))
                    .collect(),
                "google-gtx",
            ));
        }
    }

    // 2) Secondary: batched POST to Google Clients5 endpoint
    if let Ok(translated_joined) =
        translate_single_clients5_request(&client, &joined, &target_lang).await
    {
        if let Some(parts) = split_chunk_by_markers(&translated_joined, chunk.len()) {
            return Ok((
                chunk
                    .into_iter()
                    .zip(parts)
                    .map(|((slot_idx, _), text)| (slot_idx, text))
                    .collect(),
                "google-clients5",
            ));
        }
    }

    // 3) Per-paragraph resilient fallback (GTX -> Clients5 -> MyMemory)
    let mut recovered = Vec::with_capacity(chunk.len());
    let mut last_provider: &'static str = "google-gtx";
    for (slot_idx, text) in chunk {
        let (out, provider) =
            translate_single_item_with_fallbacks(&client, &text, &target_lang).await?;
        last_provider = provider;
        recovered.push((slot_idx, out));
    }
    Ok((recovered, last_provider))
}

async fn translate_mymemory_segment(
    client: &Client,
    text: &str,
    langpair: &str,
) -> Result<String, String> {
    let chunks = split_for_mymemory(text, 440);
    let mut translated_parts = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        let resp = client
            .get(MYMEMORY_TRANSLATE_URL)
            .query(&[("q", chunk.as_str()), ("langpair", langpair)])
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        let body = resp.text().await.map_err(|e| e.to_string())?;
        let part = parse_mymemory_response(&body)
            .ok_or_else(|| "invalid mymemory response".to_string())?;
        translated_parts.push(part);
    }
    Ok(translated_parts.join(" "))
}

fn build_translation_cache_key(target_lang: &str, cache_key: &str, segments: &[String]) -> String {
    let clean = cache_key.trim();
    if !clean.is_empty() {
        return format!("{target_lang}:{clean}:{}", segments.len());
    }
    let mut hash: u64 = 14695981039346656037;
    for seg in segments {
        for b in seg.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(1099511628211);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(1099511628211);
    }
    format!("{target_lang}:h{hash:016x}:{}", segments.len())
}

pub fn parse_google_gtx_response(raw: &str) -> Option<String> {
    let root: serde_json::Value = serde_json::from_str(raw).ok()?;
    let sentences = root.as_array()?.first()?.as_array()?;
    let mut out = String::new();
    for seg in sentences {
        if let Some(piece) = seg.as_array().and_then(|arr| arr.first()).and_then(|v| v.as_str()) {
            out.push_str(piece);
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn parse_google_clients5_response(raw: &str) -> Option<String> {
    let root: serde_json::Value = serde_json::from_str(raw).ok()?;
    let arr = root.as_array()?;
    let first = arr.first()?;
    let text = if let Some(s) = first.as_str() {
        s
    } else {
        first.as_array()?.first()?.as_str()?
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn parse_mymemory_response(raw: &str) -> Option<String> {
    let root: serde_json::Value = serde_json::from_str(raw).ok()?;
    let translated = root
        .get("responseData")
        .and_then(|d| d.get("translatedText"))
        .and_then(|v| v.as_str())?
        .trim();
    if translated.is_empty() || translated.starts_with("MYMEMORY WARNING") {
        None
    } else {
        Some(decode_xml_entities(translated))
    }
}

fn split_for_mymemory(text: &str, max_chars: usize) -> Vec<String> {
    if text.chars().count() <= max_chars {
        return vec![text.to_string()];
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        let word_len = word.chars().count();
        if !current.is_empty() && current.chars().count() + 1 + word_len > max_chars {
            chunks.push(std::mem::take(&mut current));
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(word);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

// Only fetch the publisher's article paths. User-provided social links can
// open in the browser, but must never become arbitrary native HTTP requests.
fn news_url(raw: &str) -> Option<String> {
    let clean = validate_external_https_url(&sanitize_http_url(raw)?).ok()?;
    let url = reqwest::Url::parse(&clean).ok()?;
    let path = url.path();
    if url.host_str()? == "steamstore-a.akamaihd.net"
        && path.starts_with("/news/externalpost/steam_community_announcements/")
    {
        let canonical = format!("https://store.steampowered.com{path}");
        return validate_external_https_url(&canonical).ok();
    }
    let valid = match url.host_str()? {
        "albiononline.com" | "www.albiononline.com" => [
            "/news",
            "/es/news",
            "/en/news",
            "/changelog",
            "/es/changelog",
            "/en/changelog",
            "/video",
            "/es/video",
            "/en/video",
            "/videos",
            "/es/videos",
            "/en/videos",
        ]
        .iter()
        .any(|prefix| {
            path == *prefix
                || path
                    .strip_prefix(prefix)
                    .is_some_and(|tail| tail.starts_with('/'))
        }),
        "steamcommunity.com" => path.starts_with("/games/761890/announcements/")
            || path.starts_with("/ogg/761890/announcements/"),
        "store.steampowered.com" => path.starts_with("/news/app/761890/")
            || path.starts_with("/news/externalpost/steam_community_announcements/"),
        _ => false,
    };
    valid.then_some(clean)
}

/// Validates an external URL before handing it to the OS browser launcher.
pub fn validate_external_https_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") {
        return Err("Solo se permiten enlaces seguros HTTPS.".to_string());
    }
    if trimmed.len() > 2048 {
        return Err("Enlace demasiado largo.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ';'))
    {
        return Err("El enlace contiene caracteres no permitidos.".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "El enlace no tiene un formato válido.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Solo se permiten enlaces seguros HTTPS.".to_string());
    }
    let host = parsed.domain().unwrap_or("").trim_end_matches('.');
    if !host.contains('.') || host.ends_with(".localhost") || host.ends_with(".local")
        || host.ends_with(".internal") || parsed.port().is_some() || trimmed.contains('\\')
    {
        return Err("El enlace no tiene un dominio válido.".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("El enlace no puede incluir credenciales.".to_string());
    }
    if parsed.query_pairs().any(|(key, _)| matches!(key.to_ascii_lowercase().as_str(),
        "redirect" | "redirect_uri" | "redirect_url" | "return_to" | "next" | "url" | "continue"))
        || parsed.path().trim_end_matches('/').ends_with("/redirect")
    {
        return Err("Destino de enlace no válido.".to_string());
    }
    Ok(parsed.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_news_keeps_multibyte_text_at_incomplete_closing_tags() {
        for end in ["", "</div>", "</DIV  >"] {
            let raw = format!(r#"<div class="article-body">Crónica 世界xé{end}"#);
            assert_eq!(
                extract_balanced_elements_by_attr(&raw, &["div"], &["article-body"]),
                ["Crónica 世界xé"]
            );
        }
    }

    #[test]
    fn parses_official_albion_web_news_es_and_en_with_real_artwork() {
        let sample_es = r#"
        <!doctype html>
        <html lang="es">
          <body>
            <section class="news-list">
              <article class="news-card">
                <a href="/es/news/reinos-divididos-parche-5" class="news-thumb">
                  <img data-src="https://assets.albiononline.com/uploads/media/default/media/reinos_divididos.jpg" alt="Reinos Divididos" />
                </a>
                <div class="news-body">
                  <time datetime="2026-12-22T14:00:00Z">22 dic 2026</time>
                  <h2><a href="/es/news/reinos-divididos-parche-5">Notas de parche: Reinos Divididos</a></h2>
                  <p>Ajustes de combate, guerra de facciones y nuevas recompensas de temporada.</p>
                </div>
              </article>
              <article class="news-card">
                <a href="https://albiononline.com/es/news/desafio-de-invierno-2026">
                  <div class="bg" style="background-image: url('//assets.albiononline.com/uploads/media/winter_2026.webp')"></div>
                  <h3>Desafío de Invierno 2026</h3>
                  <span class="date">14 dic 2026</span>
                </a>
              </article>
            </section>
          </body>
        </html>"#;

        let items = parse_albion_web_news_html(sample_es, Language::Es, 6);
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].title, "Notas de parche: Reinos Divididos");
        assert_eq!(
            items[0].url,
            "https://albiononline.com/es/news/reinos-divididos-parche-5"
        );
        assert_eq!(
            items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/reinos_divididos.jpg")
        );
        assert_eq!(items[0].published_at_utc, "2026-12-22T14:00:00+00:00");
        assert_eq!(items[0].category, "Patch Notes");

        assert_eq!(items[1].title, "Desafío de Invierno 2026");
        assert_eq!(
            items[1].url,
            "https://albiononline.com/es/news/desafio-de-invierno-2026"
        );
        assert_eq!(
            items[1].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/winter_2026.webp")
        );
        assert_eq!(items[1].published_at_utc, "2026-12-14T12:00:00+00:00");
        assert_eq!(items[1].category, "Event");

        // Also test anchor-only cards (without <article> tags) in English
        let sample_en = r#"
        <div class="grid">
          <a href="/en/news/guild-season-29-begins">
            <img src="https://assets.albiononline.com/uploads/season29_banner.png" />
            <h3>Guild Season 29 Begins Soon</h3>
            <span>Dec 19, 2026</span>
          </a>
        </div>"#;
        let en_items = parse_albion_web_news_html(sample_en, Language::En, 4);
        assert_eq!(en_items.len(), 1);
        assert_eq!(
            en_items[0].url,
            "https://albiononline.com/en/news/guild-season-29-begins"
        );
        assert_eq!(
            en_items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/season29_banner.png")
        );
        assert_eq!(en_items[0].published_at_utc, "2026-12-19T12:00:00+00:00");
        assert_eq!(en_items[0].category, "Season");
    }

    #[test]
    fn parses_live_server_status_json_variants() {
        let online = parse_albion_server_status_json(
            AlbionServer::Americas,
            r#"{ "status" : "online", "message" : "Server is online." }"#,
            "2026-12-27T05:00:00Z",
        )
        .expect("online status should parse");
        assert_eq!(online.server, AlbionServer::Americas);
        assert_eq!(online.status, ServerAvailability::Online);
        assert_eq!(online.message, "Server is online.");

        let maint = parse_albion_server_status_json(
            AlbionServer::Europe,
            "\u{feff}{\"status\":\"offline\",\"message\":\"Daily maintenance in progress.\"}",
            "2026-12-27T10:05:00Z",
        )
        .expect("maintenance status should parse");
        assert_eq!(maint.server, AlbionServer::Europe);
        assert_eq!(maint.status, ServerAvailability::Maintenance);
        assert_eq!(maint.raw_status, "offline");

        let starting = parse_albion_server_status_json(
            AlbionServer::Asia,
            r#"{"status":"starting","message":"Server is starting up."}"#,
            "2026-12-27T23:15:00Z",
        )
        .expect("starting status should parse");
        assert_eq!(starting.status, ServerAvailability::Maintenance);

        assert!(parse_albion_server_status_json(
            AlbionServer::Americas,
            "not json",
            "2026-12-27T05:00:00Z",
        )
        .is_none());
    }

    #[test]
    fn parses_rss_feed_with_cdata_enclosure_and_media_thumbnail() {
        let sample_rss = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <title>Albion Online News</title>
            <item>
              <guid>albion-2026-01</guid>
              <title><![CDATA[Dev Talk: Realm Divided Patch Notes]]></title>
              <link>https://albiononline.com/news/realm-divided</link>
              <pubDate>Tue, 22 Dec 2026 14:30:00 +0000</pubDate>
              <media:thumbnail url="https://assets.albiononline.com/uploads/realm.jpg" />
              <description><![CDATA[<p>Explore <b>massive</b> faction warfare updates and new mounts.</p>]]></description>
            </item>
            <item>
              <guid>albion-2026-02</guid>
              <title>Winter Challenge &amp; Rewards</title>
              <link>https://albiononline.com/news/winter-challenge</link>
              <pubDate>Mon, 14 Dec 2026 10:00:00 +0000</pubDate>
              <enclosure url="https://assets.albiononline.com/uploads/winter.png" type="image/png" />
              <description>Earn points all month to unlock the Frost Ram.</description>
            </item>
          </channel>
        </rss>"#;

        let items = parse_rss_or_atom(sample_rss, "albiononline.com", 6);
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].id, "albion-2026-01");
        assert_eq!(items[0].title, "Dev Talk: Realm Divided Patch Notes");
        assert_eq!(items[0].url, "https://albiononline.com/news/realm-divided");
        assert_eq!(
            items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/realm.jpg")
        );
        assert_eq!(items[0].published_at_utc, "2026-12-22T14:30:00+00:00");
        assert_eq!(items[0].category, "Patch Notes");
        assert!(items[0].summary.contains("Explore massive faction warfare"));

        assert_eq!(items[1].title, "Winter Challenge & Rewards");
        assert_eq!(
            items[1].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/winter.png")
        );
        assert_eq!(items[1].category, "Event");
    }

    #[test]
    fn parses_atom_feed_entries_and_inline_img() {
        let sample_atom = r#"<?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>tag:albion,2026:1</id>
            <title>Guild Season 28 Starts Saturday</title>
            <link rel="alternate" href="https://albiononline.com/news/season-28" />
            <updated>2026-12-20T18:00:00Z</updated>
            <content type="html">&lt;img src="https://assets.albiononline.com/season28.jpg" /&gt;&lt;p&gt;Invasion Day begins at 18:00 UTC.&lt;/p&gt;</content>
          </entry>
        </feed>"#;

        let items = parse_rss_or_atom(sample_atom, "albiononline.com", 4);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Guild Season 28 Starts Saturday");
        assert_eq!(items[0].url, "https://albiononline.com/news/season-28");
        assert_eq!(
            items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/season28.jpg")
        );
        assert_eq!(items[0].category, "Season");
        assert!(items[0].summary.contains("Invasion Day begins"));
    }

    #[test]
    fn parses_steam_announcements_json_with_clan_image_bbcode() {
        let sample_json = r#"{
          "appnews": {
            "appid": 761890,
            "newsitems": [
              {
                "gid": "44556677",
                "title": "Hotfix 12.1 Deployed",
                "url": "https://steamcommunity.com/games/761890/announcements/detail/44556677",
                "contents": "[img]{STEAM_CLAN_IMAGE}/33120412/banner_hotfix.jpg[/img]\nCombat balance fixes and dungeon loot improvements.",
                "feedlabel": "Community Announcements",
                "date": 1766400000
              }
            ]
          }
        }"#;

        let items = parse_steam_news_json(sample_json, 5);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "steam-44556677");
        assert_eq!(items[0].title, "Hotfix 12.1 Deployed");
        assert_eq!(
            items[0].image_url.as_deref(),
            Some("https://clan.fastly.steamstatic.com/images/33120412/banner_hotfix.jpg")
        );
        assert_eq!(items[0].category, "Patch Notes");
        assert!(items[0].summary.contains("Combat balance fixes"));

        let attr_json = r#"{
          "appnews": {
            "appid": 761890,
            "newsitems": [
              {
                "gid": "99887766",
                "title": "New Dev Talk",
                "url": "https://steamcommunity.com/games/761890/announcements/detail/99887766",
                "contents": "[img src=\"{STEAM_CLAN_IMAGE}/33120412/devtalk.png\"][/img] Summary text.",
                "feedlabel": "Community Announcements",
                "date": 1766400000
              }
            ]
          }
        }"#;
        let attr_items = parse_steam_news_json(attr_json, 5);
        assert_eq!(attr_items.len(), 1);
        assert_eq!(
            attr_items[0].image_url.as_deref(),
            Some("https://clan.fastly.steamstatic.com/images/33120412/devtalk.png")
        );
    }

    #[test]
    fn rejects_malformed_feed_and_provides_graceful_fallback() {
        assert!(parse_albion_web_news_html("<html>Just a moment...</html>", Language::Es, 5).is_empty());
        assert!(parse_rss_or_atom("<html>Not an RSS feed</html>", "test", 5).is_empty());
        assert!(parse_steam_news_json("{bad json", 5).is_empty());

        let fallback_es = fallback_news_items(Language::Es, 4);
        assert_eq!(fallback_es.len(), 4);
        assert!(fallback_es.iter().all(|item| item.url.starts_with("https://")));
        assert!(fallback_es.iter().all(|item| item.image_url.is_none()));
        assert_eq!(fallback_es[0].url, "https://albiononline.com/es/news");

        let fallback_en = fallback_news_items(Language::En, 4);
        assert_eq!(fallback_en[0].url, "https://albiononline.com/en/news");
    }

    #[test]
    fn cache_returns_fresh_entries_without_network_and_validates_external_urls() {
        let client = AlbionNewsClient::new();
        {
            let mut guard = client.cache.lock().unwrap();
            guard.insert(
                Language::Es,
                CachedNews {
                    fetched_at: Instant::now(),
                    fetched_at_utc: "2026-12-27T05:00:00Z".to_string(),
                    items: vec![AlbionNewsItem {
                        id: "cached-1".to_string(),
                        title: "Cached Albion News".to_string(),
                        url: "https://albiononline.com/es/news/cached".to_string(),
                        published_at_utc: "2026-12-27T05:00:00Z".to_string(),
                        summary: "Cached summary".to_string(),
                        image_url: Some("https://assets.albiononline.com/test.jpg".to_string()),
                        category: "News".to_string(),
                        source: "albiononline.com".to_string(),
                        body_blocks: Vec::new(),
                    }],
                    source_label: "albiononline.com".to_string(),
                },
            );
        }

        let cached = client.read_fresh_cache(Language::Es, 4).expect("fresh cache");
        assert!(cached.cached);
        assert!(!cached.is_fallback);
        assert_eq!(cached.items.len(), 1);
        assert!(client.read_fresh_cache(Language::En, 4).is_none());

        assert!(validate_external_https_url("https://albiononline.com/es/news").is_ok());
        assert!(validate_external_https_url("https://github.com/giomarhuacho150/Endurance").is_ok());
        assert!(
            validate_external_https_url("https://github.com/giomarhuacho150/Endurance/releases")
                .is_ok()
        );
        assert!(validate_external_https_url("https://discord.gg/example").is_ok());
        assert!(validate_external_https_url("https://discord.com/invite/example").is_ok());
        assert!(validate_external_https_url("https://npcap.com/#download").is_ok());
        assert!(validate_external_https_url("http://albiononline.com").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
        assert!(validate_external_https_url("https://user:pass@github.com").is_err());
        assert!(validate_external_https_url("https://").is_err());
        for bad in ["https://localhost/", "https://127.0.0.1/", "https://[::1]/",
                    "https://github.com:1234/", "https://example.org/?redirect=https://github.com",
                    "https://github.com/redirect", "https://example.org/\\hidden"] {
            assert!(validate_external_https_url(bad).is_err());
        }
        assert!(news_url("https://albiononline.com.example.org/news/test").is_none());
        assert!(news_url("https://albiononline.com/logout").is_none());
        assert!(news_url("https://albiononline.com/en/news/test").is_some());
        assert!(news_url("https://albiononline.com/es/video/dev-talk-test").is_some());
        assert_eq!(
            news_url("https://steamstore-a.akamaihd.net/news/externalpost/steam_community_announcements/123456").as_deref(),
            Some("https://store.steampowered.com/news/externalpost/steam_community_announcements/123456")
        );

        // Trusted redirect policy whitelist checks
        for ok_url in [
            "https://albiononline.com/es/news",
            "https://www.albiononline.com/es/news/parche",
            "https://serverstatus.albiononline.com/",
            "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/",
            "https://store.steampowered.com/news/app/761890/view/123",
            "https://steamcommunity.com/games/761890/announcements/detail/123",
            "https://translate.googleapis.com/translate_a/single",
            "https://clients5.google.com/translate_a/t",
        ] {
            let parsed = reqwest::Url::parse(ok_url).unwrap();
            assert!(is_allowed_news_redirect_url(&parsed), "should allow {ok_url}");
        }
        for blocked_url in [
            "http://albiononline.com/es/news",
            "https://albiononline.com.evil.com/es/news",
            "https://evil.example.com/news",
            "https://albiononline.com:8443/es/news",
            "https://user:pass@albiononline.com/es/news",
            "https://127.0.0.1/es/news",
        ] {
            let parsed = reqwest::Url::parse(blocked_url).unwrap();
            assert!(!is_allowed_news_redirect_url(&parsed), "should block {blocked_url}");
        }

        // Dev-talk/video articles in Spanish Albion news feed parse cleanly
        let video_html = r#"
        <section class="news-list">
          <article class="news-card">
            <a href="/es/video/charla-dev-reinos-divididos">
              <img data-src="https://assets.albiononline.com/uploads/devtalk.jpg" />
              <h3>Charla con los desarrolladores: Reinos Divididos</h3>
            </a>
          </article>
        </section>"#;
        let video_items = parse_albion_web_news_html(video_html, Language::Es, 4);
        assert_eq!(video_items.len(), 1);
        assert_eq!(
            video_items[0].url,
            "https://albiononline.com/es/video/charla-dev-reinos-divididos"
        );
        assert_eq!(video_items[0].category, "Dev Talk");
    }

    #[test]
    fn extracts_og_image_and_sibling_card_thumbnails() {
        let article_html = r#"
        <html><head>
          <meta property="og:title" content="Albion Update" />
          <meta property="og:image" content="https://assets.albiononline.com/uploads/media/default/media/cover_hd.jpg" />
        </head></html>"#;
        assert_eq!(
            extract_og_image_from_html(article_html).as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/cover_hd.jpg")
        );

        let sibling_html = r#"
        <div class="news-card">
          <div class="thumb" style="background-image: url('https://assets.albiononline.com/uploads/media/default/media/sibling_art.webp')"></div>
          <div class="content">
            <h3><a href="/es/news/nueva-temporada-albion">Nueva Temporada de Albion</a></h3>
          </div>
        </div>"#;
        let items = parse_albion_web_news_html(sibling_html, Language::Es, 4);
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/sibling_art.webp")
        );
    }

    #[test]
    fn normalizes_protocol_relative_steam_thumbnails_and_strips_raw_urls_from_excerpts() {
        let steam_payload = r#"{
          "appnews": {
            "appid": 761890,
            "newsitems": [
              {
                "gid": "77889900",
                "title": "Albion Online: Wild Blood Update",
                "url": "https://steamcommunity.com/games/761890/announcements/detail/77889900",
                "contents": "[img]//assets.albiononline.com/uploads/media/default/media/wild_blood_cover.jpeg[/img]\n[url=https://albiononline.com/news]Read more[/url] //assets.albiononline.com/uploads/media/default/media/extra.png Discover shapeshifter weapons, tracking, and awakened items. Visit https://albiononline.com/changelog for details.",
                "feedlabel": "Community Announcements",
                "date": 1766500000
              },
              {
                "gid": "77889901",
                "title": "Guild Season 30 Recap",
                "url": "https://steamcommunity.com/games/761890/announcements/detail/77889901",
                "contents": "<img src=\"//assets.albiononline.com/uploads/media/default/media/season30.jpg\" /> [previewyoutube=dQw4w9WgXcQ;full][/previewyoutube] Territories reset this Saturday with new crystal rewards.",
                "feedlabel": "Community Announcements",
                "date": 1766490000
              }
            ]
          }
        }"#;

        let items = parse_steam_news_json(steam_payload, 5);
        assert_eq!(items.len(), 2);

        // 1) Protocol-relative [img]//assets...[/img] resolves cleanly to https:// without trailing BBCode
        assert_eq!(
            items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/wild_blood_cover.jpeg")
        );
        assert!(!items[0].summary.contains("//assets.albiononline.com"));
        assert!(!items[0].summary.contains("https://"));
        assert!(!items[0].summary.contains("[img]"));
        assert!(!items[0].summary.contains("[/img]"));
        assert!(!items[0].summary.contains(".jpeg"));
        assert!(!items[0].summary.contains(".png"));
        assert!(items[0].summary.contains("Discover shapeshifter weapons"));

        // 2) Protocol-relative HTML <img src="//assets..."> + [previewyoutube] stripped cleanly
        assert_eq!(
            items[1].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/season30.jpg")
        );
        assert!(!items[1].summary.contains("//assets.albiononline.com"));
        assert!(!items[1].summary.contains("previewyoutube"));
        assert!(items[1].summary.contains("Territories reset this Saturday"));

        // 3) Protocol-relative RSS media:thumbnail
        let rss_proto_rel = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <item>
              <guid>rss-proto-1</guid>
              <title>Crystal League Finals</title>
              <link>https://albiononline.com/news/crystal-finals</link>
              <media:thumbnail url="//assets.albiononline.com/uploads/media/default/media/crystal.webp" />
              <description><![CDATA[<p>Watch live //assets.albiononline.com/uploads/media/inline.jpg finals this weekend.</p>]]></description>
            </item>
          </channel>
        </rss>"#;
        let rss_items = parse_rss_or_atom(rss_proto_rel, "albiononline.com", 4);
        assert_eq!(rss_items.len(), 1);
        assert_eq!(
            rss_items[0].image_url.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/crystal.webp")
        );
        assert!(!rss_items[0].summary.contains("//assets.albiononline.com"));
        assert!(rss_items[0].summary.contains("Watch live finals this weekend."));
    }

    #[test]
    fn extracts_full_structured_article_body_from_steam_bbcode_and_albion_html() {
        let steam_payload = r#"{
          "appnews": {
            "appid": 761890,
            "newsitems": [
              {
                "gid": "55667788",
                "title": "Season 31 Balance Patch",
                "url": "https://steamcommunity.com/games/761890/announcements/detail/55667788",
                "contents": "[img]//assets.albiononline.com/uploads/cover.jpg[/img]\n[h2]Combat Changes[/h2]\nWeapons have been tuned across ZvZ and small scale.\n[list][*]Carving Sword pierce adjusted.[*]Fallen Staff cooldown reduced.[/list]\n[img]{STEAM_CLAN_IMAGE}/33120412/inline_art.png[/img]\nVisit https://albiononline.com/changelog for full tables.",
                "feedlabel": "Community Announcements",
                "date": 1766500000
              }
            ]
          }
        }"#;

        let items = parse_steam_news_json(steam_payload, 5);
        assert_eq!(items.len(), 1);
        let blocks = &items[0].body_blocks;
        assert!(blocks.iter().any(|b| matches!(b, NewsBodyBlock::Heading { text } if text == "Combat Changes")));
        assert!(blocks.iter().any(|b| matches!(b, NewsBodyBlock::Paragraph { text } if text.contains("Weapons have been tuned"))));
        assert!(blocks.iter().any(|b| matches!(b, NewsBodyBlock::List { items } if items.len() == 2 && items[0].contains("Carving Sword"))));
        // Cover image deduplicated, inline Steam CDN image preserved as HTTPS
        assert!(!blocks.iter().any(|b| matches!(b, NewsBodyBlock::Image { url } if url.ends_with("cover.jpg"))));
        assert!(blocks.iter().any(|b| matches!(b, NewsBodyBlock::Image { url } if url == "https://clan.fastly.steamstatic.com/images/33120412/inline_art.png")));

        // Official Albion web HTML article extraction
        let web_html = r#"
        <html>
          <head><meta property="og:image" content="https://assets.albiononline.com/uploads/hero.webp" /></head>
          <body>
            <nav><a href="/news">News</a></nav>
            <script>console.log("ignore me");</script>
            <article>
              <h2>Resumen del parche</h2>
              <p>Nuevos ajustes de territorios y recompensas.</p>
              <ul>
                <li>Cofres mejorados en caminos de Avalon.</li>
                <li>Nuevo balance de armas cuerpo a cuerpo.</li>
              </ul>
              <img data-src="//assets.albiononline.com/uploads/detail_shot.jpg" />
            </article>
            <footer>Copyright SBI</footer>
          </body>
        </html>"#;

        let html_blocks = extract_article_body_from_html(
            web_html,
            Some("https://assets.albiononline.com/uploads/hero.webp"),
        );
        assert!(html_blocks.iter().any(|b| matches!(b, NewsBodyBlock::Heading { text } if text == "Resumen del parche")));
        assert!(html_blocks.iter().any(|b| matches!(b, NewsBodyBlock::Paragraph { text } if text.contains("Nuevos ajustes"))));
        assert!(html_blocks.iter().any(|b| matches!(b, NewsBodyBlock::List { items } if items.len() == 2)));
        assert!(html_blocks.iter().any(|b| matches!(b, NewsBodyBlock::Image { url } if url == "https://assets.albiononline.com/uploads/detail_shot.jpg")));
        assert!(!html_blocks.iter().any(|b| format!("{b:?}").contains("console.log")));
    }

    #[test]
    fn parses_translation_endpoints_and_serves_cached_translations() {
        let gtx_json = r#"[[["Notas de parche: Reinos Divididos\n","Patch Notes: Realm Divided\n",null,null,10],["Ajustes de combate y botín.","Combat and loot adjustments.",null,null,10]],null,"en"]"#;
        let gtx = parse_google_gtx_response(gtx_json).expect("gtx should parse");
        assert_eq!(
            gtx,
            "Notas de parche: Reinos Divididos\nAjustes de combate y botín."
        );

        let mm_json = r#"{"responseData":{"translatedText":"Nuevas recompensas de temporada &amp; cofres."}}"#;
        let mm = parse_mymemory_response(mm_json).expect("mymemory should parse");
        assert_eq!(mm, "Nuevas recompensas de temporada & cofres.");

        let mm_warn = r#"{"responseData":{"translatedText":"MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS"}}"#;
        assert!(parse_mymemory_response(mm_warn).is_none());

        let client = AlbionNewsClient::new();
        let key = build_translation_cache_key("es", "steam-123", &["Hello world".to_string()]);
        client.store_translation_cache(key, vec!["Hola mundo".to_string()], "google-gtx");

        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt
            .block_on(client.translate_texts(&TranslateNewsPayload {
                cache_key: "steam-123".to_string(),
                texts: vec!["Hello world".to_string()],
                target_lang: "es".to_string(),
            }))
            .expect("cached translation should succeed offline");
        assert!(res.cached);
        assert_eq!(res.texts, vec!["Hola mundo".to_string()]);
    }

    #[test]
    fn chunks_and_splits_marked_translations_and_reads_sqlite_cache() {
        let segments = vec![
            "Patch Notes: Wild Blood".to_string(),
            "Combat balance updates across ZvZ.\nIncludes weapon tweaks.".to_string(),
            "New crystal weapons added.".to_string(),
        ];
        let chunks = build_translation_chunks(&segments, 1500, 14);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].len(), 3);

        let refs: Vec<&str> = chunks[0].iter().map(|(_, s)| s.as_str()).collect();
        let joined = join_chunk_with_markers(&refs);
        assert!(joined.contains("[[[9101]]]"));
        assert!(joined.contains("[[[9102]]]"));

        // Tolerates extra spaces / modified brackets introduced by translation engines
        let simulated_gtx = "Notas de parche: Sangre Salvaje\n[ [ [ 9101 ] ] ]\nActualizaciones de combate.\nIncluye ajustes de armas.\n[[9102]]\nNuevas armas de cristal.";
        let split = split_chunk_by_markers(simulated_gtx, 3).expect("marker split should succeed");
        assert_eq!(split[0], "Notas de parche: Sangre Salvaje");
        assert!(split[1].contains("Actualizaciones de combate."));
        assert_eq!(split[2], "Nuevas armas de cristal.");

        // SQLite persisted translation should satisfy translate_texts_with_db offline on a cold client
        let db = Database::open_in_memory().expect("in-memory sqlite");
        let cold_client = AlbionNewsClient::new();
        let key = build_translation_cache_key("es", "steam-persist", &segments);
        db.save_news_translation(
            &key,
            "es",
            "google-gtx",
            &[
                "Notas de parche".to_string(),
                "Ajustes".to_string(),
                "Armas nuevas".to_string(),
            ],
        )
        .expect("seed sqlite translation");

        let rt = tokio::runtime::Runtime::new().unwrap();
        let loaded = rt
            .block_on(cold_client.translate_texts_with_db(
                Some(&db),
                &TranslateNewsPayload {
                    cache_key: "steam-persist".to_string(),
                    texts: segments,
                    target_lang: "es".to_string(),
                },
            ))
            .expect("cold client should load persisted sqlite translation offline");
        assert!(loaded.cached);
        assert_eq!(loaded.provider, "google-gtx");
        assert_eq!(loaded.texts[0], "Notas de parche");
    }

    #[test]
    fn matches_spanish_albion_announcement_against_steam_feed_and_reads_sqlite_article_cache() {
        assert!(is_cloudflare_challenge_html(
            "<html><title>Just a moment...</title><body>Enable JavaScript and cookies to continue</body></html>"
        ));
        assert!(!is_cloudflare_challenge_html(
            "<html><body><article><p>Notas oficiales del parche.</p></article></body></html>"
        ));

        let steam_items = vec![
            AlbionNewsItem {
                id: "steam-1".to_string(),
                title: "Patch Notes: Realm Divided #5".to_string(),
                url: "https://steamcommunity.com/games/761890/announcements/detail/1".to_string(),
                published_at_utc: "2026-12-22T14:00:00Z".to_string(),
                summary: "Combat balance adjustments and faction warfare improvements.".to_string(),
                image_url: Some("https://assets.albiononline.com/realm.jpg".to_string()),
                category: "Patch Notes".to_string(),
                source: "Albion Online".to_string(),
                body_blocks: vec![
                    NewsBodyBlock::Paragraph {
                        text: "Combat balance adjustments have been deployed across all regions with improvements to faction warfare and territory scoring.".to_string(),
                    },
                    NewsBodyBlock::Paragraph {
                        text: "Check the detailed weapon tables and armor cooldown changes included in this update.".to_string(),
                    },
                ],
            },
            AlbionNewsItem {
                id: "steam-2".to_string(),
                title: "Winter Challenge 2026".to_string(),
                url: "https://steamcommunity.com/games/761890/announcements/detail/2".to_string(),
                published_at_utc: "2026-12-14T10:00:00Z".to_string(),
                summary: "Earn points all month for the Frost Ram mount.".to_string(),
                image_url: None,
                category: "Event".to_string(),
                source: "Albion Online".to_string(),
                body_blocks: vec![],
            },
        ];

        let matched = find_matching_steam_article(
            &steam_items,
            "https://albiononline.com/es/news/reinos-divididos-parche-5",
            "Notas de parche: Reinos Divididos #5",
        )
        .expect("should match Spanish announcement to Steam item");
        assert_eq!(matched.id, "steam-1");
        assert!(has_substantial_article_body(&matched.body_blocks));

        // Verify cold client serves persisted article body from SQLite offline
        let db = Database::open_in_memory().expect("in-memory sqlite");
        let cached_url = "https://albiononline.com/es/news/reinos-divididos-parche-5";
        let cached_blocks_json = serde_json::to_string(&matched.body_blocks).unwrap();
        db.save_news_article_body(
            cached_url,
            Some("https://assets.albiononline.com/realm.jpg"),
            "albiononline.com",
            true,
            &cached_blocks_json,
        )
        .expect("seed sqlite article body");

        let client = AlbionNewsClient::new();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt
            .block_on(client.fetch_article_body(
                Some(&db),
                cached_url,
                "Notas de parche: Reinos Divididos #5",
            ))
            .expect("sqlite cached article body should load offline");
        assert!(res.cached);
        assert!(!res.blocked);
        assert!(res.is_spanish);
        assert_eq!(res.body_blocks.len(), 2);
    }

    #[test]
    fn splits_long_paragraphs_at_sentence_boundaries_and_parses_clients5_responses() {
        let long_para = (0..18)
            .map(|i| {
                format!(
                    "Sentence number {i} describes detailed combat balance changes and new Avalonian dungeon rewards across Albion Online."
                )
            })
            .collect::<Vec<_>>()
            .join(" ");
        assert!(long_para.chars().count() > 1800);

        let segments = vec![
            "Updates From the Devs".to_string(),
            long_para.clone(),
            "See you in Albion!".to_string(),
        ];

        let pieces = expand_segments_to_safe_pieces(&segments, 950);
        assert!(pieces.len() >= 4, "long paragraph should split into safe pieces");
        assert!(pieces.iter().all(|(_, text)| text.chars().count() <= 950));

        let chunks = build_piece_translation_chunks(&pieces, 950, 8);
        assert!(chunks.len() >= 2);
        for chunk in &chunks {
            let total_chars: usize = chunk.iter().map(|(_, s)| s.chars().count()).sum();
            assert!(total_chars <= 950);
        }

        // Reassembly preserves exact paragraph order and boundaries
        let fake_translated: Vec<String> = pieces.iter().map(|(_, s)| s.clone()).collect();
        let reassembled = reassemble_translated_pieces(segments.len(), &pieces, &fake_translated);
        assert_eq!(reassembled.len(), 3);
        assert_eq!(reassembled[0], "Updates From the Devs");
        assert_eq!(reassembled[1], long_para);
        assert_eq!(reassembled[2], "See you in Albion!");

        // Clients5 response parser handles both nested and flat JSON array shapes
        let c5_nested = r#"[["Novedades de los desarrolladores","en"]]"#;
        assert_eq!(
            parse_google_clients5_response(c5_nested).as_deref(),
            Some("Novedades de los desarrolladores")
        );
        let c5_flat = r#"["Fuego: Foco de creadores"]"#;
        assert_eq!(
            parse_google_clients5_response(c5_flat).as_deref(),
            Some("Fuego: Foco de creadores")
        );
        assert!(parse_google_clients5_response("[]").is_none());
    }

    #[test]
    fn strips_albion_sidebar_svg_multiline_anchors_footer_and_duplicate_cover() {
        let realistic_albion_html = r#"<!DOCTYPE html>
        <html lang="es">
          <head>
            <meta property="og:image" content="https://assets.albiononline.com/uploads/media/default/media/reinos_hero.webp?w=1200" />
          </head>
          <body>
            <header>
              <nav><a href="/es/news">Noticias</a></nav>
            </header>
            <main class="news-page">
              <div class="news-detail__content">
                <img src="https://assets.albiononline.com/uploads/media/default/media/reinos_hero.webp" alt="Portada" />
                <div class="social-share">
                  <a
                    class="social-link"
                    target="_blank"
                    href="https://www.facebook.com/albiononline">
                    <svg
                      class="icon-fb"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24">
                      <path d="M12 2L2 22h20z" />
                    </svg>
                    Compartir
                  </a>
                </div>
                <h2>Novedades de la temporada</h2>
                <p>
                  Llegan cambios importantes al combate en mundo abierto y
                  <a
                    target="_blank"
                    href="https://albiononline.com/es/changelog">
                    notas completas de balance
                  </a>
                  para todos los servidores.
                </p>
                <ul>
                  <li>Nuevas recompensas de facción &amp; cofres mejorados.</li>
                  <li>Ajustes de crafteo en escondites de Zona Negra.</li>
                </ul>
                <img data-src="//assets.albiononline.com/uploads/media/default/media/inline_combat.jpg" />
                <h3>Noticias recientes</h3>
                <p>Otro artículo del widget que nunca debe aparecer.</p>
                <h3>Albion Online en Twitch</h3>
                <p>Directos destacados de la comunidad.</p>
                <h3>Videos recientes</h3>
                <p>Dev Talk anterior.</p>
                <p>Trabajos</p>
                <p>Google Play</p>
                <p>Apple</p>
              </div>
              <div class="news-sidebar">
                <h3>Noticias recientes</h3>
                <a
                  target="_blank"
                  href="https://www.facebook.com/albiononline">Facebook</a>
              </div>
            </main>
            <footer>
              <p>Trabajos · Google Play · Apple · Sandbox Interactive GmbH</p>
            </footer>
          </body>
        </html>"#;

        let cover = extract_og_image_from_html(realistic_albion_html);
        assert_eq!(
            cover.as_deref(),
            Some("https://assets.albiononline.com/uploads/media/default/media/reinos_hero.webp?w=1200")
        );

        let blocks = extract_article_body_from_html(realistic_albion_html, cover.as_deref());
        assert!(is_clean_article_body(&blocks));
        assert!(blocks
            .iter()
            .any(|b| matches!(b, NewsBodyBlock::Heading { text } if text == "Novedades de la temporada")));
        assert!(blocks.iter().any(|b| matches!(
            b,
            NewsBodyBlock::Paragraph { text }
                if text.contains("cambios importantes al combate")
                    && text.contains("notas completas de balance")
        )));
        assert!(blocks.iter().any(|b| matches!(
            b,
            NewsBodyBlock::List { items }
                if items.len() == 2 && items[0].contains("facción & cofres")
        )));
        // Distinct inline image preserved; hero cover image deduplicated!
        assert!(blocks.iter().any(|b| matches!(
            b,
            NewsBodyBlock::Image { url }
                if url == "https://assets.albiononline.com/uploads/media/default/media/inline_combat.jpg"
        )));
        assert!(!blocks.iter().any(|b| matches!(
            b,
            NewsBodyBlock::Image { url } if url.contains("reinos_hero.webp")
        )));

        // Zero leaked SVG, anchor attributes, sidebar widgets, or legal footer!
        let serialized = serde_json::to_string(&blocks).unwrap();
        for forbidden in [
            "xmlns=",
            "http://www.w3.org/2000/svg",
            "target=",
            "href=",
            "facebook.com",
            "Noticias recientes",
            "Albion Online en Twitch",
            "Videos recientes",
            "Trabajos",
            "Google Play",
            "Apple",
            "Sandbox Interactive",
            "Otro artículo del widget",
        ] {
            assert!(
                !serialized.contains(forbidden),
                "Leaked forbidden string `{forbidden}` in extracted blocks: {serialized}"
            );
        }
    }

    #[test]
    fn edition_keeps_the_latest_25_distinct_official_articles() {
        let items = (1..=30).flat_map(|day| {
            let item = AlbionNewsItem {
                id: format!("steam-{day}"),
                title: format!("Season patch {day}"),
                url: format!("https://store.steampowered.com/news/app/761890/view/{day}"),
                published_at_utc: format!("2026-12-{day:02}T00:00:00Z"),
                source: "Albion Online".into(),
                summary: String::new(),
                image_url: None,
                category: "News".into(),
                body_blocks: vec![],
            };
            [item.clone(), item]
        });
        let edition = recent_news(items.collect());
        assert_eq!(edition.len(), 25);
        for (index, item) in edition.iter().enumerate() {
            assert_eq!(item.id, format!("steam-{}", 30 - index));
        }
    }

    #[test]
    fn merge_unique_news_items_tops_up_short_feeds_without_duplicates() {
        let mut base = vec![
            AlbionNewsItem {
                id: "albion-patch-5".into(),
                title: "Notas de parche: Reinos Divididos 5".into(),
                url: "https://albiononline.com/es/news/reinos-divididos-5".into(),
                published_at_utc: "2026-12-22T14:00:00Z".into(),
                summary: "Cambios".into(),
                image_url: None,
                category: "Patch Notes".into(),
                source: "albiononline.com".into(),
                body_blocks: vec![],
            },
            AlbionNewsItem {
                id: "albion-winter".into(),
                title: "Desafío de Invierno 2026".into(),
                url: "https://albiononline.com/es/news/desafio-invierno-2026".into(),
                published_at_utc: "2026-12-14T10:00:00Z".into(),
                summary: "Evento".into(),
                image_url: None,
                category: "Event".into(),
                source: "albiononline.com".into(),
                body_blocks: vec![],
            },
        ];
        let extra = vec![
            // Duplicate URL (with trailing slash and www) must be skipped
            AlbionNewsItem {
                id: "dup-url".into(),
                title: "Duplicado URL".into(),
                url: "https://www.albiononline.com/es/news/reinos-divididos-5/".into(),
                published_at_utc: "2026-12-22T14:00:00Z".into(),
                summary: "".into(),
                image_url: None,
                category: "News".into(),
                source: "albiononline.com".into(),
                body_blocks: vec![],
            },
            // Distinct official articles top up the feed up to cap
            AlbionNewsItem {
                id: "albion-season-26".into(),
                title: "Temporada 26: Fechas de invasión".into(),
                url: "https://albiononline.com/es/news/temporada-26-invasiones".into(),
                published_at_utc: "2026-12-10T10:00:00Z".into(),
                summary: "Calendario".into(),
                image_url: None,
                category: "Season".into(),
                source: "albiononline.com".into(),
                body_blocks: vec![],
            },
            AlbionNewsItem {
                id: "steam-dev-talk".into(),
                title: "Dev Talk: Crystal Weapons".into(),
                url: "https://store.steampowered.com/news/app/761890/view/999".into(),
                published_at_utc: "2026-12-08T10:00:00Z".into(),
                summary: "Weapons preview".into(),
                image_url: None,
                category: "Dev Talk".into(),
                source: "Albion Online Official".into(),
                body_blocks: vec![],
            },
        ];
        merge_unique_news_items(&mut base, extra, NEWS_LIMIT);
        assert_eq!(base.len(), 4);
        assert_eq!(base[2].id, "albion-season-26");
        assert_eq!(base[3].id, "steam-dev-talk");
    }
}

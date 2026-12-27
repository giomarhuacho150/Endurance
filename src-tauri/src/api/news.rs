use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};

use crate::core::config::AlbionServer;
use crate::core::i18n::Language;

const NEWS_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const SERVER_STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
const NEWS_USER_AGENT: &str = "Pandora-Albion-Companion/1.0";
const ALBION_NEWS_ES_URL: &str = "https://albiononline.com/es/news";
const ALBION_NEWS_EN_URL: &str = "https://albiononline.com/en/news";
const ALBION_RSS_URL: &str = "https://albiononline.com/news.rss";
const STEAM_ALBION_NEWS_API_URL: &str = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=761890&count=12&feeds=steam_community_announcements&maxlength=0&format=json";
const STEAM_ALBION_RSS_URL: &str = "https://steamcommunity.com/ogg/761890/announcements/rss";
const STEAM_CLAN_IMAGE_CDN: &str = "https://clan.fastly.steamstatic.com/images/";

const AMERICAS_STATUS_URLS: &[&str] = &[
    "https://serverstatus.albiononline.com/",
    "http://serverstatus.albiononline.com/",
];
const EUROPE_STATUS_URLS: &[&str] = &[
    "https://serverstatus-ams.albiononline.com/",
    "http://serverstatus-ams.albiononline.com/",
];
const ASIA_STATUS_URLS: &[&str] = &[
    "http://serverstatus-sgp.albiononline.com/",
    "https://serverstatus-sgp.albiononline.com/",
];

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

pub struct AlbionNewsClient {
    http: Client,
    status_http: Client,
    cache: Mutex<HashMap<Language, CachedNews>>,
    status_cache: Mutex<Option<CachedServerStatus>>,
}

impl Default for AlbionNewsClient {
    fn default() -> Self {
        Self::new()
    }
}

impl AlbionNewsClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .user_agent(NEWS_USER_AGENT)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(8))
            .build()
            .unwrap_or_else(|_| Client::new());

        let status_http = Client::builder()
            .user_agent(NEWS_USER_AGENT)
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            http,
            status_http,
            cache: Mutex::new(HashMap::new()),
            status_cache: Mutex::new(None),
        }
    }

    pub async fn fetch_news(
        &self,
        language: Language,
        force_refresh: bool,
        limit: usize,
    ) -> AlbionNewsResponse {
        let limit = limit.clamp(1, 12);

        if !force_refresh {
            if let Some(resp) = self.read_fresh_cache(language, limit) {
                return resp;
            }
        }

        if let Some((items, source_label)) = self.fetch_live_waterfall(language, limit).await {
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
        limit: usize,
    ) -> Option<(Vec<AlbionNewsItem>, String)> {
        let fetch_cap = limit.max(8);

        // 1) Official Albion Online localized news portal (https://albiononline.com/{es|en}/news).
        let web_url = official_news_url(language);
        if let Ok(resp) = self.http.get(web_url).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let parsed = parse_albion_web_news_html(&body, language, fetch_cap);
                    if !parsed.is_empty() {
                        return Some((parsed, "albiononline.com".to_string()));
                    }
                }
            }
        }

        // 2) Official Albion Online RSS feed if available.
        if let Ok(resp) = self.http.get(ALBION_RSS_URL).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let parsed = parse_rss_or_atom(&body, "albiononline.com", fetch_cap);
                    if !parsed.is_empty() {
                        return Some((parsed, "albiononline.com".to_string()));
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
                        return Some((parsed, "Albion Online Official".to_string()));
                    }
                }
            }
        }

        // 4) Official Steam Announcements RSS fallback.
        if let Ok(resp) = self.http.get(STEAM_ALBION_RSS_URL).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    let parsed = parse_rss_or_atom(&body, "Albion Online Official", fetch_cap);
                    if !parsed.is_empty() {
                        return Some((parsed, "Albion Online Official".to_string()));
                    }
                }
            }
        }

        None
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
        for (full_anchor, open_tag, inner_html) in anchor_blocks {
            let Some(raw_href) = extract_attr_value(&open_tag, "href") else {
                continue;
            };
            let Some(url) = normalize_albion_article_url(&raw_href, language) else {
                continue;
            };

            let image_url = extract_albion_artwork_url(&full_anchor);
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

fn extract_anchor_elements(html: &str) -> Vec<(String, String, String)> {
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
        results.push((full.to_string(), open_tag.to_string(), inner.to_string()));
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
    } else if clean.starts_with('/') {
        clean
    } else {
        return None;
    };

    let slug = path
        .strip_prefix("/es/news/")
        .or_else(|| path.strip_prefix("/en/news/"))
        .or_else(|| path.strip_prefix("/news/"))?;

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

    let canonical_path = if path.starts_with("/es/news/") || path.starts_with("/en/news/") {
        path.to_string()
    } else {
        format!("/{}/news/{}", lang_prefix, slug)
    };

    sanitize_http_url(&format!("https://albiononline.com{}", canonical_path))
}

fn extract_albion_artwork_url(block: &str) -> Option<String> {
    // 1) Look for explicit official assets.albiononline.com image URLs anywhere in attributes/styles.
    let decoded = decode_xml_entities(block);
    let lower = decoded.to_ascii_lowercase();
    for needle in [
        "https://assets.albiononline.com/",
        "http://assets.albiononline.com/",
        "//assets.albiononline.com/",
    ] {
        let mut cursor = 0usize;
        while let Some(rel) = lower[cursor..].find(needle) {
            let start = cursor + rel;
            let rest = &decoded[start..];
            let end = rest
                .find(|c: char| {
                    c.is_whitespace() || matches!(c, '"' | '\'' | ')' | '<' | '>' | ',')
                })
                .unwrap_or(rest.len());
            let candidate = &rest[..end];
            let normalized = if candidate.starts_with("//") {
                format!("https:{}", candidate)
            } else {
                candidate.to_string()
            };
            if is_likely_image_url(&normalized) {
                if let Some(clean) = sanitize_http_url(&normalized) {
                    return Some(clean);
                }
            }
            cursor = start + end.max(1);
        }
    }

    // 2) Fallback to <img data-src / src> inside the card.
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("<img") {
        let start = cursor + rel;
        let Some(end_rel) = decoded[start..].find('>') else {
            break;
        };
        let tag = &decoded[start..=start + end_rel];
        for attr in ["data-src", "data-original", "src"] {
            if let Some(val) = extract_attr_value(tag, attr) {
                let normalized = if val.starts_with("//") {
                    format!("https:{}", val)
                } else {
                    val
                };
                if is_likely_image_url(&normalized) {
                    if let Some(clean) = sanitize_http_url(&normalized) {
                        return Some(clean);
                    }
                }
            }
        }
        cursor = start + end_rel + 1;
    }

    None
}

fn is_likely_image_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let without_query = lower.split('?').next().unwrap_or(&lower);
    without_query.ends_with(".jpg")
        || without_query.ends_with(".jpeg")
        || without_query.ends_with(".png")
        || without_query.ends_with(".webp")
        || lower.contains("assets.albiononline.com/uploads/")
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
        let url = sanitize_http_url(&item.url);
        if title.is_empty() || url.is_none() {
            continue;
        }
        let image_url = extract_image_from_text(&item.contents);
        let summary = build_clean_summary(&item.contents, 155);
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

        let Some(url) = sanitize_http_url(&raw_link) else {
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
                if let Some(clean) = sanitize_http_url(&expanded) {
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
    let expanded = expand_steam_clan_image_tokens(raw);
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
            if let Some(url) = sanitize_http_url(&decode_xml_entities(&src)) {
                return Some(url);
            }
        }
        let content_start = start + open_end_rel + 1;
        if let Some(end_rel) = lower[content_start..].find("[/img]") {
            let candidate = expanded[content_start..content_start + end_rel].trim();
            if let Some(url) = sanitize_http_url(&decode_xml_entities(candidate)) {
                return Some(url);
            }
            bb_cursor = content_start + end_rel + 6;
        } else {
            bb_cursor = content_start;
        }
    }

    // 2) HTML <img ... src="...">
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("<img") {
        let start = cursor + rel;
        let Some(end_rel) = expanded[start..].find('>') else {
            break;
        };
        let tag = &expanded[start..=start + end_rel];
        if let Some(src) = extract_attr_value(tag, "src") {
            if let Some(url) = sanitize_http_url(&decode_xml_entities(&src)) {
                return Some(url);
            }
        }
        cursor = start + end_rel + 1;
    }

    // 3) Direct assets.albiononline.com artwork URL embedded in text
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
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
        .replace("&#8217;", "’")
        .replace("&#8211;", "–")
        .replace("&#8212;", "—")
}

fn strip_html_and_bbcode(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_angle = false;
    let mut in_bracket = false;

    for ch in raw.chars() {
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

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn build_clean_summary(raw: &str, max_chars: usize) -> String {
    let stripped = strip_html_and_bbcode(&decode_xml_entities(raw));
    let collapsed = collapse_whitespace(&stripped);
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let truncated: String = collapsed.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{}…", truncated.trim_end())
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
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        let upgraded = if let Some(rest) = trimmed.strip_prefix("http://") {
            format!("https://{}", rest)
        } else {
            trimmed.to_string()
        };
        if !upgraded.chars().any(char::is_whitespace) {
            return Some(upgraded);
        }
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
    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(validate_external_https_url("http://albiononline.com").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
    }
}

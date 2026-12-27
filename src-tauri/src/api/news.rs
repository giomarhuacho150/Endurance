use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};

const NEWS_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const NEWS_USER_AGENT: &str = "Pandora-Albion-Companion/1.0";
const ALBION_RSS_URL: &str = "https://albiononline.com/news.rss";
const STEAM_ALBION_NEWS_API_URL: &str = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=761890&count=12&feeds=steam_community_announcements&maxlength=0&format=json";
const STEAM_ALBION_RSS_URL: &str = "https://steamcommunity.com/ogg/761890/announcements/rss";
const STEAM_CLAN_IMAGE_CDN: &str = "https://clan.fastly.steamstatic.com/images/";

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

#[derive(Debug, Clone)]
struct CachedNews {
    fetched_at: Instant,
    fetched_at_utc: String,
    items: Vec<AlbionNewsItem>,
    source_label: String,
}

pub struct AlbionNewsClient {
    http: Client,
    cache: Mutex<Option<CachedNews>>,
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

        Self {
            http,
            cache: Mutex::new(None),
        }
    }

    pub async fn fetch_news(&self, force_refresh: bool, limit: usize) -> AlbionNewsResponse {
        let limit = limit.clamp(1, 12);

        if !force_refresh {
            if let Some(resp) = self.read_fresh_cache(limit) {
                return resp;
            }
        }

        if let Some((items, source_label)) = self.fetch_live_waterfall(limit).await {
            let now_utc = Utc::now().to_rfc3339();
            if let Ok(mut guard) = self.cache.lock() {
                *guard = Some(CachedNews {
                    fetched_at: Instant::now(),
                    fetched_at_utc: now_utc.clone(),
                    items: items.clone(),
                    source_label: source_label.clone(),
                });
            }
            return AlbionNewsResponse {
                items: items.into_iter().take(limit).collect(),
                cached: false,
                is_fallback: false,
                fetched_at_utc: now_utc,
                source_label,
            };
        }

        if let Some(stale) = self.read_stale_cache(limit) {
            return stale;
        }

        AlbionNewsResponse {
            items: fallback_news_items(limit),
            cached: false,
            is_fallback: true,
            fetched_at_utc: Utc::now().to_rfc3339(),
            source_label: "offline-fallback".to_string(),
        }
    }

    fn read_fresh_cache(&self, limit: usize) -> Option<AlbionNewsResponse> {
        let guard = self.cache.lock().ok()?;
        let cached = guard.as_ref()?;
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

    fn read_stale_cache(&self, limit: usize) -> Option<AlbionNewsResponse> {
        let guard = self.cache.lock().ok()?;
        let cached = guard.as_ref()?;
        Some(AlbionNewsResponse {
            items: cached.items.iter().take(limit).cloned().collect(),
            cached: true,
            is_fallback: false,
            fetched_at_utc: cached.fetched_at_utc.clone(),
            source_label: cached.source_label.clone(),
        })
    }

    async fn fetch_live_waterfall(&self, limit: usize) -> Option<(Vec<AlbionNewsItem>, String)> {
        let fetch_cap = limit.max(8);

        // 1) Official Albion Online RSS feed if available.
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

        // 2) Sandbox Interactive's official Steam Announcements JSON API (AppID 761890).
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

        // 3) Official Steam Announcements RSS fallback.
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
pub fn fallback_news_items(limit: usize) -> Vec<AlbionNewsItem> {
    let items = vec![
        AlbionNewsItem {
            id: "fallback-albion-news".to_string(),
            title: "Albion Online · Portal Oficial de Noticias".to_string(),
            url: "https://albiononline.com/news".to_string(),
            published_at_utc: String::new(),
            summary: "Últimos anuncios, eventos de temporada, desafíos mensuales y novedades oficiales de Sandbox Interactive.".to_string(),
            image_url: None,
            category: "Oficial".to_string(),
            source: "albiononline.com".to_string(),
        },
        AlbionNewsItem {
            id: "fallback-albion-changelog".to_string(),
            title: "Notas de Parche y Balance de Combate".to_string(),
            url: "https://albiononline.com/changelog".to_string(),
            published_at_utc: String::new(),
            summary: "Consulta los cambios más recientes de armas, armaduras, economía y ajustes de regiones.".to_string(),
            image_url: None,
            category: "Parches".to_string(),
            source: "albiononline.com".to_string(),
        },
        AlbionNewsItem {
            id: "fallback-albion-seasons".to_string(),
            title: "Temporadas de Gremios y Clasificaciones".to_string(),
            url: "https://albiononline.com/news".to_string(),
            published_at_utc: String::new(),
            summary: "Calendario de días de invasión, territorios, castillos y recompensas de temporada.".to_string(),
            image_url: None,
            category: "Temporada".to_string(),
            source: "albiononline.com".to_string(),
        },
        AlbionNewsItem {
            id: "fallback-albion-wiki".to_string(),
            title: "Wiki Oficial y Guías de Albion Online".to_string(),
            url: "https://wiki.albiononline.com".to_string(),
            published_at_utc: String::new(),
            summary: "Referencia comunitaria de builds, mazmorras avalonianas, caminos de Avalon y mecánicas.".to_string(),
            image_url: None,
            category: "Comunidad".to_string(),
            source: "wiki.albiononline.com".to_string(),
        },
    ];
    items.into_iter().take(limit).collect()
}

fn extract_tag_blocks(xml: &str, tag: &str) -> Vec<String> {
    let open_prefix = format!("<{}", tag);
    let close_tag = format!("</{}>", tag);
    let mut blocks = Vec::new();
    let mut cursor = 0usize;

    while let Some(rel_start) = xml[cursor..].find(&open_prefix) {
        let start = cursor + rel_start;
        let after_name = start + open_prefix.len();
        let next_char = xml[after_name..].chars().next();
        if !matches!(next_char, Some('>') | Some(' ') | Some('\t') | Some('\n') | Some('\r')) {
            cursor = after_name;
            continue;
        }
        let Some(open_end_rel) = xml[after_name..].find('>') else {
            break;
        };
        let content_start = after_name + open_end_rel + 1;
        let Some(close_rel) = xml[content_start..].find(&close_tag) else {
            break;
        };
        let content_end = content_start + close_rel;
        blocks.push(xml[content_start..content_end].to_string());
        cursor = content_end + close_tag.len();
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

    None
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
    if lower_title.contains("dev talk") || lower_title.contains("dev ") {
        return "Dev Talk".to_string();
    }
    if lower_title.contains("season") || lower_title.contains("temporada") {
        return "Season".to_string();
    }
    if lower_title.contains("twitch") || lower_title.contains("event") || lower_title.contains("challenge") {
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

        // Also verify [img src="{STEAM_CLAN_IMAGE}/..."] attribute syntax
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
        assert!(parse_rss_or_atom("<html>Not an RSS feed</html>", "test", 5).is_empty());
        assert!(parse_steam_news_json("{bad json", 5).is_empty());

        let fallback = fallback_news_items(4);
        assert_eq!(fallback.len(), 4);
        assert!(fallback.iter().all(|item| item.url.starts_with("https://")));
        assert!(fallback.iter().all(|item| item.image_url.is_none()));
    }

    #[test]
    fn cache_returns_fresh_entries_without_network_and_validates_external_urls() {
        let client = AlbionNewsClient::new();
        {
            let mut guard = client.cache.lock().unwrap();
            *guard = Some(CachedNews {
                fetched_at: Instant::now(),
                fetched_at_utc: "2026-12-27T00:00:00+00:00".to_string(),
                items: fallback_news_items(3),
                source_label: "test-cache".to_string(),
            });
        }

        let cached = client.read_fresh_cache(2).expect("expected fresh cache hit");
        assert!(cached.cached);
        assert!(!cached.is_fallback);
        assert_eq!(cached.items.len(), 2);
        assert_eq!(cached.source_label, "test-cache");

        assert!(validate_external_https_url("https://albiononline.com/news").is_ok());
        assert!(validate_external_https_url("http://albiononline.com").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
        assert!(validate_external_https_url("https://albiononline.com/news;rm -rf").is_err());
    }
}

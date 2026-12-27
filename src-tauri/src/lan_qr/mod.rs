pub mod mobile_page;
pub mod qr;

use std::convert::Infallible;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::header::{CACHE_CONTROL, X_CONTENT_TYPE_OPTIONS};
use axum::http::{HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, oneshot};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::Stream;

use crate::capture::tracker::LiveTelemetrySnapshot;
use crate::capture::CaptureManager;
use crate::core::i18n::Language;
use crate::lan_qr::mobile_page::render_mobile_html;
use crate::lan_qr::qr::{
    constant_time_eq, detect_lan_ipv4, generate_ephemeral_token, render_qr_svg,
};

pub const EVENT_LAN_QR_STATUS: &str = "pandora://lan-qr-status";
pub const DEFAULT_LAN_PORT: u16 = 47920;

/// Binds to `preferred_port` first so users only need a one-time firewall rule,
/// falling back to an OS-assigned ephemeral port (`0`) only if occupied.
async fn bind_lan_listener(ip: [u8; 4], preferred_port: u16) -> Result<TcpListener, std::io::Error> {
    match TcpListener::bind(SocketAddr::from((ip, preferred_port))).await {
        Ok(listener) => Ok(listener),
        Err(_) => TcpListener::bind(SocketAddr::from((ip, 0))).await,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanMobilePrefs {
    pub view_mode: String,
    pub keep_screen_awake: bool,
}

impl Default for LanMobilePrefs {
    fn default() -> Self {
        Self {
            view_mode: "solo".to_string(),
            keep_screen_awake: true,
        }
    }
}

pub fn normalize_mobile_view_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "party" | "combat" | "grupo" => "party".to_string(),
        "loot" | "botin" => "loot".to_string(),
        _ => "solo".to_string(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanQrStatus {
    pub running: bool,
    pub url: Option<String>,
    pub lan_ip: Option<String>,
    pub port: Option<u16>,
    pub qr_svg: Option<String>,
    pub connected_clients: usize,
    pub view_mode: String,
    pub keep_screen_awake: bool,
    pub error: Option<String>,
}

impl Default for LanQrStatus {
    fn default() -> Self {
        let prefs = LanMobilePrefs::default();
        Self {
            running: false,
            url: None,
            lan_ip: None,
            port: None,
            qr_svg: None,
            connected_clients: 0,
            view_mode: prefs.view_mode,
            keep_screen_awake: prefs.keep_screen_awake,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct LanMobileSnapshotPacket {
    #[serde(flatten)]
    snapshot: LiveTelemetrySnapshot,
    mobile_prefs: LanMobilePrefs,
}

#[derive(Debug, Deserialize)]
pub struct TokenQuery {
    #[serde(default)]
    pub t: String,
}

/// Callback closure providing the latest live telemetry snapshot to HTTP/SSE handlers.
pub type SnapshotProvider = Arc<dyn Fn() -> LiveTelemetrySnapshot + Send + Sync>;

/// Shared state inside the strictly read-only local LAN HTTP/SSE server.
pub struct LanServerState {
    pub token: String,
    pub language: Language,
    pub get_snapshot: SnapshotProvider,
    pub snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
    pub connected_clients: Arc<AtomicUsize>,
    pub mobile_prefs: Arc<Mutex<LanMobilePrefs>>,
    pub on_clients_changed: Option<Arc<dyn Fn(usize) + Send + Sync>>,
}

impl LanServerState {
    pub fn verify_token(&self, candidate: &str) -> bool {
        !self.token.is_empty() && constant_time_eq(self.token.as_bytes(), candidate.as_bytes())
    }

    fn current_prefs(&self) -> LanMobilePrefs {
        self.mobile_prefs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }
}

/// Builds the strictly read-only Axum router (GET endpoints only, ephemeral token auth on every route).
pub fn build_lan_router(state: Arc<LanServerState>) -> Router {
    Router::new()
        .route("/", get(handle_index))
        .route("/api/snapshot", get(handle_snapshot))
        .route("/events", get(handle_sse))
        .with_state(state)
}

fn unauthorized_response() -> Response {
    let mut resp = (
        StatusCode::UNAUTHORIZED,
        Html("<!doctype html><html><body style='background:#050506;color:#fafafa;font-family:sans-serif;padding:32px;text-align:center'><h2>Enlace expirado o inválido</h2><p style='color:#98989f'>Escanea el nuevo código QR desde Pandora en tu PC.</p></body></html>"),
    )
        .into_response();
    apply_security_headers(&mut resp);
    resp
}

fn apply_security_headers(resp: &mut Response) {
    let headers = resp.headers_mut();
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
}

async fn handle_index(
    State(state): State<Arc<LanServerState>>,
    Query(query): Query<TokenQuery>,
) -> Response {
    if !state.verify_token(&query.t) {
        return unauthorized_response();
    }
    let html = render_mobile_html(&state.token, state.language);
    let mut resp = Html(html).into_response();
    apply_security_headers(&mut resp);
    resp
}

async fn handle_snapshot(
    State(state): State<Arc<LanServerState>>,
    Query(query): Query<TokenQuery>,
) -> Response {
    if !state.verify_token(&query.t) {
        return unauthorized_response();
    }
    let packet = LanMobileSnapshotPacket {
        snapshot: (state.get_snapshot)(),
        mobile_prefs: state.current_prefs(),
    };
    let mut resp = Json(packet).into_response();
    apply_security_headers(&mut resp);
    resp
}

struct ClientGuard {
    counter: Arc<AtomicUsize>,
    on_changed: Option<Arc<dyn Fn(usize) + Send + Sync>>,
}

impl ClientGuard {
    fn acquire(
        counter: Arc<AtomicUsize>,
        on_changed: Option<Arc<dyn Fn(usize) + Send + Sync>>,
    ) -> Self {
        let next = counter.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(ref cb) = on_changed {
            cb(next);
        }
        Self {
            counter,
            on_changed,
        }
    }
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        let prev = self.counter.fetch_sub(1, Ordering::SeqCst);
        let next = prev.saturating_sub(1);
        if let Some(ref cb) = self.on_changed {
            cb(next);
        }
    }
}

struct GuardedSseStream {
    initial: Option<Result<Event, Infallible>>,
    updates: BroadcastStream<LiveTelemetrySnapshot>,
    mobile_prefs: Arc<Mutex<LanMobilePrefs>>,
    _guard: ClientGuard,
}

impl Stream for GuardedSseStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if let Some(first) = self.initial.take() {
            return Poll::Ready(Some(first));
        }
        loop {
            match Pin::new(&mut self.updates).poll_next(cx) {
                Poll::Ready(Some(Ok(snapshot))) => {
                    let prefs = self
                        .mobile_prefs
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .clone();
                    let packet = LanMobileSnapshotPacket {
                        snapshot,
                        mobile_prefs: prefs,
                    };
                    if let Ok(json) = serde_json::to_string(&packet) {
                        return Poll::Ready(Some(Ok(Event::default().data(json))));
                    }
                }
                Poll::Ready(Some(Err(_lagged))) => {
                    continue;
                }
                Poll::Ready(None) => return Poll::Ready(None),
                Poll::Pending => return Poll::Pending,
            }
        }
    }
}

async fn handle_sse(
    State(state): State<Arc<LanServerState>>,
    Query(query): Query<TokenQuery>,
) -> Response {
    if !state.verify_token(&query.t) {
        return unauthorized_response();
    }

    let guard = ClientGuard::acquire(
        Arc::clone(&state.connected_clients),
        state.on_clients_changed.clone(),
    );
    let initial_packet = LanMobileSnapshotPacket {
        snapshot: (state.get_snapshot)(),
        mobile_prefs: state.current_prefs(),
    };
    let initial_json = serde_json::to_string(&initial_packet).unwrap_or_default();
    let stream = GuardedSseStream {
        initial: Some(Ok(Event::default().data(initial_json))),
        updates: BroadcastStream::new(state.snapshot_tx.subscribe()),
        mobile_prefs: Arc::clone(&state.mobile_prefs),
        _guard: guard,
    };

    let mut resp = Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response();
    apply_security_headers(&mut resp);
    resp
}

struct RunningServer {
    shutdown_tx: Option<oneshot::Sender<()>>,
    url: String,
    lan_ip: String,
    port: u16,
    qr_svg: String,
    connected_clients: Arc<AtomicUsize>,
    snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
}

/// Manages the lifecycle of Pandora's strictly local, read-only LAN QR second-screen server.
pub struct LanQrManager {
    app_handle: AppHandle,
    capture: Arc<CaptureManager>,
    mobile_prefs: Arc<Mutex<LanMobilePrefs>>,
    inner: Mutex<Option<RunningServer>>,
}

impl LanQrManager {
    pub fn new(app_handle: AppHandle, capture: Arc<CaptureManager>) -> Self {
        Self {
            app_handle,
            capture,
            mobile_prefs: Arc::new(Mutex::new(LanMobilePrefs::default())),
            inner: Mutex::new(None),
        }
    }

    pub fn status(&self) -> LanQrStatus {
        let prefs = self
            .mobile_prefs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match guard.as_ref() {
            Some(srv) => LanQrStatus {
                running: true,
                url: Some(srv.url.clone()),
                lan_ip: Some(srv.lan_ip.clone()),
                port: Some(srv.port),
                qr_svg: Some(srv.qr_svg.clone()),
                connected_clients: srv.connected_clients.load(Ordering::SeqCst),
                view_mode: prefs.view_mode,
                keep_screen_awake: prefs.keep_screen_awake,
                error: None,
            },
            None => LanQrStatus {
                view_mode: prefs.view_mode,
                keep_screen_awake: prefs.keep_screen_awake,
                ..LanQrStatus::default()
            },
        }
    }

    /// Updates mobile companion view mode and Wake Lock preference, pushing live to connected phones.
    pub fn update_prefs(&self, view_mode: &str, keep_screen_awake: bool) -> LanQrStatus {
        let normalized_mode = normalize_mobile_view_mode(view_mode);
        {
            let mut prefs = self
                .mobile_prefs
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            prefs.view_mode = normalized_mode;
            prefs.keep_screen_awake = keep_screen_awake;
        }
        {
            let guard = self
                .inner
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            if let Some(srv) = guard.as_ref() {
                let _ = srv.snapshot_tx.send(self.capture.current_snapshot());
            }
        }
        let st = self.status();
        let _ = self.app_handle.emit(EVENT_LAN_QR_STATUS, &st);
        st
    }

    /// Starts the local LAN server with a fresh random ephemeral token.
    /// Binds strictly to `0.0.0.0:<port>` with zero UPnP or external exposure.
    pub async fn start(&self, language: Language) -> Result<LanQrStatus, String> {
        if self.status().running {
            return Ok(self.status());
        }

        let listener = bind_lan_listener([0, 0, 0, 0], DEFAULT_LAN_PORT)
            .await
            .map_err(|e| format!("No se pudo abrir el puerto local ({e})"))?;

        let port = listener
            .local_addr()
            .map_err(|e| format!("No se pudo consultar el puerto local ({e})"))?
            .port();
        let lan_ip = detect_lan_ipv4();
        let token = generate_ephemeral_token();
        let url = format!("http://{lan_ip}:{port}/?t={token}");
        let qr_svg = render_qr_svg(&url)?;

        let connected_clients = Arc::new(AtomicUsize::new(0));
        let (forward_tx, _) = broadcast::channel::<LiveTelemetrySnapshot>(32);

        // Bridge CaptureManager snapshots into this server instance's broadcast channel.
        let mut capture_rx = self.capture.subscribe_snapshots();
        let bridge_tx = forward_tx.clone();
        let (bridge_stop_tx, mut bridge_stop_rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut bridge_stop_rx => break,
                    res = capture_rx.recv() => {
                        match res {
                            Ok(snap) => { let _ = bridge_tx.send(snap); }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }
            }
        });

        let app_handle_for_cb = self.app_handle.clone();
        let url_for_cb = url.clone();
        let ip_for_cb = lan_ip.clone();
        let qr_for_cb = qr_svg.clone();
        let prefs_for_cb = Arc::clone(&self.mobile_prefs);
        let on_clients_changed: Arc<dyn Fn(usize) + Send + Sync> = Arc::new(move |count| {
            let cur_prefs = prefs_for_cb
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone();
            let payload = LanQrStatus {
                running: true,
                url: Some(url_for_cb.clone()),
                lan_ip: Some(ip_for_cb.clone()),
                port: Some(port),
                qr_svg: Some(qr_for_cb.clone()),
                connected_clients: count,
                view_mode: cur_prefs.view_mode,
                keep_screen_awake: cur_prefs.keep_screen_awake,
                error: None,
            };
            let _ = app_handle_for_cb.emit(EVENT_LAN_QR_STATUS, &payload);
        });

        let capture_for_snap = Arc::clone(&self.capture);
        let state = Arc::new(LanServerState {
            token,
            language,
            get_snapshot: Arc::new(move || capture_for_snap.current_snapshot()),
            snapshot_tx: forward_tx.clone(),
            connected_clients: Arc::clone(&connected_clients),
            mobile_prefs: Arc::clone(&self.mobile_prefs),
            on_clients_changed: Some(on_clients_changed),
        });

        let router = build_lan_router(state);
        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                    let _ = bridge_stop_tx.send(());
                })
                .await;
        });

        {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(RunningServer {
                shutdown_tx: Some(shutdown_tx),
                url,
                lan_ip,
                port,
                qr_svg,
                connected_clients,
                snapshot_tx: forward_tx,
            });
        }

        let st = self.status();
        let _ = self.app_handle.emit(EVENT_LAN_QR_STATUS, &st);
        Ok(st)
    }

    /// Stops the local LAN server immediately and invalidates the ephemeral session token.
    pub fn stop(&self) -> LanQrStatus {
        let old = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.take()
        };
        if let Some(mut srv) = old {
            if let Some(tx) = srv.shutdown_tx.take() {
                let _ = tx.send(());
            }
        }
        let st = self.status();
        let _ = self.app_handle.emit(EVENT_LAN_QR_STATUS, &st);
        st
    }
}

impl Drop for LanQrManager {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::tracker::{
        ChestCounts, CombatLootLiveUpdate, ListenerConnectionState, ListenerStatusPayload,
        LiveCombatPlayer, LiveLootHighlight, LiveSessionPayload, LootBagsSummary, LootSource,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    fn sample_snapshot() -> LiveTelemetrySnapshot {
        LiveTelemetrySnapshot {
            session: LiveSessionPayload {
                status: "active".to_string(),
                started_at: Some(1_750_000_000_000),
                elapsed_ms: 120_000,
                dungeons_completed: 2,
                estimated_silver: 450_000,
                chests: ChestCounts {
                    green: 1,
                    blue: 2,
                    purple: 1,
                    gold: 0,
                },
                loot_bags: LootBagsSummary {
                    bags_opened: 3,
                    items_count: 14,
                    runes: 8,
                    souls: 3,
                    relics: 1,
                },
                highlighted_loot: vec![],
                recent_pickups: vec![LiveLootHighlight {
                    id: "live-1-T1_ROCK".to_string(),
                    item_id: "T1_ROCK".to_string(),
                    name_es: "Piedra tosca".to_string(),
                    name_en: "Rough Stone".to_string(),
                    quality: 1,
                    quantity: 3,
                    estimated_silver: 54,
                    source: LootSource::Pickup,
                    chest_rarity: None,
                    picked_at_ms: 1_750_000_100_000,
                }],
                zone_name: Some("Oakcopse".to_string()),
                detected_player_name: Some("Giomar".to_string()),
                ..LiveSessionPayload::default()
            },
            combat_loot: CombatLootLiveUpdate {
                connected: true,
                in_party: true,
                party_member_count: 2,
                party_total_loot_silver: 0,
                zone_name: Some("Oakcopse".to_string()),
                party_members: vec![
                    LiveCombatPlayer {
                        player_id: None,
                        is_leader: false,
                        player_name: "Giomar".to_string(),
                        weapon_id: Some("T8_2H_CLEAVER_HELL".to_string()),
                        damage: 12_500,
                        healing: 400,
                        estimated_silver: 0,
                        looted_items: vec![],
                    },
                    LiveCombatPlayer {
                        player_id: None,
                        is_leader: true,
                        player_name: "Luna".to_string(),
                        weapon_id: None,
                        damage: 0,
                        healing: 300,
                        estimated_silver: 0,
                        looted_items: vec![],
                    },
                ],
                party_loot_feed: vec![],
                updated_at_ms: 1_750_000_120_000,
            },
            listener_status: ListenerStatusPayload {
                enabled: true,
                state: ListenerConnectionState::Connected,
                ..ListenerStatusPayload::default()
            },
        }
    }

    async fn send_raw_http(addr: SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.expect("connect test server");
        stream
            .write_all(request.as_bytes())
            .await
            .expect("write http request");
        let mut buf = Vec::new();
        stream.read_to_end(&mut buf).await.expect("read http response");
        String::from_utf8_lossy(&buf).into_owned()
    }

    #[test]
    fn ephemeral_token_and_svg_qr_generation() {
        let t1 = generate_ephemeral_token();
        let t2 = generate_ephemeral_token();
        assert_eq!(t1.len(), 32);
        assert_ne!(t1, t2);
        assert!(constant_time_eq(t1.as_bytes(), t1.as_bytes()));
        assert!(!constant_time_eq(t1.as_bytes(), t2.as_bytes()));

        let svg = render_qr_svg("http://192.168.1.50:47920/?t=testtoken123").expect("qr svg");
        assert!(svg.starts_with("<?xml") || svg.starts_with("<svg"));
        assert!(svg.contains("</svg>"));
    }

    #[tokio::test]
    async fn bind_lan_listener_prefers_fixed_port_and_falls_back_when_occupied() {
        assert_eq!(DEFAULT_LAN_PORT, 47920);

        // Pick a guaranteed free loopback port by binding :0, recording it, and dropping it.
        let probe = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .expect("probe free port");
        let chosen_port = probe.local_addr().expect("probe addr").port();
        drop(probe);

        // 1. When free, bind_lan_listener acquires the exact preferred port.
        let primary = bind_lan_listener([127, 0, 0, 1], chosen_port)
            .await
            .expect("bind preferred port");
        assert_eq!(
            primary.local_addr().expect("primary addr").port(),
            chosen_port
        );

        // 2. While occupied, bind_lan_listener falls back to an OS-assigned non-zero port.
        let fallback = bind_lan_listener([127, 0, 0, 1], chosen_port)
            .await
            .expect("bind fallback port");
        let fallback_port = fallback.local_addr().expect("fallback addr").port();
        assert_ne!(fallback_port, 0);
        assert_ne!(fallback_port, chosen_port);
    }

    #[tokio::test]
    async fn lan_router_enforces_token_auth_readonly_and_serves_snapshot_and_sse() {
        let token = generate_ephemeral_token();
        let snap = sample_snapshot();
        let snap_clone = snap.clone();
        let (tx, _) = broadcast::channel::<LiveTelemetrySnapshot>(16);
        let clients = Arc::new(AtomicUsize::new(0));

        let state = Arc::new(LanServerState {
            token: token.clone(),
            language: Language::Es,
            get_snapshot: Arc::new(move || snap_clone.clone()),
            snapshot_tx: tx.clone(),
            connected_clients: Arc::clone(&clients),
            mobile_prefs: Arc::new(Mutex::new(LanMobilePrefs::default())),
            on_clients_changed: None,
        });

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        let (stop_tx, stop_rx) = oneshot::channel::<()>();

        let router = build_lan_router(state);
        tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = stop_rx.await;
                })
                .await;
        });

        // 1. Missing or invalid token returns 401 Unauthorized on all routes
        let unauth_index = send_raw_http(addr, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").await;
        assert!(unauth_index.starts_with("HTTP/1.1 401"));

        let unauth_snap = send_raw_http(
            addr,
            "GET /api/snapshot?t=wrongtoken HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(unauth_snap.starts_with("HTTP/1.1 401"));

        let unauth_sse = send_raw_http(
            addr,
            "GET /events?t=wrongtoken HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(unauth_sse.starts_with("HTTP/1.1 401"));

        // 2. Strictly read-only: POST must be rejected (405 Method Not Allowed)
        let post_resp = send_raw_http(
            addr,
            &format!("POST /api/snapshot?t={token} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(post_resp.starts_with("HTTP/1.1 405"));

        // 3. Valid token serves dark OLED mobile HTML with security headers
        let ok_index = send_raw_http(
            addr,
            &format!("GET /?t={token} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(ok_index.starts_with("HTTP/1.1 200"));
        assert!(ok_index.to_ascii_lowercase().contains("cache-control: no-store"));
        assert!(ok_index.contains("Pandora"));

        // 4. Valid token serves full JSON snapshot matching live session + CombatLoot
        let ok_snap = send_raw_http(
            addr,
            &format!("GET /api/snapshot?t={token} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(ok_snap.starts_with("HTTP/1.1 200"));
        let (_, body) = ok_snap.split_once("\r\n\r\n").expect("http body");
        let parsed: LiveTelemetrySnapshot =
            serde_json::from_str(body).expect("valid snapshot JSON");
        assert_eq!(parsed.session.estimated_silver, 450_000);
        assert_eq!(parsed.session.chests.blue, 2);
        assert_eq!(parsed.session.recent_pickups[0].item_id, "T1_ROCK");
        assert_eq!(parsed.combat_loot.party_members[0].player_name, "Giomar");
        assert_eq!(parsed.combat_loot.party_members[0].damage, 12_500);

        // 5. SSE stream increments connected_clients, emits initial event + broadcast update, and cleans up on drop
        let mut sse_stream = TcpStream::connect(addr).await.expect("connect sse");
        sse_stream
            .write_all(
                format!("GET /events?t={token} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes(),
            )
            .await
            .expect("write sse request");

        let mut chunk = vec![0u8; 4096];
        let n = tokio::time::timeout(Duration::from_secs(3), sse_stream.read(&mut chunk))
            .await
            .expect("sse timeout")
            .expect("sse read");
        let first_payload = String::from_utf8_lossy(&chunk[..n]).into_owned();
        assert!(first_payload.starts_with("HTTP/1.1 200"));
        assert!(first_payload.to_ascii_lowercase().contains("text/event-stream"));

        // Wait briefly to confirm initial data event arrives and client counter == 1
        let mut accumulated = first_payload;
        if !accumulated.contains("data:") {
            let n2 = tokio::time::timeout(Duration::from_secs(3), sse_stream.read(&mut chunk))
                .await
                .expect("sse initial data timeout")
                .expect("sse initial data read");
            accumulated.push_str(&String::from_utf8_lossy(&chunk[..n2]));
        }
        assert!(accumulated.contains("T1_ROCK"));
        assert_eq!(clients.load(Ordering::SeqCst), 1);

        // Broadcast an updated snapshot and confirm phone stream receives it
        let mut updated = snap.clone();
        updated.session.estimated_silver = 999_000;
        let _ = tx.send(updated);
        let n3 = tokio::time::timeout(Duration::from_secs(3), sse_stream.read(&mut chunk))
            .await
            .expect("sse broadcast timeout")
            .expect("sse broadcast read");
        let live_push = String::from_utf8_lossy(&chunk[..n3]);
        assert!(live_push.contains("999000"));

        // Close client connection and confirm counter returns to 0
        drop(sse_stream);
        tokio::time::sleep(Duration::from_millis(80)).await;
        let _ = stop_tx.send(());
        assert_eq!(clients.load(Ordering::SeqCst), 0);
    }
}

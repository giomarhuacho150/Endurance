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
use tokio::sync::{broadcast, oneshot, watch};
use tokio_stream::wrappers::{BroadcastStream, WatchStream};
use tokio_stream::Stream;

use crate::capture::tracker::{ListenerStatusPayload, LiveTelemetrySnapshot};
use crate::capture::CaptureManager;
use crate::core::i18n::Language;
use crate::lan_qr::mobile_page::render_mobile_html;
use crate::lan_qr::qr::{
    constant_time_eq, lan_ipv4_candidates, generate_ephemeral_token, render_qr_svg,
};

pub const EVENT_LAN_QR_STATUS: &str = "endurance://lan-qr-status";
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

impl LanMobileSnapshotPacket {
    fn new(mut snapshot: LiveTelemetrySnapshot, mobile_prefs: LanMobilePrefs) -> Self {
        // Adapter identifiers, capture diagnostics and local paths stay on the PC.
        snapshot.listener_status = ListenerStatusPayload {
            state: snapshot.listener_status.state,
            enabled: snapshot.listener_status.enabled,
            ..Default::default()
        };
        Self { snapshot, mobile_prefs }
    }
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
    pub stopped: watch::Receiver<bool>,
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
        !*self.stopped.borrow() && !self.token.is_empty()
            && constant_time_eq(self.token.as_bytes(), candidate.as_bytes())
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
        Html("<!doctype html><html><body style='background:linear-gradient(165deg,#101829,#0a101c);color:#f8fafc;min-height:100vh;margin:0;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:32px;text-align:center'><div style='background:rgba(16,22,34,0.52);border:1px solid rgba(255,255,255,0.14);border-radius:18px;padding:28px 32px;max-width:380px'><h2 style='margin:0 0 8px;font-size:19px'>Enlace expirado o inválido</h2><p style='margin:0;color:#cbd5e1;font-size:14px;line-height:1.5'>Escanea el nuevo código QR desde Endurance en tu PC.</p></div></body></html>"),
    )
        .into_response();
    apply_security_headers(&mut resp);
    resp
}

fn apply_security_headers(resp: &mut Response) {
    let headers = resp.headers_mut();
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    headers.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
}

async fn handle_index(
    State(state): State<Arc<LanServerState>>,
    Query(query): Query<TokenQuery>,
) -> Response {
    if !state.verify_token(&query.t) {
        return unauthorized_response();
    }
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let html = render_mobile_html(&state.token, state.language, &nonce);
    let mut resp = Html(html).into_response();
    apply_security_headers(&mut resp);
    let csp = format!("default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src https://render.albiononline.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    let Ok(policy) = HeaderValue::from_str(&csp) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    resp.headers_mut().insert("content-security-policy", policy);
    resp
}

async fn handle_snapshot(
    State(state): State<Arc<LanServerState>>,
    Query(query): Query<TokenQuery>,
) -> Response {
    if !state.verify_token(&query.t) {
        return unauthorized_response();
    }
    let packet = LanMobileSnapshotPacket::new((state.get_snapshot)(), state.current_prefs());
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
    ) -> Option<Self> {
        let mut current = counter.load(Ordering::SeqCst);
        let next = loop {
            let next = current.checked_add(1)?;
            match counter.compare_exchange_weak(current, next, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => break next,
                Err(actual) => current = actual,
            }
        };
        if let Some(ref cb) = on_changed {
            cb(next);
        }
        Some(Self { counter, on_changed })
    }
}

impl Drop for ClientGuard {
    fn drop(&mut self) {
        // Each live guard owns exactly one increment on this counter.
        let prev = self.counter.fetch_sub(1, Ordering::SeqCst);
        let next = prev.saturating_sub(1);
        if let Some(ref cb) = self.on_changed {
            cb(next);
        }
    }
}

struct GuardedSseStream {
    stopped: WatchStream<bool>,
    initial: Option<Result<Event, Infallible>>,
    updates: BroadcastStream<LiveTelemetrySnapshot>,
    mobile_prefs: Arc<Mutex<LanMobilePrefs>>,
    _guard: ClientGuard,
}

impl Stream for GuardedSseStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        // Graceful HTTP shutdown alone waits forever for open EventSource bodies.
        loop {
            match Pin::new(&mut self.stopped).poll_next(cx) {
                Poll::Ready(Some(false)) => continue,
                Poll::Ready(_) => return Poll::Ready(None),
                Poll::Pending => break,
            }
        }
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
                    let packet = LanMobileSnapshotPacket::new(snapshot, prefs);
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

    let Some(guard) = ClientGuard::acquire(
        Arc::clone(&state.connected_clients),
        state.on_clients_changed.clone(),
    ) else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let updates = BroadcastStream::new(state.snapshot_tx.subscribe());
    let initial_packet = LanMobileSnapshotPacket::new((state.get_snapshot)(), state.current_prefs());
    let initial_json = serde_json::to_string(&initial_packet).unwrap_or_default();
    let stream = GuardedSseStream {
        initial: Some(Ok(Event::default().data(initial_json))),
        stopped: WatchStream::new(state.stopped.clone()),
        updates,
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
    stopped: watch::Sender<bool>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    url: String,
    lan_ip: String,
    port: u16,
    qr_svg: String,
    connected_clients: Arc<AtomicUsize>,
    snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
}

/// Manages the lifecycle of Endurance's strictly local, read-only LAN QR second-screen server.
pub struct LanQrManager {
    lifecycle: tokio::sync::Mutex<()>,
    app_handle: AppHandle,
    capture: Arc<CaptureManager>,
    mobile_prefs: Arc<Mutex<LanMobilePrefs>>,
    inner: Mutex<Option<RunningServer>>,
}

impl LanQrManager {
    pub fn new(app_handle: AppHandle, capture: Arc<CaptureManager>) -> Self {
        Self {
            lifecycle: tokio::sync::Mutex::new(()),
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
    /// Only listen on the interface advertised by the QR code.
    pub async fn start(&self, language: Language) -> Result<LanQrStatus, String> {
        let _transition = self.lifecycle.lock().await;
        if self.status().running {
            return Ok(self.status());
        }

        let candidates = lan_ipv4_candidates();
        if candidates.is_empty() {
            return Err(match language {
                Language::Es => "Conecta el equipo a una red local para compartir el QR.",
                Language::En => "Connect to a local network to share the QR code.",
            }.into());
        }
        // A disappearing interface between enumeration and bind (resume, DHCP)
        // must never leave the QR advertising a different IP than the listener.
        let mut active = None;
        for ip in candidates {
            if let Ok(listener) = bind_lan_listener(ip.octets(), DEFAULT_LAN_PORT).await {
                active = Some((ip.to_string(), listener));
                break;
            }
        }
        let (lan_ip, listener) = active.ok_or("No se pudo abrir el puerto local.")?;

        let port = listener
            .local_addr()
            .map_err(|_| "No se pudo consultar el puerto local.")?
            .port();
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

        let (stopped, stop_rx) = watch::channel(false);
        let stop_for_cb = stop_rx.clone();
        let app_handle_for_cb = self.app_handle.clone();
        let url_for_cb = url.clone();
        let ip_for_cb = lan_ip.clone();
        let qr_for_cb = qr_svg.clone();
        let prefs_for_cb = Arc::clone(&self.mobile_prefs);
        let on_clients_changed: Arc<dyn Fn(usize) + Send + Sync> = Arc::new(move |count| {
            let stopped = stop_for_cb.borrow();
            if *stopped {
                return;
            }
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
            stopped: stop_rx,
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
                stopped,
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
    pub async fn stop(&self) -> LanQrStatus {
        let _transition = self.lifecycle.lock().await;
        self.stop_inner()
    }

    fn stop_inner(&self) -> LanQrStatus {
        let old = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.take()
        };
        if let Some(mut srv) = old {
            srv.stopped.send_replace(true);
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
        let _ = self.stop_inner();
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
                detected_player_name: Some("Eldrin".to_string()),
                ..LiveSessionPayload::default()
            },
            combat_loot: CombatLootLiveUpdate {
                connected: true,
                in_party: true,
                party_member_count: 2,
                party_started_at_ms: Some(1_750_000_100_000),
                combat_elapsed_ms: 0,
                party_total_loot_silver: 0,
                zone_name: Some("Oakcopse".to_string()),
                party_members: vec![
                    LiveCombatPlayer {
                        is_local: false,
                        fame: None,
                        estimated_fame: 0,
                        overheal: 0,
                        last_lethal_equipment: None,
                        player_id: None,
                        is_leader: false,
                        player_name: "Eldrin".to_string(),
                        weapon_id: Some("T8_2H_CLEAVER_HELL".to_string()),
                        role: crate::capture::tracker::PartyRole::Dps,
                        direct_silver: 0,
                        departed: false,
                        damage_taken: 0,
                        damage: 12_500,
                        healing: 400,
                        estimated_silver: 0,
                        looted_items: vec![],
                    },
                    LiveCombatPlayer {
                        is_local: false,
                        fame: None,
                        estimated_fame: 0,
                        overheal: 0,
                        last_lethal_equipment: None,
                        player_id: None,
                        is_leader: true,
                        player_name: "Luna".to_string(),
                        weapon_id: None,
                        role: crate::capture::tracker::PartyRole::Healer,
                        direct_silver: 0,
                        departed: false,
                        damage_taken: 0,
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

        let svg = render_qr_svg("http://192.0.2.50:47920/?t=testtoken123").expect("qr svg");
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
        let mut snap = sample_snapshot();
        snap.listener_status.debug_log_path = Some("private-path".into());
        snap.listener_status.adapter_label = Some("private-adapter".into());
        let snap_clone = snap.clone();
        let (tx, _) = broadcast::channel::<LiveTelemetrySnapshot>(16);
        let clients = Arc::new(AtomicUsize::new(0));

        let (stopped, stopped_rx) = watch::channel(false);
        let state = Arc::new(LanServerState {
            stopped: stopped_rx,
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

        // 3. Valid token serves Hielo y Luz adaptive mobile/tablet HTML with security headers
        let ok_index = send_raw_http(
            addr,
            &format!("GET /?t={token} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(ok_index.starts_with("HTTP/1.1 200"));
        assert!(ok_index.to_ascii_lowercase().contains("cache-control: no-store"));
        assert!(ok_index.contains("referrer-policy: no-referrer"));
        assert!(ok_index.contains("script-src 'nonce-"));
        assert!(!ok_index.contains("onerror=\""));
        assert!(ok_index.contains("Endurance"));
        assert!(ok_index.contains("backdrop-filter: blur(22px)"));
        assert!(ok_index.contains("@media (min-width: 768px)"));

        // 4. Valid token serves full JSON snapshot matching live session + CombatLoot
        let ok_snap = send_raw_http(
            addr,
            &format!("GET /api/snapshot?t={token} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(ok_snap.starts_with("HTTP/1.1 200"));
        assert!(!ok_snap.contains("private-"));
        let (_, body) = ok_snap.split_once("\r\n\r\n").expect("http body");
        let parsed: LiveTelemetrySnapshot =
            serde_json::from_str(body).expect("valid snapshot JSON");
        assert_eq!(parsed.session.estimated_silver, 450_000);
        assert_eq!(parsed.session.chests.blue, 2);
        assert_eq!(parsed.session.recent_pickups[0].item_id, "T1_ROCK");
        assert_eq!(parsed.combat_loot.party_members[0].player_name, "Eldrin");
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
        assert!(!accumulated.contains("private-"));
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

        // Token revocation also terminates an already authenticated idle stream.
        stopped.send_replace(true);
        tokio::time::timeout(Duration::from_secs(2), async {
            while clients.load(Ordering::SeqCst) != 0 { tokio::task::yield_now().await; }
        }).await.expect("stream released on stop");
        let revoked = send_raw_http(addr, &format!("GET /?t={token} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")).await;
        assert!(revoked.starts_with("HTTP/1.1 401"));
        let _ = stop_tx.send(());
        assert_eq!(clients.load(Ordering::SeqCst), 0);
    }
}

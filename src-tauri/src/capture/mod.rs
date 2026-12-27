pub mod debug;
pub mod helper;
pub mod opcodes;
pub mod photon;
pub mod source;
pub mod tracker;

#[cfg(test)]
mod tests;

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use std::time::Duration;

use chrono::Utc;
use tauri::{AppHandle, Emitter};
use tokio::sync::broadcast;

use crate::api::aodp::AodpClient;
use crate::api::catalog::ItemCatalog;
use crate::capture::opcodes::PhotonEventsConfig;
use crate::capture::photon::PhotonDecoder;
use crate::capture::source::{
    build_permission_diagnostic, list_network_adapters, CaptureSourceError, NetworkAdapterInfo,
    PacketSource, PcapPacketSource, PermissionDiagnostic,
};
use crate::capture::tracker::{
    format_debug_log_line, CombatLootLiveUpdate, ListenerConnectionState, ListenerStatusPayload,
    LiveSessionPayload, LiveTelemetrySnapshot, SessionTracker,
};
use crate::core::config::AlbionServer;
use crate::storage::db::Database;

pub const EVENT_LIVE_SESSION: &str = "pandora://live-session";
pub const EVENT_COMBAT_LOOT_UPDATE: &str = "pandora://combat-loot-update";
pub const EVENT_LISTENER_STATUS: &str = "pandora://listener-status";

const DEBUG_LOG_FILENAME: &str = "pandora_events_debug.log";
const MAX_DEBUG_LOG_BYTES: u64 = 5 * 1024 * 1024;
const IDLE_DISCONNECT_TIMEOUT_MS: i64 = 45_000;
const FARMING_FLUSH_INTERVAL_MS: i64 = 10_000;
const UI_TELEMETRY_EMIT_INTERVAL_MS: i64 = 200;

struct WorkerHandle {
    stop_flag: Arc<AtomicBool>,
    join: JoinHandle<()>,
}

struct CaptureControl {
    enabled: bool,
    preferred_adapter: Option<String>,
    debug_log_enabled: bool,
    worker: Option<WorkerHandle>,
}

/// Manages Pandora's 100% passive UDP Photon listener, Tauri event emission,
/// and live snapshot broadcasting (also consumed by the local read-only LAN QR server).
pub struct CaptureManager {
    app_handle: AppHandle,
    db: Arc<Database>,
    catalog: Arc<ItemCatalog>,
    config_dir: PathBuf,
    debug_log_path: PathBuf,
    opcodes_config_path: PathBuf,
    tracker: Arc<Mutex<SessionTracker>>,
    status: Arc<RwLock<ListenerStatusPayload>>,
    snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
    control: Mutex<CaptureControl>,
}

pub struct CaptureManagerInit {
    pub app_handle: AppHandle,
    pub db: Arc<Database>,
    pub catalog: Arc<ItemCatalog>,
    pub app_data_dir: PathBuf,
    pub app_config_dir: PathBuf,
    pub initial_server: AlbionServer,
    pub initial_player_hint: Option<String>,
    pub initial_enabled: bool,
    pub initial_adapter: Option<String>,
    pub initial_debug_log: bool,
}

impl CaptureManager {
    pub fn new(init: CaptureManagerInit) -> Self {
        let CaptureManagerInit {
            app_handle,
            db,
            catalog,
            app_data_dir,
            app_config_dir,
            initial_server,
            initial_player_hint,
            initial_enabled,
            initial_adapter,
            initial_debug_log,
        } = init;
        let (opcodes, opcodes_path) = PhotonEventsConfig::load_from_dir(&app_config_dir);
        let debug_log_path = app_data_dir.join(DEBUG_LOG_FILENAME);

        let mut tracker = SessionTracker::new(opcodes, initial_server);
        tracker.set_local_player_hint(initial_player_hint);

        let initial_state = if initial_enabled {
            ListenerConnectionState::Waiting
        } else {
            ListenerConnectionState::Disabled
        };

        let status = ListenerStatusPayload {
            enabled: initial_enabled,
            state: initial_state,
            adapter_id: initial_adapter.clone(),
            adapter_label: None,
            packets_seen: 0,
            events_decoded: 0,
            loot_events: 0,
            last_packet_at_ms: None,
            diagnostic: Some(build_permission_diagnostic(false)),
            error_message: None,
            debug_log_enabled: initial_debug_log,
            debug_log_path: Some(debug_log_path.display().to_string()),
            opcodes_config_path: Some(opcodes_path.display().to_string()),
            detected_player_name: None,
        };

        let (snapshot_tx, _) = broadcast::channel(64);

        let manager = Self {
            app_handle,
            db,
            catalog,
            config_dir: app_config_dir,
            debug_log_path,
            opcodes_config_path: opcodes_path,
            tracker: Arc::new(Mutex::new(tracker)),
            status: Arc::new(RwLock::new(status)),
            snapshot_tx,
            control: Mutex::new(CaptureControl {
                enabled: initial_enabled,
                preferred_adapter: initial_adapter,
                debug_log_enabled: initial_debug_log,
                worker: None,
            }),
        };

        if initial_enabled {
            manager.restart_worker();
        }

        manager
    }

    pub fn subscribe_snapshots(&self) -> broadcast::Receiver<LiveTelemetrySnapshot> {
        self.snapshot_tx.subscribe()
    }

    pub fn current_snapshot(&self) -> LiveTelemetrySnapshot {
        let now_ms = Utc::now().timestamp_millis();
        let (session, combat_loot) = {
            let guard = self
                .tracker
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (
                guard.build_live_session_payload(now_ms),
                guard.build_combat_loot_update(now_ms),
            )
        };
        let listener_status = self
            .status
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        LiveTelemetrySnapshot {
            session,
            combat_loot,
            listener_status,
        }
    }

    pub fn current_session(&self) -> LiveSessionPayload {
        let now_ms = Utc::now().timestamp_millis();
        self.tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .build_live_session_payload(now_ms)
    }

    pub fn current_combat_loot(&self) -> CombatLootLiveUpdate {
        let now_ms = Utc::now().timestamp_millis();
        self.tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .build_combat_loot_update(now_ms)
    }

    pub fn current_status(&self) -> ListenerStatusPayload {
        self.status
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn list_adapters(&self) -> Vec<NetworkAdapterInfo> {
        list_network_adapters().unwrap_or_default()
    }

    pub fn permission_diagnostic(&self) -> PermissionDiagnostic {
        let needs = matches!(
            self.current_status().state,
            ListenerConnectionState::PermissionRequired
        );
        build_permission_diagnostic(needs)
    }

    pub fn set_server(&self, server: AlbionServer) {
        let delta = {
            let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            if tracker.server() == server {
                return;
            }
            let delta = tracker.drain_farming_delta(Utc::now().timestamp_millis(), true);
            tracker.set_server(server);
            delta
        };
        if let Some(delta) = delta {
            let _ = self.db.record_farming_delta(&delta);
        }
        self.status
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .detected_player_name = None;
        self.emit_all();
    }

    /// Coalesce bursts into one request using Mercado's shared cache, rate limit
    /// and in-flight deduplication. Never wait for HTTP on the capture thread.
    pub fn start_loot_pricing(self: &Arc<Self>, aodp: Arc<AodpClient>) {
        let weak = Arc::downgrade(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let Some(manager) = weak.upgrade() else { break };
                let upgraded = {
                    let now_ms = Utc::now().timestamp_millis();
                    let mut guard = manager.tracker.lock().unwrap_or_else(|e| e.into_inner());
                    guard.upgrade_unresolved_numeric_items(&manager.catalog, &manager.db, now_ms)
                };
                let repriced = refresh_loot_prices(&manager.tracker, &manager.db, &aodp).await;
                if upgraded || repriced {
                    manager.emit_all();
                }
            }
        });
    }

    pub fn set_local_player_hint(&self, name: Option<String>) {
        self.tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .set_local_player_hint(name);
    }

    pub fn configure(
        &self,
        enabled: bool,
        preferred_adapter: Option<String>,
        debug_log_enabled: bool,
    ) -> ListenerStatusPayload {
        let clean_adapter = preferred_adapter
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));

        let needs_restart = {
            let mut ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let changed = ctrl.enabled != enabled || ctrl.preferred_adapter != clean_adapter;
            ctrl.enabled = enabled;
            ctrl.preferred_adapter = clean_adapter.clone();
            ctrl.debug_log_enabled = debug_log_enabled;
            changed || (enabled && ctrl.worker.is_none())
        };

        {
            let mut st = self
                .status
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            st.enabled = enabled;
            st.debug_log_enabled = debug_log_enabled;
            if !enabled {
                st.state = ListenerConnectionState::Disabled;
                st.error_message = None;
                st.diagnostic = Some(build_permission_diagnostic(false));
            }
        }

        if needs_restart {
            if enabled {
                self.restart_worker();
            } else {
                self.stop_worker();
                let now_ms = Utc::now().timestamp_millis();
                flush_farming_to_db(&self.tracker, &self.db, now_ms, true);
                self.tracker
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .set_connected(false, now_ms);
            }
        }

        self.emit_all();
        self.current_status()
    }

    pub fn reset_session(&self) -> LiveTelemetrySnapshot {
        let now_ms = Utc::now().timestamp_millis();
        flush_farming_to_db(&self.tracker, &self.db, now_ms, true);
        self.tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .reset_session(now_ms);
        self.emit_all();
        self.current_snapshot()
    }

    pub fn flush_pending_farming(&self) {
        flush_farming_to_db(
            &self.tracker,
            &self.db,
            Utc::now().timestamp_millis(),
            false,
        );
    }

    pub fn reload_opcodes(&self) -> Result<String, String> {
        let (opcodes, path) = PhotonEventsConfig::load_from_dir(&self.config_dir);
        self.tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .set_opcodes(opcodes);
        Ok(path.display().to_string())
    }

    /// Explicitly invoked ONLY when the user clicks to authorize / activate live detection.
    /// - On Linux native binaries: runs `pkexec setcap` once and immediately activates live capture
    ///   without requiring an app restart.
    /// - On Linux read-only `.AppImage` mounts: launches the minimal headless `--capture-helper`
    ///   via `pkexec` while keeping the entire GUI unprivileged.
    /// - On Windows: checks `wpcap.dll` availability safely without crashing and returns actionable
    ///   Npcap guidance if not installed.
    pub fn authorize_live_capture(&self) -> Result<ListenerStatusPayload, String> {
        let preferred_adapter = {
            let mut ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            ctrl.enabled = true;
            ctrl.preferred_adapter.clone()
        };

        #[cfg(target_os = "linux")]
        {
            use crate::capture::helper::{grant_linux_native_setcap, HelperPacketSource};
            use crate::capture::source::{is_pkexec_available, is_running_in_appimage};

            // If direct capture already works (e.g., user already ran setcap), use it directly.
            if let Ok(direct_src) = PcapPacketSource::open(preferred_adapter.as_deref()) {
                self.spawn_worker_with_source(Box::new(direct_src));
                return Ok(self.current_status());
            }

            if !is_pkexec_available() {
                let diag = build_permission_diagnostic(true);
                {
                    let mut st = self
                        .status
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    st.enabled = true;
                    st.state = ListenerConnectionState::PermissionRequired;
                    st.diagnostic = Some(diag);
                    st.error_message = Some(
                        "No se encontró pkexec en el sistema; usa el comando manual en tu terminal."
                            .to_string(),
                    );
                }
                self.emit_all();
                return Err(
                    "No se encontró pkexec en el sistema. Usa el comando manual en tu terminal."
                        .to_string(),
                );
            }

            self.stop_worker();

            let helper_result = if is_running_in_appimage() {
                HelperPacketSource::spawn_pkexec_appimage(preferred_adapter.as_deref())
            } else {
                grant_linux_native_setcap()
                    .map_err(CaptureSourceError::PermissionDenied)
                    .and_then(|()| HelperPacketSource::spawn_local(preferred_adapter.as_deref()))
            };

            match helper_result {
                Ok(helper_src) => {
                    self.spawn_worker_with_source(Box::new(helper_src));
                    Ok(self.current_status())
                }
                Err(err) => {
                    let msg = err.to_string();
                    {
                        let mut st = self
                            .status
                            .write()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        st.enabled = true;
                        st.state = ListenerConnectionState::PermissionRequired;
                        st.diagnostic = Some(build_permission_diagnostic(true));
                        st.error_message = Some(msg.clone());
                    }
                    self.emit_all();
                    Err(msg)
                }
            }
        }

        #[cfg(not(target_os = "linux"))]
        {
            if let Err(err) = crate::capture::source::ensure_pcap_runtime_available() {
                let msg = err.to_string();
                {
                    let mut st = self
                        .status
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    st.enabled = true;
                    st.state = ListenerConnectionState::PermissionRequired;
                    st.diagnostic = Some(build_permission_diagnostic(true));
                    st.error_message = Some(msg.clone());
                }
                self.emit_all();
                return Err(msg);
            }
            match PcapPacketSource::open(preferred_adapter.as_deref()) {
                Ok(src) => {
                    self.spawn_worker_with_source(Box::new(src));
                    Ok(self.current_status())
                }
                Err(err) => {
                    let msg = err.to_string();
                    {
                        let mut st = self
                            .status
                            .write()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        st.enabled = true;
                        st.state = ListenerConnectionState::PermissionRequired;
                        st.diagnostic = Some(build_permission_diagnostic(true));
                        st.error_message = Some(msg.clone());
                    }
                    self.emit_all();
                    Err(msg)
                }
            }
        }
    }

    pub fn stop_worker(&self) {
        let old = {
            let mut ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            ctrl.worker.take()
        };
        if let Some(worker) = old {
            worker.stop_flag.store(true, Ordering::Relaxed);
            let _ = worker.join.join();
        }
    }

    fn spawn_worker_with_source(&self, source: Box<dyn PacketSource>) {
        self.stop_worker();

        {
            let mut st = self
                .status
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            st.enabled = true;
            st.state = ListenerConnectionState::Waiting;
            st.adapter_id = Some(source.adapter_id().to_string());
            st.adapter_label = Some(source.adapter_label().to_string());
            st.diagnostic = Some(build_permission_diagnostic(false));
            st.error_message = None;
            st.opcodes_config_path = Some(self.opcodes_config_path.display().to_string());
        }
        self.emit_all();

        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop_flag);
        let app_handle = self.app_handle.clone();
        let db = Arc::clone(&self.db);
        let catalog = Arc::clone(&self.catalog);
        let tracker = Arc::clone(&self.tracker);
        let status = Arc::clone(&self.status);
        let snapshot_tx = self.snapshot_tx.clone();
        let debug_log_path = self.debug_log_path.clone();
        let opcodes_config_path = self.opcodes_config_path.clone();

        let join = std::thread::Builder::new()
            .name("pandora-udp-listener".to_string())
            .spawn(move || {
                run_capture_loop_with_source(
                    source,
                    thread_stop,
                    app_handle,
                    db,
                    catalog,
                    tracker,
                    status,
                    snapshot_tx,
                    debug_log_path,
                    opcodes_config_path,
                );
            });

        if let Ok(handle) = join {
            let mut ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            ctrl.worker = Some(WorkerHandle {
                stop_flag,
                join: handle,
            });
        }
    }

    fn restart_worker(&self) {
        self.stop_worker();

        let (enabled, preferred_adapter) = {
            let ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (ctrl.enabled, ctrl.preferred_adapter.clone())
        };
        if !enabled {
            return;
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop_flag);
        let app_handle = self.app_handle.clone();
        let db = Arc::clone(&self.db);
        let catalog = Arc::clone(&self.catalog);
        let tracker = Arc::clone(&self.tracker);
        let status = Arc::clone(&self.status);
        let snapshot_tx = self.snapshot_tx.clone();
        let debug_log_path = self.debug_log_path.clone();
        let opcodes_config_path = self.opcodes_config_path.clone();

        let join = std::thread::Builder::new()
            .name("pandora-udp-listener".to_string())
            .spawn(move || {
                run_capture_loop(
                    thread_stop,
                    preferred_adapter,
                    app_handle,
                    db,
                    catalog,
                    tracker,
                    status,
                    snapshot_tx,
                    debug_log_path,
                    opcodes_config_path,
                );
            });

        if let Ok(handle) = join {
            let mut ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            ctrl.worker = Some(WorkerHandle {
                stop_flag,
                join: handle,
            });
        }
    }

    fn emit_all(&self) {
        let snap = self.current_snapshot();
        let _ = self.app_handle.emit(EVENT_LIVE_SESSION, &snap.session);
        let _ = self
            .app_handle
            .emit(EVENT_COMBAT_LOOT_UPDATE, &snap.combat_loot);
        let _ = self
            .app_handle
            .emit(EVENT_LISTENER_STATUS, &snap.listener_status);
        let _ = self.snapshot_tx.send(snap);
    }
}

impl Drop for CaptureManager {
    fn drop(&mut self) {
        self.stop_worker();
        flush_farming_to_db(
            &self.tracker,
            &self.db,
            Utc::now().timestamp_millis(),
            true,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn run_capture_loop(
    stop_flag: Arc<AtomicBool>,
    preferred_adapter: Option<String>,
    app_handle: AppHandle,
    db: Arc<Database>,
    catalog: Arc<ItemCatalog>,
    tracker: Arc<Mutex<SessionTracker>>,
    status: Arc<RwLock<ListenerStatusPayload>>,
    snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
    debug_log_path: PathBuf,
    opcodes_config_path: PathBuf,
) {
    let source = match PcapPacketSource::open(preferred_adapter.as_deref()) {
        Ok(src) => src,
        Err(err) => {
            let (state, needs_perm) = match &err {
                CaptureSourceError::PermissionDenied(_) | CaptureSourceError::DriverMissing(_) => {
                    (ListenerConnectionState::PermissionRequired, true)
                }
                _ => (ListenerConnectionState::Error, false),
            };
            let st_payload = {
                let mut st = status
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                st.state = state;
                st.diagnostic = Some(build_permission_diagnostic(needs_perm));
                st.error_message = Some(err.to_string());
                st.opcodes_config_path = Some(opcodes_config_path.display().to_string());
                st.clone()
            };
            let _ = app_handle.emit(EVENT_LISTENER_STATUS, &st_payload);
            broadcast_snapshot(&tracker, &status, &snapshot_tx, Utc::now().timestamp_millis());
            return;
        }
    };

    run_capture_loop_with_source(
        Box::new(source),
        stop_flag,
        app_handle,
        db,
        catalog,
        tracker,
        status,
        snapshot_tx,
        debug_log_path,
        opcodes_config_path,
    );
}

#[allow(clippy::too_many_arguments)]
fn run_capture_loop_with_source(
    mut source: Box<dyn PacketSource>,
    stop_flag: Arc<AtomicBool>,
    app_handle: AppHandle,
    db: Arc<Database>,
    catalog: Arc<ItemCatalog>,
    tracker: Arc<Mutex<SessionTracker>>,
    status: Arc<RwLock<ListenerStatusPayload>>,
    snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
    debug_log_path: PathBuf,
    opcodes_config_path: PathBuf,
) {
    {
        let mut st = status
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        st.state = ListenerConnectionState::Waiting;
        st.adapter_id = Some(source.adapter_id().to_string());
        st.adapter_label = Some(source.adapter_label().to_string());
        st.diagnostic = Some(build_permission_diagnostic(false));
        st.error_message = None;
        st.opcodes_config_path = Some(opcodes_config_path.display().to_string());
        let _ = app_handle.emit(EVENT_LISTENER_STATUS, &*st);
    }

    let mut decoder = PhotonDecoder::new();
    let mut last_packet_at_ms: Option<i64> = None;
    let mut last_status_emit_ms: i64 = 0;
    let mut last_telemetry_emit_ms: i64 = 0;
    let mut last_farming_flush_ms: i64 = 0;
    let mut pending_session_emit = false;
    let mut pending_combat_emit = false;

    while !stop_flag.load(Ordering::Relaxed) {
        match source.next_datagram() {
            Ok(Some(datagram)) => {
                let now_ms = datagram.timestamp_ms;
                last_packet_at_ms = Some(now_ms);

                let messages = decoder.decode_udp_payload(
                    datagram.src_port,
                    datagram.dst_port,
                    &datagram.payload,
                    now_ms,
                );

                let debug_enabled = status
                    .read()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .debug_log_enabled;

                let mut loot_events = 0;
                let (session_changed, combat_changed, detected_player_update, debug_lines) = {
                    let mut guard = tracker
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let mut s_changed = guard.set_connected(true, now_ms);
                    let mut c_changed = s_changed;
                    let mut d_changed = false;
                    let mut lines = Vec::new();

                    for msg in &messages {
                        if debug_enabled {
                            if let Some(line) = format_debug_log_line(
                                msg,
                                &guard.opcodes().ignored_debug_event_codes,
                                now_ms,
                            ) {
                                lines.push(line);
                            }
                        }
                        let diff = guard.process_message(msg, now_ms, &catalog, &db);
                        loot_events += u64::from(diff.loot_changed);
                        s_changed |= diff.session_changed;
                        c_changed |= diff.combat_loot_changed;
                        d_changed |= diff.detected_player_changed;
                    }
                    let detected_update = if d_changed {
                        guard.detected_local_player()
                    } else {
                        None
                    };
                    (s_changed, c_changed, detected_update, lines)
                };

                if !debug_lines.is_empty() {
                    append_debug_lines(&debug_log_path, &debug_lines);
                }

                if let Some((srv, ref detected_name)) = detected_player_update {
                    let _ = db.record_verified_local_player(srv, detected_name);
                }

                if now_ms.saturating_sub(last_farming_flush_ms) >= FARMING_FLUSH_INTERVAL_MS {
                    flush_farming_to_db(&tracker, &db, now_ms, false);
                    last_farming_flush_ms = now_ms;
                }

                pending_session_emit |= session_changed;
                pending_combat_emit |= combat_changed;

                let status_changed = {
                    let mut st = status
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let prev_state = st.state;
                    let mut player_changed = false;
                    if let Some((_, ref detected_name)) = detected_player_update {
                        st.detected_player_name = Some(detected_name.clone());
                        player_changed = true;
                    }
                    st.state = ListenerConnectionState::Connected;
                    st.packets_seen = st.packets_seen.saturating_add(1);
                    let events = messages.iter().filter(|m| matches!(m, photon::PhotonMessage::EventData { .. })).count();
                    st.events_decoded = st.events_decoded.saturating_add(events as u64);
                    st.loot_events = st.loot_events.saturating_add(loot_events);
                    st.last_packet_at_ms = Some(now_ms);
                    player_changed
                        || prev_state != ListenerConnectionState::Connected
                        || now_ms.saturating_sub(last_status_emit_ms) >= 2_000
                };

                // Throttle high-frequency combat/loot UI emissions to 5 Hz (200ms) so ZvZ bursts
                // never stall the WebView while keeping immediate transition responsiveness.
                let telemetry_due = (pending_session_emit || pending_combat_emit)
                    && (status_changed
                        || now_ms.saturating_sub(last_telemetry_emit_ms)
                            >= UI_TELEMETRY_EMIT_INTERVAL_MS);

                if telemetry_due || status_changed {
                    let snap = build_snapshot_now(&tracker, &status, now_ms);
                    if pending_session_emit && telemetry_due {
                        let _ = app_handle.emit(EVENT_LIVE_SESSION, &snap.session);
                        pending_session_emit = false;
                    }
                    if pending_combat_emit && telemetry_due {
                        let _ = app_handle.emit(EVENT_COMBAT_LOOT_UPDATE, &snap.combat_loot);
                        pending_combat_emit = false;
                    }
                    if telemetry_due {
                        last_telemetry_emit_ms = now_ms;
                    }
                    if status_changed {
                        last_status_emit_ms = now_ms;
                        let _ = app_handle.emit(EVENT_LISTENER_STATUS, &snap.listener_status);
                    }
                    let _ = snapshot_tx.send(snap);
                }
            }
            Ok(None) => {
                // Flush any coalesced UI telemetry delta promptly once packet burst quiets down.
                let now_ms = Utc::now().timestamp_millis();
                if pending_session_emit || pending_combat_emit {
                    let snap = build_snapshot_now(&tracker, &status, now_ms);
                    if pending_session_emit {
                        let _ = app_handle.emit(EVENT_LIVE_SESSION, &snap.session);
                        pending_session_emit = false;
                    }
                    if pending_combat_emit {
                        let _ = app_handle.emit(EVENT_COMBAT_LOOT_UPDATE, &snap.combat_loot);
                        pending_combat_emit = false;
                    }
                    last_telemetry_emit_ms = now_ms;
                    let _ = snapshot_tx.send(snap);
                }

                // Periodic idle check: transition back to Waiting if Albion stopped sending packets.
                if let Some(last_ts) = last_packet_at_ms {
                    if now_ms.saturating_sub(last_ts) > IDLE_DISCONNECT_TIMEOUT_MS {
                        let was_connected = {
                            let mut st = status
                                .write()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            if st.state == ListenerConnectionState::Connected {
                                st.state = ListenerConnectionState::Waiting;
                                true
                            } else {
                                false
                            }
                        };
                        if was_connected {
                            flush_farming_to_db(&tracker, &db, now_ms, true);
                            last_farming_flush_ms = now_ms;
                            tracker
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .set_connected(false, now_ms);
                            let snap = build_snapshot_now(&tracker, &status, now_ms);
                            let _ = app_handle.emit(EVENT_LIVE_SESSION, &snap.session);
                            let _ = app_handle.emit(EVENT_COMBAT_LOOT_UPDATE, &snap.combat_loot);
                            let _ = app_handle.emit(EVENT_LISTENER_STATUS, &snap.listener_status);
                            let _ = snapshot_tx.send(snap);
                        }
                    }
                }
            }
            Err(err) => {
                let (state, needs_perm) = match &err {
                    CaptureSourceError::PermissionDenied(_)
                    | CaptureSourceError::DriverMissing(_) => {
                        (ListenerConnectionState::PermissionRequired, true)
                    }
                    _ => (ListenerConnectionState::Error, false),
                };
                let now_ms = Utc::now().timestamp_millis();
                flush_farming_to_db(&tracker, &db, now_ms, true);
                tracker
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .set_connected(false, now_ms);
                {
                    let mut st = status
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    st.state = state;
                    st.diagnostic = Some(build_permission_diagnostic(needs_perm));
                    st.error_message = Some(err.to_string());
                }
                let snap = build_snapshot_now(&tracker, &status, now_ms);
                let _ = app_handle.emit(EVENT_LISTENER_STATUS, &snap.listener_status);
                let _ = app_handle.emit(EVENT_LIVE_SESSION, &snap.session);
                let _ = app_handle.emit(EVENT_COMBAT_LOOT_UPDATE, &snap.combat_loot);
                let _ = snapshot_tx.send(snap);
                std::thread::sleep(Duration::from_millis(500));
                break;
            }
        }
    }

    flush_farming_to_db(&tracker, &db, Utc::now().timestamp_millis(), true);
}

async fn refresh_loot_prices(
    tracker: &Mutex<SessionTracker>,
    db: &Database,
    aodp: &AodpClient,
) -> bool {
    let now_ms = Utc::now().timestamp_millis();
    let (server, keys) = {
        let mut guard = tracker.lock().unwrap_or_else(|e| e.into_inner());
        (guard.server(), guard.due_prices(now_ms))
    };
    if keys.is_empty() {
        return false;
    }
    let ids: Vec<_> = keys.iter().map(|(id, _)| id.clone()).collect();
    // Even on HTTP errors another concurrent market request may have populated SQLite.
    let fetch_res = aodp
        .fetch_catalog_slice_prices(
            db,
            server,
            &ids,
            crate::api::aodp::LOOT_PRICE_CACHE_TTL_SECS,
            false,
        )
        .await;
    let retry_delay_ms = match &fetch_res {
        Ok(resp) if resp.rate_limited => (resp.cooldown_secs.max(3) as i64) * 1_000,
        Err(_) => 5_000,
        Ok(_) => 60_000,
    };
    let mut changed = false;
    for (id, quality) in keys {
        let unit = aodp.resolve_unit_price(db, server, &id, quality);
        if unit > 0 {
            changed |= tracker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .apply_price(server, (id, quality), unit);
        } else {
            tracker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reschedule_pending_price(
                    server,
                    (id, quality),
                    now_ms.saturating_add(retry_delay_ms),
                );
        }
    }
    changed
}

fn flush_farming_to_db(
    tracker: &Mutex<SessionTracker>,
    db: &Database,
    now_ms: i64,
    finalize_partial_minute: bool,
) {
    let delta = {
        let mut guard = tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.drain_farming_delta(now_ms, finalize_partial_minute)
    };
    if let Some(d) = delta {
        let _ = db.record_farming_delta(&d);
    }
}

fn build_snapshot_now(
    tracker: &Mutex<SessionTracker>,
    status: &RwLock<ListenerStatusPayload>,
    now_ms: i64,
) -> LiveTelemetrySnapshot {
    let (session, combat_loot) = {
        let guard = tracker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        (
            guard.build_live_session_payload(now_ms),
            guard.build_combat_loot_update(now_ms),
        )
    };
    let listener_status = status
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    LiveTelemetrySnapshot {
        session,
        combat_loot,
        listener_status,
    }
}

fn broadcast_snapshot(
    tracker: &Mutex<SessionTracker>,
    status: &RwLock<ListenerStatusPayload>,
    tx: &broadcast::Sender<LiveTelemetrySnapshot>,
    now_ms: i64,
) {
    let _ = tx.send(build_snapshot_now(tracker, status, now_ms));
}

fn append_debug_lines(path: &PathBuf, lines: &[String]) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() > MAX_DEBUG_LOG_BYTES {
            let _ = std::fs::write(path, b"");
        }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        for line in lines {
            let _ = writeln!(file, "{line}");
        }
    }
}

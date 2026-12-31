pub mod debug;
pub mod helper;
pub mod opcodes;
pub mod photon;
mod silver;
pub mod source;
pub mod tracker;
pub mod zvz;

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
use crate::api::killboard::KillboardClient;
use self::zvz::{GuildContext, ZvzControls, ZvzSnapshot};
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

pub const EVENT_LIVE_SESSION: &str = "endurance://live-session";
pub const EVENT_COMBAT_LOOT_UPDATE: &str = "endurance://combat-loot-update";
pub const EVENT_LISTENER_STATUS: &str = "endurance://listener-status";

const DEBUG_LOG_FILENAME: &str = "endurance_events_debug.log";
const MAX_DEBUG_LOG_BYTES: u64 = 5 * 1024 * 1024;
const IDLE_DISCONNECT_TIMEOUT_MS: i64 = 45_000;
const FARMING_FLUSH_INTERVAL_MS: i64 = 10_000;
const UI_TELEMETRY_EMIT_INTERVAL_MS: i64 = 800;

#[derive(Default)]
struct WorkerSignal {
    stopped: AtomicBool,
    interrupt: Mutex<Option<source::StopHook>>,
}

impl WorkerSignal {
    fn install(&self, hook: Option<source::StopHook>) {
        let mut active = self.interrupt.lock().unwrap_or_else(|e| e.into_inner());
        if self.stopped.load(Ordering::Acquire) {
            drop(active);
            if let Some(wake) = hook {
                wake();
            }
        } else {
            *active = hook;
        }
    }

    fn request(&self) {
        self.stopped.store(true, Ordering::Release);
        let hook = self.interrupt.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(wake) = hook {
            wake();
        }
    }
}

struct WorkerHandle {
    stop_flag: Arc<WorkerSignal>,
    join: JoinHandle<()>,
}

impl WorkerHandle {
    fn stop(self) {
        self.stop_flag.request();
        self.join.thread().unpark();
        let _ = self.join.join();
    }
}

struct CaptureControl {
    revision: u64,
    enabled: bool,
    preferred_adapter: Option<String>,
    debug_log_enabled: bool,
    worker: Option<WorkerHandle>,
}

/// Manages Endurance's 100% passive UDP Photon listener, Tauri event emission,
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
    pub initial_weapon_hint: Option<String>,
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
            initial_weapon_hint,
            initial_enabled,
            initial_adapter,
            initial_debug_log,
        } = init;
        let (opcodes, opcodes_path) = PhotonEventsConfig::load_from_dir(&app_config_dir);
        let debug_log_path = app_data_dir.join(DEBUG_LOG_FILENAME);

        let mut tracker = SessionTracker::new(opcodes, initial_server);
        tracker.zvz.configure(GuildContext::load(&db, initial_server, initial_player_hint.as_deref()));
        tracker.set_local_player_hint(initial_player_hint);
        tracker.set_local_player_weapon_hint(initial_weapon_hint);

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
            profile_mismatch: None,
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
                revision: 0,
                enabled: initial_enabled,
                preferred_adapter: initial_adapter,
                debug_log_enabled: initial_debug_log,
                worker: None,
            }),
        };

        if initial_enabled {
            manager.start_worker(None, None);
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

    pub fn select_profile(&self, server: AlbionServer, name: Option<String>, weapon: Option<String>) {
        let guild = GuildContext::load(&self.db, server, name.as_deref());
        let cleared_mismatch = {
            let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            let had_mismatch = tracker.is_profile_mismatched();
            let changed = tracker.select_profile(&self.db, server, name, weapon, Utc::now().timestamp_millis());
            if tracker.detected_local_player().is_none_or(|(_, live)| {
                guild.player.as_ref().is_none_or(|p| p.eq_ignore_ascii_case(&live))
            }) {
                tracker.zvz.configure(guild);
            }
            let cleared = had_mismatch && !tracker.is_profile_mismatched();
            if !changed && !cleared {
                return;
            }
            let mut st = self.status.write().unwrap_or_else(|e| e.into_inner());
            st.profile_mismatch = tracker.profile_mismatch().cloned();
            if changed {
                st.detected_player_name = None;
                st.packets_seen = 0;
                st.events_decoded = 0;
                st.loot_events = 0;
                st.last_packet_at_ms = None;
                if st.state == ListenerConnectionState::Connected {
                    st.state = ListenerConnectionState::Waiting;
                }
            }
            cleared
        };
        let _ = cleared_mismatch;
        self.emit_all();
    }

    pub fn adopt_detected_session(&self) -> LiveTelemetrySnapshot {
        let now_ms = Utc::now().timestamp_millis();
        let adopted = {
            let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            tracker.adopt_detected_session(&self.db, now_ms)
        };
        if let Some((server, name)) = adopted {
            let guild = GuildContext::load(&self.db, server, name.as_deref());
            {
                let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
                tracker.zvz.configure(guild);
            }
            let mut st = self.status.write().unwrap_or_else(|e| e.into_inner());
            st.profile_mismatch = None;
            st.detected_player_name = name;
            st.packets_seen = 0;
            st.events_decoded = 0;
            st.loot_events = 0;
            st.last_packet_at_ms = None;
            if st.state == ListenerConnectionState::Connected {
                st.state = ListenerConnectionState::Waiting;
            }
        }
        self.emit_all();
        self.current_snapshot()
    }

    // Keep large officer logs out of the combat and LAN telemetry paths.
    pub fn zvz_snapshot(&self, session_id: Option<&str>, revision: Option<u64>) -> Option<ZvzSnapshot> {
        let tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
        let ledger = &tracker.zvz;
        (session_id != Some(&ledger.session_id) || revision != Some(ledger.revision))
            .then(|| ledger.snapshot())
    }

    pub fn update_zvz(&self, controls: ZvzControls) -> ZvzSnapshot {
        let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
        tracker.zvz.set_controls(controls);
        tracker.zvz.snapshot()
    }

    pub async fn sync_zvz_roster(&self, client: &KillboardClient) {
        let (server, session, guild_id) = {
            let tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            (tracker.server(), tracker.zvz.session_id.clone(), tracker.zvz.guild.id.clone())
        };
        let Some(id) = guild_id else { return };
        if let Some(roster) = client.guild_roster(&self.db, server, &id).await {
            let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            tracker.zvz.install_roster(&session, &id, roster.members);
        }
    }

    /// Coalesce bursts into one request using Mercado's shared cache, rate limit
    /// and in-flight deduplication. Never wait for HTTP on the capture thread.
    pub fn start_loot_pricing(self: &Arc<Self>, aodp: Arc<AodpClient>) {
        let weak = Arc::downgrade(self);
        let wake = self.tracker.lock().unwrap_or_else(|e| e.into_inner()).price_wake.clone();
        tauri::async_runtime::spawn(async move {
            let mut next_catalog_check = tokio::time::Instant::now();
            while let Some(manager) = weak.upgrade() {
                let (upgraded, delay_ms) = {
                    let now_ms = Utc::now().timestamp_millis();
                    let mut guard = manager.tracker.lock().unwrap_or_else(|e| e.into_inner());
                    let upgraded = if tokio::time::Instant::now() >= next_catalog_check {
                        next_catalog_check = tokio::time::Instant::now() + Duration::from_secs(2);
                        guard.upgrade_unresolved_numeric_items(&manager.catalog, &manager.db, now_ms)
                    } else {
                        false
                    };
                    (upgraded, guard.price_batch_delay_ms(now_ms))
                };
                let repriced = delay_ms == 0 &&
                    refresh_loot_prices(&manager.tracker, &manager.db, &aodp).await;
                if upgraded || repriced {
                    manager.emit_all();
                }
                drop(manager);
                if delay_ms > 0 {
                    let until_catalog = next_catalog_check.saturating_duration_since(tokio::time::Instant::now());
                    let wait = until_catalog.min(Duration::from_millis(delay_ms as u64));
                    let _ = tokio::time::timeout(wait, wake.notified()).await;
                }
            }
        });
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
            if changed {
                ctrl.revision = ctrl.revision.wrapping_add(1);
            }
            ctrl.enabled = enabled;
            ctrl.preferred_adapter = clean_adapter.clone();
            ctrl.debug_log_enabled = debug_log_enabled;
            changed || (enabled && ctrl.worker.as_ref().is_none_or(|worker| worker.join.is_finished()))
        };

        // Drain the old worker before publishing a new state. An in-flight
        // packet or adapter open must never overwrite Disabled or Waiting.
        if needs_restart {
            self.stop_worker();
        }
        {
            let mut st = self
                .status
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            st.enabled = enabled;
            st.debug_log_enabled = debug_log_enabled;
            if needs_restart || !enabled {
                st.state = if enabled {
                    ListenerConnectionState::Waiting
                } else {
                    ListenerConnectionState::Disabled
                };
                st.error_message = None;
                st.diagnostic = Some(build_permission_diagnostic(false));
            }
        }

        if needs_restart {
            if enabled {
                self.start_worker(None, None);
            } else {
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
        {
            let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            tracker.flush_farming(&self.db, now_ms, true);
            tracker.reset_session(now_ms);
        }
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
        let (preferred_adapter, revision) = {
            let mut ctrl = self
                .control
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            ctrl.enabled = true;
            ctrl.revision = ctrl.revision.wrapping_add(1);
            (ctrl.preferred_adapter.clone(), ctrl.revision)
        };

        #[cfg(target_os = "linux")]
        {
            use crate::capture::helper::{grant_linux_native_setcap, HelperPacketSource};
            use crate::capture::source::{is_pkexec_available, is_running_in_appimage};

            // If direct capture already works (e.g., user already ran setcap), use it directly.
            if let Ok(direct_src) = PcapPacketSource::open(preferred_adapter.as_deref()) {
                self.start_worker(Some(Box::new(direct_src)), Some(revision));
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
                    self.start_worker(Some(Box::new(helper_src)), Some(revision));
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
                    self.start_worker(Some(Box::new(src)), Some(revision));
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
        let mut ctrl = self.control.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(worker) = ctrl.worker.take() {
            worker.stop();
        }
    }

    fn start_worker(&self, source: Option<Box<dyn PacketSource>>, authorization: Option<u64>) {
        // Serialize replacement including join. An authorization dialog that
        // completed after Disable or an adapter change cannot revive its worker.
        let mut ctrl = self.control.lock().unwrap_or_else(|e| e.into_inner());
        if !ctrl.enabled || authorization.is_some_and(|revision| ctrl.revision != revision) {
            return;
        }
        if let Some(worker) = ctrl.worker.take() {
            worker.stop();
        }
        let preferred_adapter = ctrl.preferred_adapter.clone();
        if let Some(source) = &source {
            let mut st = self.status.write().unwrap_or_else(|e| e.into_inner());
            st.enabled = true;
            st.state = ListenerConnectionState::Waiting;
            st.adapter_id = Some(source.adapter_id().to_owned());
            st.adapter_label = Some(source.adapter_label().to_owned());
            st.diagnostic = Some(build_permission_diagnostic(false));
            st.error_message = None;
        }
        let stop_flag = Arc::new(WorkerSignal::default());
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
            .name("endurance-udp-listener".to_string())
            .spawn(move || {
                run_capture_loop(
                    source,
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

        match join {
            Ok(join) => ctrl.worker = Some(WorkerHandle { stop_flag, join }),
            Err(error) => {
                let mut st = self.status.write().unwrap_or_else(|e| e.into_inner());
                st.state = ListenerConnectionState::Error;
                st.error_message = Some(error.to_string());
            }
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
    mut initial: Option<Box<dyn PacketSource>>,
    stop_flag: Arc<WorkerSignal>,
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
    let mut delay_secs = 1;
    while !stop_flag.stopped.load(Ordering::Acquire) {
        let source = match initial.take() {
            Some(src) => Ok(src),
            None => PcapPacketSource::open(preferred_adapter.as_deref())
                .map(|src| Box::new(src) as Box<dyn PacketSource>),
        };
        let result = source.and_then(|source| {
            if stop_flag.stopped.load(Ordering::Acquire) {
                return Ok(());
            }
            let started = std::time::Instant::now();
            let result = run_capture_loop_with_source(
                source, Arc::clone(&stop_flag), app_handle.clone(), Arc::clone(&db),
                Arc::clone(&catalog), Arc::clone(&tracker), Arc::clone(&status),
                snapshot_tx.clone(), debug_log_path.clone(), opcodes_config_path.clone(),
            );
            if started.elapsed() > Duration::from_secs(30) {
                delay_secs = 1;
            }
            result
        });
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut current = tracker.lock().unwrap_or_else(|e| e.into_inner());
            current.flush_farming(&db, now_ms, true);
            current.set_connected(false, now_ms);
        }
        let Err(error) = result else { break };
        if stop_flag.stopped.load(Ordering::Acquire) {
            break;
        }
        let needs_perm = matches!(error, CaptureSourceError::PermissionDenied(_) | CaptureSourceError::DriverMissing(_));
        let changed = matches!(error, CaptureSourceError::NetworkChanged);
        {
            let mut st = status.write().unwrap_or_else(|e| e.into_inner());
            st.state = if needs_perm {
                ListenerConnectionState::PermissionRequired
            } else if changed {
                ListenerConnectionState::Waiting
            } else {
                ListenerConnectionState::Error
            };
            st.diagnostic = Some(build_permission_diagnostic(needs_perm));
            st.error_message = (!changed).then(|| error.to_string());
            st.adapter_id = preferred_adapter.clone();
            st.adapter_label = None;
            st.last_packet_at_ms = None;
        }
        let snap = build_snapshot_now(&tracker, &status, now_ms);
        let _ = app_handle.emit(EVENT_LISTENER_STATUS, &snap.listener_status);
        let _ = app_handle.emit(EVENT_LIVE_SESSION, &snap.session);
        let _ = app_handle.emit(EVENT_COMBAT_LOOT_UPDATE, &snap.combat_loot);
        let _ = snapshot_tx.send(snap);
        if needs_perm {
            break;
        }
        // Recreate the decoder and all handles on this same thread. No timer
        // task can outlive a disable, profile change, or application exit.
        if !changed {
            std::thread::park_timeout(Duration::from_secs(delay_secs));
            delay_secs = (delay_secs * 2).min(20);
        }
    }

}

#[allow(clippy::too_many_arguments)]
fn run_capture_loop_with_source(
    mut source: Box<dyn PacketSource>,
    stop_flag: Arc<WorkerSignal>,
    app_handle: AppHandle,
    db: Arc<Database>,
    catalog: Arc<ItemCatalog>,
    tracker: Arc<Mutex<SessionTracker>>,
    status: Arc<RwLock<ListenerStatusPayload>>,
    snapshot_tx: broadcast::Sender<LiveTelemetrySnapshot>,
    debug_log_path: PathBuf,
    opcodes_config_path: PathBuf,
) -> Result<(), CaptureSourceError> {
    stop_flag.install(source.stop_hook());
    let mut adapter_id = source.adapter_id().to_owned();
    let waiting = {
        let mut st = status
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        st.state = ListenerConnectionState::Waiting;
        st.adapter_id = Some(source.adapter_id().to_string());
        st.adapter_label = Some(source.adapter_label().to_string());
        st.diagnostic = Some(build_permission_diagnostic(false));
        st.error_message = None;
        st.opcodes_config_path = Some(opcodes_config_path.display().to_string());
        st.clone()
    };
    let _ = app_handle.emit(EVENT_LISTENER_STATUS, &waiting);

    let mut decoder = PhotonDecoder::new();
    let mut generation = tracker.lock().unwrap_or_else(|e| e.into_inner()).generation();
    let mut last_packet_at_ms: Option<i64> = None;
    let mut last_status_emit_ms: i64 = 0;
    let mut last_telemetry_emit_ms: i64 = 0;
    let mut last_farming_flush_ms: i64 = 0;
    let mut pending_session_emit = false;
    let mut pending_combat_emit = false;

    while !stop_flag.stopped.load(Ordering::Acquire) {
        let next = source.next_datagram();
        if stop_flag.stopped.load(Ordering::Acquire) {
            break;
        }
        match next {
            Ok(Some(datagram)) => {
                let now_ms = datagram.timestamp_ms;
                if adapter_id != source.adapter_id() {
                    adapter_id = source.adapter_id().to_owned();
                    decoder = PhotonDecoder::new();
                    let mut current = tracker.lock().unwrap_or_else(|e| e.into_inner());
                    if last_packet_at_ms.is_some() {
                        current.flush_farming(&db, now_ms, true);
                        current.set_connected(false, now_ms);
                    }
                    let mut st = status.write().unwrap_or_else(|e| e.into_inner());
                    st.adapter_id = Some(adapter_id.clone());
                    st.adapter_label = Some(source.adapter_label().to_owned());
                    st.state = ListenerConnectionState::Waiting;
                }
                {
                    let current = tracker.lock().unwrap_or_else(|e| e.into_inner());
                    if !current.accepts_packet(now_ms) {
                        continue;
                    }
                    if generation != current.generation() {
                        generation = current.generation();
                        decoder = PhotonDecoder::new();
                        pending_session_emit = false;
                        pending_combat_emit = false;
                    }
                }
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

                let mut loot_events = 0u64;
                let (
                    session_changed,
                    combat_changed,
                    detected_player_update,
                    current_mismatch,
                    debug_lines,
                ) = {
                    let mut guard = tracker
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    if guard.generation() != generation {
                        continue;
                    }
                    if !guard.accept_region(datagram.server_hint, &messages) {
                        continue;
                    }
                    last_packet_at_ms = Some(now_ms);
                    let mut s_changed = false;
                    let mut c_changed = false;
                    if !guard.is_profile_mismatched() {
                        let connected_changed = guard.set_connected(true, now_ms);
                        s_changed |= connected_changed;
                        c_changed |= connected_changed;
                    }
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
                        loot_events = loot_events.saturating_add(u64::from(diff.loot_changed));
                        s_changed |= diff.session_changed;
                        c_changed |= diff.combat_loot_changed;
                        d_changed |= diff.detected_player_changed;
                    }
                    if generation != guard.generation() {
                        generation = guard.generation();
                        decoder = PhotonDecoder::new();
                    }
                    let mismatch = guard.profile_mismatch().cloned();
                    let detected_update = if d_changed && mismatch.is_none() {
                        guard.detected_local_player()
                    } else {
                        None
                    };
                    (s_changed, c_changed, detected_update, mismatch, lines)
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

                let (status_changed, mismatch_changed_now) = {
                    let current = tracker.lock().unwrap_or_else(|e| e.into_inner());
                    if generation != current.generation() {
                        continue;
                    }
                    let mut st = status
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let prev_state = st.state;
                    let mut player_changed = false;
                    if let Some((_, ref detected_name)) = detected_player_update {
                        st.detected_player_name = Some(detected_name.clone());
                        player_changed = true;
                    }
                    let mismatch_changed = st.profile_mismatch != current_mismatch;
                    if mismatch_changed {
                        st.profile_mismatch = current_mismatch.clone();
                    }
                    let next_state = if st.profile_mismatch.is_some() {
                        ListenerConnectionState::Waiting
                    } else {
                        ListenerConnectionState::Connected
                    };
                    st.state = next_state;
                    st.packets_seen = st.packets_seen.saturating_add(1);
                    let events = messages.iter().filter(|m| matches!(m, photon::PhotonMessage::EventData { .. })).count();
                    st.events_decoded = st.events_decoded.saturating_add(events as u64);
                    st.loot_events = st.loot_events.saturating_add(loot_events);
                    st.last_packet_at_ms = Some(now_ms);
                    (
                        player_changed
                            || mismatch_changed
                            || prev_state != next_state
                            || now_ms.saturating_sub(last_status_emit_ms) >= 2_000,
                        mismatch_changed,
                    )
                };

                // Status heartbeats must not bypass the combat burst limit, except when a
                // profile mismatch banner appears/changes so the user sees it immediately.
                let telemetry_due = mismatch_changed_now
                    || ((pending_session_emit || pending_combat_emit)
                        && now_ms.saturating_sub(last_telemetry_emit_ms)
                            >= UI_TELEMETRY_EMIT_INTERVAL_MS);

                if telemetry_due || status_changed {
                    let snap = build_snapshot_now(&tracker, &status, now_ms);
                    if (pending_session_emit || mismatch_changed_now) && telemetry_due {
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
                // Idle polls are now much faster than the UI refresh interval.
                // Keep the same limit even when packets arrive in short bursts.
                let now_ms = Utc::now().timestamp_millis();
                if (pending_session_emit || pending_combat_emit)
                    && now_ms.saturating_sub(last_telemetry_emit_ms)
                        >= UI_TELEMETRY_EMIT_INTERVAL_MS
                {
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
                            decoder = PhotonDecoder::new();
                            last_packet_at_ms = None;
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
                stop_flag.install(None);
                return Err(err);
            }
        }
    }
    stop_flag.install(None);
    Ok(())
}

async fn refresh_loot_prices(
    tracker: &Mutex<SessionTracker>,
    db: &Database,
    aodp: &AodpClient,
) -> bool {
    let now_ms = Utc::now().timestamp_millis();
    let (server, generation, keys) = {
        let mut guard = tracker.lock().unwrap_or_else(|e| e.into_inner());
        if guard.price_batch_delay_ms(now_ms) != 0 {
            return false;
        }
        (guard.server(), guard.generation(), guard.due_prices(now_ms))
    };
    if keys.is_empty() {
        return false;
    }
    // A concurrent market request may have already populated a usable quote.
    // Live loot estimates need one price, not a complete city/quality matrix.
    let mut ids: Vec<_> = keys.iter()
        .filter(|(id, quality)| aodp.resolve_unit_price(db, server, id, *quality) <= 0)
        .map(|(id, _)| id.clone())
        .collect();
    ids.dedup();
    // Even on HTTP errors another concurrent market request may have populated SQLite.
    let fetch_res = aodp
        .fetch_catalog_slice_prices(
            db,
            server,
            &ids,
            0,
            crate::api::aodp::LOOT_PRICE_CACHE_TTL_SECS,
            false,
        )
        .await;
    let retry_delay_ms = match &fetch_res {
        Ok(resp) if resp.rate_limited => i64::try_from(resp.cooldown_secs.max(3)).unwrap_or(i64::MAX).saturating_mul(1_000),
        Err(_) => 5_000,
        Ok(_) => 60_000,
    };
    let mut changed = false;
    for (id, quality) in keys {
        let unit = aodp.resolve_unit_price(db, server, &id, quality);
        let mut guard = tracker.lock().unwrap_or_else(|e| e.into_inner());
        if guard.generation() != generation {
            return false;
        }
        if unit > 0 {
            changed |= guard.apply_price(server, (id, quality), unit);
        } else {
            guard.reschedule_pending_price(server, (id, quality), now_ms.saturating_add(retry_delay_ms));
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
    tracker
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .flush_farming(db, now_ms, finalize_partial_minute);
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

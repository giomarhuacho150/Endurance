use std::collections::VecDeque;
#[cfg(not(windows))]
use std::net::IpAddr;

use chrono::Utc;
#[cfg(not(windows))]
use pcap::{Active, Capture, ConnectionStatus, Device};
#[cfg(windows)]
mod windows;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::core::config::AlbionServer;

/// Strict Albion Online Photon UDP ports (100% passive listening only).
pub const ALBION_PHOTON_PORTS: [u16; 3] = [5055, 5056, 5058];

mod ipv4;
const LEASE_MS: i64 = 20_000;
// Continuations lack ports. Check the first fragment and the reassembled datagram.
pub const ALBION_BPF_FILTER: &str = "(udp and (port 5055 or port 5056 or port 5058)) or (ip proto 17 and (ip[6:2] & 0x1fff != 0))";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawUdpDatagram {
    pub src_port: u16,
    pub dst_port: u16,
    pub payload: Vec<u8>,
    pub timestamp_ms: i64,
    pub server_hint: Option<AlbionServer>,
}

/// Identifies the Albion Online server region from known official IPv4 server subnets.
/// Unknown IPs (VPN/tunnel/IPv6) return `None` so callers never raise false mismatches.
pub fn detect_albion_server_from_ipv4(ip: [u8; 4]) -> Option<AlbionServer> {
    match ip {
        [5, 188, 125, _] => Some(AlbionServer::Americas),
        [193, 169, 238, _] => Some(AlbionServer::Europe),
        [5, 45, 187, _] => Some(AlbionServer::Asia),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdapterKind {
    Any,
    Ethernet,
    Wifi,
    Vpn,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkAdapterInfo {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub addresses: Vec<String>,
    pub kind: AdapterKind,
    pub is_up: bool,
    pub is_running: bool,
    pub is_loopback: bool,
    pub recommended: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionDiagnostic {
    pub os: String,
    pub needs_permission: bool,
    pub title_es: String,
    pub title_en: String,
    pub summary_es: String,
    pub summary_en: String,
    pub command_hint: Option<String>,
    #[serde(default)]
    pub is_appimage: bool,
    #[serde(default)]
    pub can_elevate_now: bool,
    #[serde(default)]
    pub action_url: Option<String>,
}

#[derive(Debug, Error)]
pub enum CaptureSourceError {
    #[error("Permiso de red necesario para escuchar el juego: {0}")]
    PermissionDenied(String),
    #[error("Controlador de red no disponible: {0}")]
    DriverMissing(String),
    #[error("No se encontró ningún adaptador de red activo")]
    NoAdapters,
    #[error("Actualizando adaptadores de red")]
    NetworkChanged,
    #[error("No se encontró el adaptador seleccionado ({0})")]
    AdapterNotFound(String),
    #[error("No se pudo iniciar la lectura de red: {0}")]
    CaptureFailed(String),
}

pub type StopHook = Box<dyn FnOnce() + Send>;

/// Abstract passive UDP packet source so unit tests can inject deterministic fixtures
/// without root privileges or live network access.
pub trait PacketSource: Send {
    /// Wake a blocked read without closing a handle borrowed by another thread.
    fn stop_hook(&mut self) -> Option<StopHook> {
        None
    }
    fn adapter_id(&self) -> &str;
    fn adapter_label(&self) -> &str;
    /// Returns the next Albion UDP datagram, or `Ok(None)` on read timeout / EOF.
    fn next_datagram(&mut self) -> Result<Option<RawUdpDatagram>, CaptureSourceError>;
}

/// Deterministic offline packet source for unit and integration tests.
pub struct MockPacketSource {
    adapter_id: String,
    adapter_label: String,
    queue: VecDeque<RawUdpDatagram>,
}

impl MockPacketSource {
    pub fn new(datagrams: impl IntoIterator<Item = RawUdpDatagram>) -> Self {
        Self {
            adapter_id: "mock0".to_string(),
            adapter_label: "Mock Fixture".to_string(),
            queue: datagrams.into_iter().collect(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }
}

impl PacketSource for MockPacketSource {
    fn adapter_id(&self) -> &str {
        &self.adapter_id
    }

    fn adapter_label(&self) -> &str {
        &self.adapter_label
    }

    fn next_datagram(&mut self) -> Result<Option<RawUdpDatagram>, CaptureSourceError> {
        Ok(self.queue.pop_front())
    }
}

/// Strictly passive OS packet capture filtered exclusively to Albion UDP ports 5055, 5056, 5058.
pub struct PcapPacketSource {
    devices: Vec<InterfaceCapture>,
    preferred: Option<String>,
    candidates: Vec<NetworkAdapterInfo>,
    selection: InterfaceSelection,
    last_poll_ms: i64,
    last_scan_ms: i64,
    fragments: ipv4::Pool,
}

// Poll handles on one worker. A tunnel and its Ethernet uplink may both
// observe the same traffic. Use just one feed until it actually goes quiet.
#[derive(Default)]
struct InterfaceSelection {
    active: usize,
    last_active: Option<i64>,
}

impl InterfaceSelection {
    fn accepts(&mut self, device: usize, now_ms: i64) -> bool {
        if device != self.active
            && self
                .last_active
                .is_some_and(|ts| now_ms.saturating_sub(ts) < LEASE_MS)
        {
            return false;
        }
        self.active = device;
        self.last_active = Some(now_ms);
        true
    }
}

struct InterfaceCapture {
    adapter_id: String,
    adapter_label: String,
    datalink: i32,
    #[cfg(not(windows))]
    capture: Capture<Active>,
    #[cfg(windows)]
    capture: windows::Capture,
}

const SNAPLEN: i32 = 262_144;

struct Frame<'a> {
    seconds: i64,
    micros: i64,
    data: &'a [u8],
}

/// Ensures OS-level packet capture runtime dependencies are loadable before invoking `pcap`.
pub fn ensure_pcap_runtime_available() -> Result<(), CaptureSourceError> {
    #[cfg(target_os = "windows")]
    {
        windows::ensure_available()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

/// Returns `true` when Endurance is running inside a read-only Linux `.AppImage` mount.
pub fn is_running_in_appimage() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty())
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Returns `true` when Linux Polkit (`pkexec`) is available to show a native authorization dialog.
pub fn is_pkexec_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::path::Path::new("/usr/bin/pkexec").exists()
            || std::env::var_os("PATH").is_some_and(|paths| {
                std::env::split_paths(&paths).any(|dir| dir.join("pkexec").is_file())
            })
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

fn capture_candidates(
    mut infos: Vec<NetworkAdapterInfo>,
    preferred: Option<&str>,
) -> Result<Vec<NetworkAdapterInfo>, CaptureSourceError> {
    if let Some(id) = preferred {
        return infos.into_iter().find(|info| info.id == id)
            .map(|info| vec![info])
            .ok_or_else(|| CaptureSourceError::AdapterNotFound(id.to_owned()));
    }
    infos.retain(|info| !info.is_loopback);
    if infos.is_empty() {
        return Err(CaptureSourceError::NoAdapters);
    }
    infos.sort_by_key(|info| std::cmp::Reverse(adapter_priority(info)));
    // Linux's "any" already receives all interfaces. Otherwise listen on a
    // bounded set of active interfaces, respecting a manual selection above.
    if infos[0].kind == AdapterKind::Any {
        infos.truncate(1);
    } else {
        if infos.iter().any(|info| info.is_up && info.is_running) {
            infos.retain(|info| info.is_up && info.is_running);
        }
        infos.truncate(4);
    }
    Ok(infos)
}

fn poll_interrupted(previous_ms: i64, now_ms: i64) -> bool {
    // Use wall clock, not a monotonic timer that may stop during suspension.
    !(-5_000..=45_000).contains(&now_ms.saturating_sub(previous_ms))
}

impl PcapPacketSource {
    pub fn open(preferred_adapter_id: Option<&str>) -> Result<Self, CaptureSourceError> {
        let preferred = preferred_adapter_id.map(str::trim)
            .filter(|id| !id.is_empty() && !id.eq_ignore_ascii_case("auto"));
        let candidates = capture_candidates(list_network_adapters()?, preferred)?;
        let mut devices = Vec::new();
        let mut error = CaptureSourceError::NoAdapters;
        for info in &candidates {
            match InterfaceCapture::open(info) {
                Ok(capture) => devices.push(capture),
                Err(e) => error = e,
            }
        }
        if devices.is_empty() {
            return Err(error);
        }
        let now = Utc::now().timestamp_millis();
        Ok(Self {
            devices,
            preferred: preferred.map(str::to_owned),
            candidates,
            selection: InterfaceSelection::default(),
            last_poll_ms: now,
            last_scan_ms: now,
            fragments: ipv4::Pool::default(),
        })
    }

    pub fn datalink_id(&self) -> i32 {
        self.devices[self.selection.active].datalink
    }
}

impl InterfaceCapture {
    fn open(info: &NetworkAdapterInfo) -> Result<Self, CaptureSourceError> {
        let selected_id = info.id.clone();
        let label = info.label.clone();
        #[cfg(not(windows))]
        let (capture, datalink) = {
            let mut capture = Capture::from_device(selected_id.as_str())
                .map_err(classify_pcap_error)?
                .promisc(false)
                .snaplen(SNAPLEN)
                .timeout(25)
                .immediate_mode(true)
                .open()
                // An idle adapter does not necessarily honour the packet timeout.
                .and_then(Capture::setnonblock)
                .map_err(classify_pcap_error)?;
            capture
                .filter(ALBION_BPF_FILTER, true)
                .map_err(classify_pcap_error)?;
            let datalink = capture.get_datalink().0;
            (capture, datalink)
        };
        #[cfg(windows)]
        let (capture, datalink) = windows::Capture::open(&selected_id)?;
        Ok(Self {
            adapter_id: selected_id,
            adapter_label: label,
            datalink,
            capture,
        })
    }

}

pub fn datalink_label(datalink: i32) -> &'static str {
    match datalink {
        0 => "DLT_NULL",
        1 => "DLT_EN10MB",
        12 | 101 => "DLT_RAW",
        108 => "DLT_LOOP",
        113 => "DLT_LINUX_SLL",
        228 => "DLT_IPV4",
        229 => "DLT_IPV6",
        276 => "DLT_LINUX_SLL2",
        _ => "DLT_UNKNOWN",
    }
}

impl PacketSource for PcapPacketSource {
    #[cfg(windows)]
    fn stop_hook(&mut self) -> Option<StopHook> {
        let hooks: Vec<_> = self.devices.iter().map(|d| d.capture.stop_hook()).collect();
        Some(Box::new(move || {
            for hook in hooks {
                hook();
            }
        }))
    }

    fn adapter_id(&self) -> &str {
        &self.devices[self.selection.active].adapter_id
    }

    fn adapter_label(&self) -> &str {
        &self.devices[self.selection.active].adapter_label
    }

    fn next_datagram(&mut self) -> Result<Option<RawUdpDatagram>, CaptureSourceError> {
        let now = Utc::now().timestamp_millis();
        let previous = std::mem::replace(&mut self.last_poll_ms, now);
        if poll_interrupted(previous, now) {
            return Err(CaptureSourceError::NetworkChanged);
        }
        self.fragments.expire(now);
        if now.saturating_sub(self.last_scan_ms) >= 5_000 {
            self.last_scan_ms = now;
            let current = capture_candidates(list_network_adapters()?, self.preferred.as_deref())?;
            if self.candidates != current {
                return Err(CaptureSourceError::NetworkChanged);
            }
        }
        let mut accepted = None;
        let mut idle = true;
        for (index, device) in self.devices.iter_mut().enumerate() {
            let frame = match device.read(index, &mut self.fragments, now) {
                Ok(frame) => frame,
                // An unplugged secondary adapter must not kill an active feed.
                Err(_)
                    if index != self.selection.active
                        && self
                            .selection
                            .last_active
                            .is_some_and(|ts| now.saturating_sub(ts) < LEASE_MS) =>
                {
                    continue
                }
                Err(error) => return Err(error),
            };
            if let Some(datagram) = frame {
                idle = false;
                let server = ALBION_PHOTON_PORTS.contains(&datagram.src_port);
                if super::photon::envelope(&datagram.payload).is_none() {
                    continue;
                }
                if (server && self.selection.accepts(index, now))
                    || (!server && index == self.selection.active && accepted.is_none())
                {
                    accepted = Some(datagram);
                }
            }
        }
        if idle {
            std::thread::park_timeout(std::time::Duration::from_millis(25));
        }
        Ok(accepted)
    }
}

impl InterfaceCapture {
    fn read(
        &mut self,
        index: usize,
        fragments: &mut ipv4::Pool,
        now: i64,
    ) -> Result<Option<RawUdpDatagram>, CaptureSourceError> {
        #[cfg(not(windows))]
        let packet = match self.capture.next_packet() {
            Ok(packet) => {
                // timeval fields are 32 or 64 bits depending on the target.
                #[allow(clippy::unnecessary_cast)]
                Some(Frame {
                    seconds: packet.header.ts.tv_sec as i64,
                    micros: packet.header.ts.tv_usec as i64,
                    data: packet.data,
                })
            }
            Err(pcap::Error::TimeoutExpired) => None,
            Err(error) => return Err(classify_pcap_error(error)),
        };
        #[cfg(windows)]
        let packet = self.capture.next_frame()?;
        let Some(frame) = packet else {
            return Ok(None);
        };
        let ts = frame
            .seconds
            .saturating_mul(1000)
            .saturating_add(frame.micros / 1000);
        Ok(
            extract(self.datalink, frame.data, Some((fragments, index, now))).map(
                |(src_port, dst_port, payload, server_hint)| RawUdpDatagram {
                    src_port,
                    dst_port,
                    payload,
                    timestamp_ms: if ts > 0 {
                        ts
                    } else {
                        Utc::now().timestamp_millis()
                    },
                    server_hint,
                },
            ),
        )
    }
}

/// Lists available network adapters (Ethernet, Wi-Fi, VPN/ExitLag, or `any` on Linux)
/// without ever panicking if OS drivers or permissions are missing.
pub fn list_network_adapters() -> Result<Vec<NetworkAdapterInfo>, CaptureSourceError> {
    #[cfg(not(windows))]
    let mut infos = build_adapter_infos(&Device::list().map_err(classify_pcap_error)?);
    #[cfg(windows)]
    let mut infos = windows::list_adapters()?;

    infos.retain(|info| {
        !info.is_loopback && !is_virtual_noise_adapter(&info.id, info.description.as_deref())
    });
    if let Some(best_id) = choose_best_adapter_id(&infos) {
        for info in &mut infos {
            info.recommended = info.id == best_id;
        }
    }
    infos.sort_by(|a, b| {
        b.recommended
            .cmp(&a.recommended)
            .then_with(|| adapter_priority(b).cmp(&adapter_priority(a)))
            .then_with(|| a.label.cmp(&b.label))
    });
    Ok(infos)
}

/// Builds clean OS-specific permission setup guidance (displayed inside an expandable Settings helper).
pub fn build_permission_diagnostic(needs_permission: bool) -> PermissionDiagnostic {
    let exe_path = std::env::current_exe()
        .ok()
        .and_then(|p| p.into_os_string().into_string().ok())
        .unwrap_or_default();
    let appimage_path = std::env::var("APPIMAGE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let has_pkexec = is_pkexec_available();

    build_permission_diagnostic_for_env(
        std::env::consts::OS,
        needs_permission,
        &exe_path,
        appimage_path.as_deref(),
        has_pkexec,
    )
}

// The guide is copied into a shell. Even a literal directory named "$HOME"
// must remain part of the executable path, never a substitution.
fn quote_path(path: &str) -> Option<String> {
    if path.is_empty() || path.chars().any(char::is_control) {
        return None;
    }
    let escaped = path
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('$', "\\$")
        .replace('`', "\\`");
    Some(format!("\"{escaped}\""))
}

pub fn build_permission_diagnostic_for_env(
    os: &str,
    needs_permission: bool,
    exe_path: &str,
    appimage_path: Option<&str>,
    has_pkexec: bool,
) -> PermissionDiagnostic {
    if os == "linux" {
        if let Some(appimage) = appimage_path.map(str::trim).filter(|s| !s.is_empty()) {
            let cmd = std::path::Path::new(exe_path).file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| {
                    let source = quote_path(appimage)?;
                    let target = quote_path(&format!("squashfs-root/usr/bin/{name}"))?;
                    Some(format!("{source} --appimage-extract && sudo setcap cap_net_raw,cap_net_admin=eip {target}"))
                });
            let (summary_es, summary_en) = if has_pkexec {
                (
                    "Los archivos .AppImage son de solo lectura y no admiten setcap directo. Pulsa «Autorizar esta sesión» para conceder acceso solo al lector de red con tu contraseña del sistema, o extrae el AppImage una sola vez con el comando de abajo para hacerlo permanente.",
                    ".AppImage files mount read-only so setcap cannot modify them directly. Click «Authorize this session» to grant access only to the packet reader via your system password prompt, or extract the AppImage once with the command below for permanent setup.",
                )
            } else {
                (
                    "Los archivos .AppImage son de solo lectura y no admiten setcap directo. Extrae el AppImage una sola vez y aplica el permiso al ejecutable extraído con el comando de abajo.",
                    ".AppImage files mount read-only so setcap cannot modify them directly. Extract the AppImage once and grant capability to the extracted binary using the command below.",
                )
            };
            return PermissionDiagnostic {
                os: "linux".to_string(),
                needs_permission,
                title_es: "Permiso de lectura de red en AppImage".to_string(),
                title_en: "AppImage network read permission".to_string(),
                summary_es: summary_es.to_string(),
                summary_en: summary_en.to_string(),
                command_hint: cmd,
                is_appimage: true,
                can_elevate_now: has_pkexec,
                action_url: None,
            };
        }

        let cmd = quote_path(exe_path)
            .map(|path| format!("sudo setcap cap_net_raw,cap_net_admin=eip {path}"));
        let (summary_es, summary_en) = if has_pkexec {
            (
                "Pulsa «Conceder permiso ahora» para guardar acceso de lectura de red de forma permanente con tu contraseña del sistema, o ejecuta este comando en tu terminal.",
                "Click «Grant permission now» to save permanent network read access via your system password prompt, or run this command once in your terminal.",
            )
        } else {
            (
                "Ejecuta este comando una sola vez y reinicia Endurance para detectar la partida automáticamente sin abrir como administrador.",
                "Run this command once and restart Endurance so it can detect your game automatically without running as root.",
            )
        };
        PermissionDiagnostic {
            os: "linux".to_string(),
            needs_permission,
            title_es: "Permiso de lectura de red en Linux".to_string(),
            title_en: "Linux network read permission".to_string(),
            summary_es: summary_es.to_string(),
            summary_en: summary_en.to_string(),
            command_hint: cmd,
            is_appimage: false,
            can_elevate_now: has_pkexec,
            action_url: None,
        }
    } else if os == "windows" {
        PermissionDiagnostic {
            os: "windows".to_string(),
            needs_permission,
            title_es: "Instalar Npcap en Windows".to_string(),
            title_en: "Install Npcap on Windows".to_string(),
            summary_es: "Instala Npcap para detectar combate y botín en vivo. Después, vuelve a activar la detección. El resto de Endurance funciona sin Npcap.".to_string(),
            summary_en: "Install Npcap for live combat and loot tracking, then enable detection again. The rest of Endurance works without Npcap.".to_string(),
            command_hint: Some("https://npcap.com/#download".to_string()),
            is_appimage: false,
            can_elevate_now: false,
            action_url: Some("https://npcap.com/#download".to_string()),
        }
    } else if os == "macos" {
        PermissionDiagnostic {
            os: "macos".to_string(),
            needs_permission,
            title_es: "Activar permiso BPF en macOS".to_string(),
            title_en: "Enable BPF permission on macOS".to_string(),
            summary_es: "Instala ChmodBPF (incluido con Wireshark) o concede acceso de lectura a los dispositivos BPF y reinicia Endurance.".to_string(),
            summary_en: "Install ChmodBPF (included with Wireshark) or grant read permission to BPF devices, then restart Endurance.".to_string(),
            command_hint: Some("sudo chgrp admin /dev/bpf* && sudo chmod g+r /dev/bpf*".to_string()),
            is_appimage: false,
            can_elevate_now: false,
            action_url: None,
        }
    } else {
        PermissionDiagnostic {
            os: os.to_string(),
            needs_permission,
            title_es: "Permiso de red necesario".to_string(),
            title_en: "Network permission required".to_string(),
            summary_es: "Concede permiso de lectura de red a Endurance y reinicia la aplicación."
                .to_string(),
            summary_en: "Grant passive network read permission to Endurance and restart the app."
                .to_string(),
            command_hint: None,
            is_appimage: false,
            can_elevate_now: false,
            action_url: None,
        }
    }
}

fn classify_pcap_error(err: impl std::fmt::Display) -> CaptureSourceError {
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if lower.contains("permission")
        || lower.contains("operation not permitted")
        || lower.contains("eperm")
        || lower.contains("eacces")
        || lower.contains("access is denied")
        || lower.contains("privileges")
        || lower.contains("bpf")
    {
        CaptureSourceError::PermissionDenied(msg)
    } else if lower.contains("no such device") || lower.contains("device is no longer") {
        CaptureSourceError::NoAdapters
    } else if lower.contains("npcap")
        || lower.contains("wpcap")
        || lower.contains("packet.dll")
        || lower.contains("libpcap")
    {
        CaptureSourceError::DriverMissing(msg)
    } else {
        CaptureSourceError::CaptureFailed(msg)
    }
}

fn classify_adapter_kind(name: &str, desc: Option<&str>) -> AdapterKind {
    let n = name.to_ascii_lowercase();
    let d = desc.unwrap_or("").to_ascii_lowercase();
    let combined = format!("{n} {d}");

    if n == "any" {
        return AdapterKind::Any;
    }
    if combined.contains("exitlag")
        || combined.contains("vpn")
        || combined.contains("wireguard")
        || combined.contains("wintun")
        || combined.contains("tap-")
        || combined.contains("tailscale")
        || combined.contains("zerotier")
        || combined.contains("mullvad")
        || combined.contains("proton")
        || combined.contains("nord")
        || combined.contains("warp")
        || combined.contains("cloudflare")
        || n.starts_with("tun")
        || n.starts_with("tap")
        || n.starts_with("wg")
        || n.starts_with("utun")
        || n.starts_with("ppp")
    {
        return AdapterKind::Vpn;
    }
    if combined.contains("wi-fi")
        || combined.contains("wifi")
        || combined.contains("wireless")
        || combined.contains("802.11")
        || n.starts_with("wl")
    {
        return AdapterKind::Wifi;
    }
    if combined.contains("ethernet")
        || combined.contains("gigabit")
        || combined.contains("realtek")
        || combined.contains("intel")
        || n.starts_with("eth")
        || n.starts_with("enp")
        || n.starts_with("eno")
        || n.starts_with("ens")
        || n.starts_with("en0")
    {
        return AdapterKind::Ethernet;
    }
    AdapterKind::Other
}

fn is_virtual_noise_adapter(name: &str, desc: Option<&str>) -> bool {
    let n = name.to_ascii_lowercase();
    let d = desc.unwrap_or("").to_ascii_lowercase();
    n.starts_with("docker")
        || n.starts_with("veth")
        || n.starts_with("br-")
        || n.starts_with("virbr")
        || n.starts_with("vmnet")
        || n.starts_with("vbox")
        || n.starts_with("nflog")
        || n.starts_with("nfqueue")
        || n.starts_with("dbus")
        || n.starts_with("bluetooth")
        || n.starts_with("usbmon")
        || d.contains("miniport")
        || d.contains("virtualbox")
        || d.contains("hyper-v")
}

fn format_adapter_label(name: &str, desc: Option<&str>, kind: AdapterKind) -> String {
    if kind == AdapterKind::Any {
        return "Todas las redes (any)".to_string();
    }
    let clean_desc = desc
        .map(str::trim)
        .filter(|d| !d.is_empty() && !d.eq_ignore_ascii_case(name));
    let prefix = match kind {
        AdapterKind::Ethernet => "Ethernet",
        AdapterKind::Wifi => "Wi-Fi",
        AdapterKind::Vpn => "VPN / Túnel",
        AdapterKind::Any => "Todas",
        AdapterKind::Other => "Red",
    };
    if let Some(d) = clean_desc {
        if d.chars().count() <= 42 {
            return format!("{prefix} · {d}");
        }
    }
    format!("{prefix} ({name})")
}

#[cfg(not(windows))]
fn build_adapter_infos(devices: &[Device]) -> Vec<NetworkAdapterInfo> {
    devices
        .iter()
        .map(|dev| {
            let kind = classify_adapter_kind(&dev.name, dev.desc.as_deref());
            let addresses: Vec<String> = dev
                .addresses
                .iter()
                .filter_map(|a| match a.addr {
                    IpAddr::V4(v4) if !v4.is_unspecified() => Some(v4.to_string()),
                    IpAddr::V6(v6) if !v6.is_unspecified() && !v6.is_loopback() => {
                        Some(v6.to_string())
                    }
                    _ => None,
                })
                .collect();
            let is_loopback = dev.flags.is_loopback() || dev.name == "lo" || dev.name == "lo0";
            let is_up = dev.flags.is_up();
            let is_running = dev.flags.is_running()
                || dev.flags.connection_status == ConnectionStatus::Connected;
            NetworkAdapterInfo {
                id: dev.name.clone(),
                label: format_adapter_label(&dev.name, dev.desc.as_deref(), kind),
                description: dev.desc.clone(),
                addresses,
                kind,
                is_up,
                is_running,
                is_loopback,
                recommended: false,
            }
        })
        .collect()
}

fn adapter_priority(info: &NetworkAdapterInfo) -> i32 {
    if info.is_loopback {
        return -100;
    }
    let mut score = 0;
    if cfg!(target_os = "linux") && info.kind == AdapterKind::Any {
        // On Linux, the `any` pseudo-device captures Wi-Fi, Ethernet, and VPN/ExitLag simultaneously.
        return 500;
    }
    if info.is_up {
        score += 30;
    }
    if info.is_running {
        score += 30;
    }
    let has_ipv4 = info.addresses.iter().any(|a| !a.contains(':'));
    if has_ipv4 {
        score += 40;
    }
    score += match info.kind {
        AdapterKind::Vpn => 35,
        AdapterKind::Ethernet => 25,
        AdapterKind::Wifi => 20,
        AdapterKind::Any => 10,
        AdapterKind::Other => 5,
    };
    score
}

pub fn choose_best_adapter_id(adapters: &[NetworkAdapterInfo]) -> Option<String> {
    adapters
        .iter()
        .filter(|a| !a.is_loopback)
        .max_by_key(|a| adapter_priority(a))
        .map(|a| a.id.clone())
}

/// Extracts `(src_port, dst_port, udp_payload)` from a raw link-layer frame captured by libpcap,
/// strictly verifying Albion Online UDP ports (`5055`, `5056`, `5058`).
pub fn extract_albion_udp_from_frame(datalink: i32, frame: &[u8]) -> Option<(u16, u16, Vec<u8>)> {
    extract_albion_udp_with_server_from_frame(datalink, frame)
        .map(|(src, dst, payload, _)| (src, dst, payload))
}

/// Extracts `(src_port, dst_port, udp_payload, server_hint)` from a raw link-layer frame.
pub fn extract_albion_udp_with_server_from_frame(
    datalink: i32,
    frame: &[u8],
) -> Option<(u16, u16, Vec<u8>, Option<AlbionServer>)> {
    extract(datalink, frame, None)
}

fn extract(
    datalink: i32,
    frame: &[u8],
    pool: Option<(&mut ipv4::Pool, usize, i64)>,
) -> Option<(u16, u16, Vec<u8>, Option<AlbionServer>)> {
    let (ethertype, ip_slice) = match datalink {
        1 => parse_ethernet_payload(frame)?,
        // DLT_NULL uses host byte order, DLT_LOOP uses big-endian.
        0 | 108 => {
            let (family, ip) = frame.split_first_chunk::<4>()?;
            let af = u32::from_be_bytes(*family);
            let family = if datalink == 0 && !matches!(af, 2 | 24 | 28 | 30) {
                u32::from_le_bytes(*family)
            } else {
                af
            };
            let kind = match family {
                2 => 0x0800,
                24 | 28 | 30 => 0x86DD,
                _ => return None,
            };
            (kind, ip)
        }
        // DLT_RAW / DLT_IPV4 / DLT_IPV6 (VPN or TUN).
        12 | 101 | 228 | 229 => match frame.first()? >> 4 {
            4 => (0x0800, frame),
            6 => (0x86DD, frame),
            _ => return None,
        },
        // Linux cooked capture, versions 1 and 2.
        113 => unwrap_vlan_tags(be16(frame, 14)?, frame.get(16..)?)?,
        276 => unwrap_vlan_tags(be16(frame, 0)?, frame.get(20..)?)?,
        _ => return None,
    };
    let assembled;
    let (udp, ipv4_peers) = match ethertype {
        0x0800 if be16(ip_slice, 6)? & 0x3fff != 0 => {
            let (pool, device, now) = pool?;
            assembled = pool.push(device, ip_slice, now)?;
            (
                assembled.as_slice(),
                Some((
                    ip_slice.get(12..16)?.try_into().ok()?,
                    ip_slice.get(16..20)?.try_into().ok()?,
                )),
            )
        }
        0x0800 => {
            let (src_ip, dst_ip, udp) = parse_ipv4_udp_with_addrs(ip_slice)?;
            (udp, Some((src_ip, dst_ip)))
        }
        0x86DD => (parse_ipv6_udp(ip_slice)?, None),
        _ => return None,
    };
    let src = be16(udp, 0)?;
    let dst = be16(udp, 2)?;
    if !ALBION_PHOTON_PORTS.contains(&src) && !ALBION_PHOTON_PORTS.contains(&dst) {
        return None;
    }
    let server_hint = ipv4_peers.and_then(|(src_ip, dst_ip)| {
        if ALBION_PHOTON_PORTS.contains(&src) {
            detect_albion_server_from_ipv4(src_ip)
                .or_else(|| detect_albion_server_from_ipv4(dst_ip))
        } else {
            detect_albion_server_from_ipv4(dst_ip)
                .or_else(|| detect_albion_server_from_ipv4(src_ip))
        }
    });
    let len = usize::from(be16(udp, 4)?);
    Some((src, dst, udp.get(8..len)?.to_vec(), server_hint))
}

fn be16(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_be_bytes(*bytes.get(offset..)?.first_chunk()?))
}

fn parse_ethernet_payload(frame: &[u8]) -> Option<(u16, &[u8])> {
    unwrap_vlan_tags(be16(frame, 12)?, frame.get(14..)?)
}

fn unwrap_vlan_tags(mut kind: u16, mut slice: &[u8]) -> Option<(u16, &[u8])> {
    for _ in 0..2 {
        if !matches!(kind, 0x8100 | 0x88A8 | 0x9100) {
            break;
        }
        kind = be16(slice, 2)?;
        slice = slice.get(4..)?;
    }
    Some((kind, slice))
}

fn parse_ipv4_udp_with_addrs(ip: &[u8]) -> Option<([u8; 4], [u8; 4], &[u8])> {
    let first = ip.first()?;
    let ihl = usize::from(first & 0x0F).checked_mul(4)?;
    // Never forward an incomplete IP fragment as a complete UDP message.
    if first >> 4 != 4 || ihl < 20 || *ip.get(9)? != 17 || be16(ip, 6)? & 0x3fff != 0 {
        return None;
    }
    let src_ip: [u8; 4] = *ip.get(12..16)?.first_chunk()?;
    let dst_ip: [u8; 4] = *ip.get(16..20)?.first_chunk()?;
    let udp = ip.get(ihl..usize::from(be16(ip, 2)?))?;
    Some((src_ip, dst_ip, udp))
}

fn parse_ipv6_udp(ip: &[u8]) -> Option<&[u8]> {
    if ip.first()? >> 4 != 6 {
        return None;
    }
    let mut next = *ip.get(6)?;
    let mut body = ip.get(40..)?.get(..usize::from(be16(ip, 4)?))?;
    for _ in 0..=4 {
        let header_len = match next {
            17 => return Some(body),
            // Hop-by-hop, routing and destination options.
            0 | 43 | 60 => usize::from(*body.get(1)?).checked_add(1)?.checked_mul(8)?,
            44 if be16(body, 2)? == 0 => 8,
            _ => return None,
        };
        next = *body.first()?;
        body = body.get(header_len..)?;
    }
    None
}

#[cfg(test)]
mod interface_tests {
    use super::*;

    fn adapter(id: &str, kind: AdapterKind) -> NetworkAdapterInfo {
        NetworkAdapterInfo {
            id: id.into(), label: id.into(), kind, description: None,
            addresses: vec!["10.1.1.1".into()], is_up: true, is_running: true,
            is_loopback: false, recommended: false,
        }
    }

    #[test]
    fn auto_observes_multiple_interfaces_without_duplicate_packets_or_overriding_explicit_selection() {
        let rows = vec![adapter("eth0", AdapterKind::Ethernet), adapter("wlan0", AdapterKind::Wifi),
            adapter("wg0", AdapterKind::Vpn)];
        assert_eq!(capture_candidates(rows.clone(), None).unwrap().len(), 3);
        assert!(matches!(capture_candidates(rows.clone(), Some("offline")), Err(CaptureSourceError::AdapterNotFound(_))));
        let pinned = capture_candidates(rows, Some("wlan0")).unwrap();
        assert_eq!(pinned.len(), 1);
        assert_eq!(pinned[0].id, "wlan0");
        let mut selection = InterfaceSelection::default();
        assert!(selection.accepts(1, 123));
        assert!(!selection.accepts(2, 124));
        assert!(selection.accepts(1, 150));
        assert!(!selection.accepts(0, 3_151));
        assert!(selection.accepts(0, 20_150));
        assert!(!selection.accepts(1, 20_151));
    }

    #[test]
    fn suspension_and_clock_jumps_reopen_handles_but_normal_idle_polling_does_not() {
        assert!(!poll_interrupted(100, 125));
        assert!(!poll_interrupted(100, 5_100));
        assert!(poll_interrupted(100, 3_600_100));
        assert!(poll_interrupted(30_000, 10));
    }
}

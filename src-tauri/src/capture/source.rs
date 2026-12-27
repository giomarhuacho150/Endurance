use std::collections::VecDeque;
use std::net::IpAddr;

use chrono::Utc;
use pcap::{Active, Capture, ConnectionStatus, Device, Linktype};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Strict Albion Online Photon UDP ports (100% passive listening only).
pub const ALBION_PHOTON_PORTS: [u16; 3] = [5055, 5056, 5058];

/// Kernel BPF filter restricting capture exclusively to Albion UDP ports.
pub const ALBION_BPF_FILTER: &str = "udp and (port 5055 or port 5056 or port 5058)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawUdpDatagram {
    pub src_port: u16,
    pub dst_port: u16,
    pub payload: Vec<u8>,
    pub timestamp_ms: i64,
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
    #[error("No se encontró el adaptador seleccionado ({0})")]
    AdapterNotFound(String),
    #[error("No se pudo iniciar la lectura de red: {0}")]
    CaptureFailed(String),
}

/// Abstract passive UDP packet source so unit tests can inject deterministic fixtures
/// without root privileges or live network access.
pub trait PacketSource: Send {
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
    adapter_id: String,
    adapter_label: String,
    datalink: Linktype,
    capture: Capture<Active>,
}

#[cfg(target_os = "windows")]
mod windows_wpcap {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::Mutex;

    use super::CaptureSourceError;

    static WPCAP_LOADED: Mutex<bool> = Mutex::new(false);

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut std::ffi::c_void;
        fn SetDllDirectoryW(lp_path_name: *const u16) -> i32;
    }

    fn to_wide_null(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Safely probes `wpcap.dll` via `LoadLibraryW` (also checking `%SystemRoot%\System32\Npcap`)
    /// BEFORE any delay-loaded `pcap` function is called, preventing fatal startup or SEH crashes
    /// on Windows PCs without Npcap installed.
    pub fn ensure_available() -> Result<(), CaptureSourceError> {
        {
            let loaded = WPCAP_LOADED
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            if *loaded {
                return Ok(());
            }
        }

        let dll_wide = to_wide_null(OsStr::new("wpcap.dll"));
        // SAFETY: `dll_wide` is a valid NUL-terminated UTF-16 string.
        let mut handle = unsafe { LoadLibraryW(dll_wide.as_ptr()) };

        if handle.is_null() {
            let sys_root = std::env::var_os("SystemRoot")
                .unwrap_or_else(|| std::ffi::OsString::from(r"C:\Windows"));
            let npcap_dir = std::path::PathBuf::from(sys_root)
                .join("System32")
                .join("Npcap");
            if npcap_dir.is_dir() {
                let dir_wide = to_wide_null(npcap_dir.as_os_str());
                // SAFETY: `dir_wide` and `dll_wide` are valid NUL-terminated UTF-16 strings.
                unsafe {
                    let _ = SetDllDirectoryW(dir_wide.as_ptr());
                    handle = LoadLibraryW(dll_wide.as_ptr());
                }
            }
        }

        if handle.is_null() {
            return Err(CaptureSourceError::DriverMissing(
                "wpcap.dll no encontrado (Npcap no está instalado)".to_string(),
            ));
        }

        let mut loaded = WPCAP_LOADED
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *loaded = true;
        Ok(())
    }
}

/// Ensures OS-level packet capture runtime dependencies are loadable before invoking `pcap`.
pub fn ensure_pcap_runtime_available() -> Result<(), CaptureSourceError> {
    #[cfg(target_os = "windows")]
    {
        windows_wpcap::ensure_available()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

/// Returns `true` when Pandora is running inside a read-only Linux `.AppImage` mount.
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

impl PcapPacketSource {
    pub fn open(preferred_adapter_id: Option<&str>) -> Result<Self, CaptureSourceError> {
        ensure_pcap_runtime_available()?;
        let devices = Device::list().map_err(classify_pcap_error)?;
        if devices.is_empty() {
            return Err(CaptureSourceError::NoAdapters);
        }

        let infos = build_adapter_infos(&devices);
        let selected_id = match preferred_adapter_id
            .map(str::trim)
            .filter(|id| !id.is_empty() && !id.eq_ignore_ascii_case("auto"))
        {
            Some(wanted) => {
                if infos.iter().any(|info| info.id == wanted) {
                    wanted.to_string()
                } else {
                    return Err(CaptureSourceError::AdapterNotFound(wanted.to_string()));
                }
            }
            None => choose_best_adapter_id(&infos).ok_or(CaptureSourceError::NoAdapters)?,
        };

        let device = devices
            .into_iter()
            .find(|d| d.name == selected_id)
            .ok_or_else(|| CaptureSourceError::AdapterNotFound(selected_id.clone()))?;

        let label = infos
            .iter()
            .find(|info| info.id == selected_id)
            .map(|info| info.label.clone())
            .unwrap_or_else(|| selected_id.clone());

        let mut capture = Capture::from_device(device)
            .map_err(classify_pcap_error)?
            .promisc(false)
            .snaplen(262_144)
            .timeout(200)
            .immediate_mode(true)
            .open()
            .map_err(classify_pcap_error)?;

        capture
            .filter(ALBION_BPF_FILTER, true)
            .map_err(classify_pcap_error)?;

        let datalink = capture.get_datalink();
        Ok(Self {
            adapter_id: selected_id,
            adapter_label: label,
            datalink,
            capture,
        })
    }

    pub fn datalink_id(&self) -> i32 {
        self.datalink.0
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
    fn adapter_id(&self) -> &str {
        &self.adapter_id
    }

    fn adapter_label(&self) -> &str {
        &self.adapter_label
    }

    fn next_datagram(&mut self) -> Result<Option<RawUdpDatagram>, CaptureSourceError> {
        match self.capture.next_packet() {
            Ok(packet) => {
                #[allow(clippy::unnecessary_cast)]
                let ts_sec = packet.header.ts.tv_sec as i64;
                #[allow(clippy::unnecessary_cast)]
                let ts_usec = packet.header.ts.tv_usec as i64;
                let ts_ms = ts_sec
                    .saturating_mul(1000)
                    .saturating_add(ts_usec / 1000);
                let ts = if ts_ms > 0 {
                    ts_ms
                } else {
                    Utc::now().timestamp_millis()
                };
                if let Some((src_port, dst_port, payload)) =
                    extract_albion_udp_from_frame(self.datalink.0, packet.data)
                {
                    return Ok(Some(RawUdpDatagram {
                        src_port,
                        dst_port,
                        payload,
                        timestamp_ms: ts,
                    }));
                }
                Ok(None)
            }
            Err(pcap::Error::TimeoutExpired) => Ok(None),
            Err(err) => Err(classify_pcap_error(err)),
        }
    }
}

/// Lists available network adapters (Ethernet, Wi-Fi, VPN/ExitLag, or `any` on Linux)
/// without ever panicking if OS drivers or permissions are missing.
pub fn list_network_adapters() -> Result<Vec<NetworkAdapterInfo>, CaptureSourceError> {
    ensure_pcap_runtime_available()?;
    let devices = Device::list().map_err(classify_pcap_error)?;
    Ok(build_adapter_infos(&devices))
}

/// Builds clean OS-specific permission setup guidance (displayed inside an expandable Settings helper).
pub fn build_permission_diagnostic(needs_permission: bool) -> PermissionDiagnostic {
    let exe_path = std::env::current_exe()
        .ok()
        .map(|p| p.display().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/path/to/pandora".to_string());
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

pub fn build_permission_diagnostic_for_env(
    os: &str,
    needs_permission: bool,
    exe_path: &str,
    appimage_path: Option<&str>,
    has_pkexec: bool,
) -> PermissionDiagnostic {
    if os == "linux" {
        if let Some(appimage) = appimage_path.map(str::trim).filter(|s| !s.is_empty()) {
            let cmd = format!(
                "\"{appimage}\" --appimage-extract && sudo setcap cap_net_raw,cap_net_admin=eip squashfs-root/usr/bin/pandora"
            );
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
                command_hint: Some(cmd),
                is_appimage: true,
                can_elevate_now: has_pkexec,
                action_url: None,
            };
        }

        let cmd = format!("sudo setcap cap_net_raw,cap_net_admin=eip \"{exe_path}\"");
        let (summary_es, summary_en) = if has_pkexec {
            (
                "Pulsa «Conceder permiso ahora» para guardar acceso de lectura de red de forma permanente con tu contraseña del sistema, o ejecuta este comando en tu terminal.",
                "Click «Grant permission now» to save permanent network read access via your system password prompt, or run this command once in your terminal.",
            )
        } else {
            (
                "Ejecuta este comando una sola vez y reinicia Pandora para detectar la partida automáticamente sin abrir como administrador.",
                "Run this command once and restart Pandora so it can detect your game automatically without running as root.",
            )
        };
        PermissionDiagnostic {
            os: "linux".to_string(),
            needs_permission,
            title_es: "Permiso de lectura de red en Linux".to_string(),
            title_en: "Linux network read permission".to_string(),
            summary_es: summary_es.to_string(),
            summary_en: summary_en.to_string(),
            command_hint: Some(cmd),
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
            summary_es: "Para activar la detección en vivo en Windows necesitas Npcap (controlador gratuito de solo lectura). Descárgalo desde npcap.com, marca «Install Npcap in WinPcap API-compatible Mode» y reinicia Pandora.".to_string(),
            summary_en: "Live detection on Windows requires Npcap (free read-only capture driver). Download it from npcap.com, enable «Install Npcap in WinPcap API-compatible Mode», and restart Pandora.".to_string(),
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
            summary_es: "Instala ChmodBPF (incluido con Wireshark) o concede acceso de lectura a los dispositivos BPF y reinicia Pandora.".to_string(),
            summary_en: "Install ChmodBPF (included with Wireshark) or grant read permission to BPF devices, then restart Pandora.".to_string(),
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
            summary_es: "Concede permiso de lectura de red a Pandora y reinicia la aplicación.".to_string(),
            summary_en: "Grant passive network read permission to Pandora and restart the app.".to_string(),
            command_hint: None,
            is_appimage: false,
            can_elevate_now: false,
            action_url: None,
        }
    }
}

fn classify_pcap_error(err: pcap::Error) -> CaptureSourceError {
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
    } else if lower.contains("npcap")
        || lower.contains("wpcap")
        || lower.contains("packet.dll")
        || lower.contains("libpcap")
        || lower.contains("no such device")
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
        if d.len() <= 42 {
            return format!("{prefix} · {d}");
        }
    }
    format!("{prefix} ({name})")
}

fn build_adapter_infos(devices: &[Device]) -> Vec<NetworkAdapterInfo> {
    let mut infos: Vec<NetworkAdapterInfo> = devices
        .iter()
        .filter(|dev| !is_virtual_noise_adapter(&dev.name, dev.desc.as_deref()))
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
        .filter(|info| !info.is_loopback)
        .collect();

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

    infos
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
    let (ethertype, ip_slice) = match datalink {
        // DLT_EN10MB (Ethernet)
        1 => parse_ethernet_payload(frame)?,
        // DLT_NULL (BSD/macOS loopback, 4-byte host-endian AF)
        0 => {
            if frame.len() < 4 {
                return None;
            }
            let af_le = u32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]);
            let af_be = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]);
            let et = if af_le == 2 || af_be == 2 {
                0x0800
            } else if matches!(af_le, 24 | 28 | 30) || matches!(af_be, 24 | 28 | 30) {
                0x86DD
            } else {
                return None;
            };
            (et, &frame[4..])
        }
        // DLT_LOOP (OpenBSD loopback, 4-byte big-endian AF)
        108 => {
            if frame.len() < 4 {
                return None;
            }
            let af = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]);
            let et = match af {
                2 => 0x0800,
                24 | 28 | 30 => 0x86DD,
                _ => return None,
            };
            (et, &frame[4..])
        }
        // DLT_RAW (101 or 12) / DLT_IPV4 (228) / DLT_IPV6 (229) — VPN / TUN adapters
        12 | 101 | 228 | 229 => {
            let first = *frame.first()?;
            match first >> 4 {
                4 => (0x0800, frame),
                6 => (0x86DD, frame),
                _ => return None,
            }
        }
        // DLT_LINUX_SLL (Linux cooked v1, used by `any`)
        113 => {
            if frame.len() < 16 {
                return None;
            }
            let et = u16::from_be_bytes([frame[14], frame[15]]);
            unwrap_vlan_tags(et, &frame[16..])?
        }
        // DLT_LINUX_SLL2 (Linux cooked v2, modern `any`)
        276 => {
            if frame.len() < 20 {
                return None;
            }
            let et = u16::from_be_bytes([frame[0], frame[1]]);
            unwrap_vlan_tags(et, &frame[20..])?
        }
        _ => return None,
    };

    let udp_slice = match ethertype {
        0x0800 => parse_ipv4_udp(ip_slice)?,
        0x86DD => parse_ipv6_udp(ip_slice)?,
        _ => return None,
    };

    if udp_slice.len() < 8 {
        return None;
    }
    let src_port = u16::from_be_bytes([udp_slice[0], udp_slice[1]]);
    let dst_port = u16::from_be_bytes([udp_slice[2], udp_slice[3]]);
    if !ALBION_PHOTON_PORTS.contains(&src_port) && !ALBION_PHOTON_PORTS.contains(&dst_port) {
        return None;
    }

    let udp_len = usize::from(u16::from_be_bytes([udp_slice[4], udp_slice[5]]));
    if udp_len < 8 {
        return None;
    }
    Some((src_port, dst_port, udp_slice.get(8..udp_len)?.to_vec()))
}

fn parse_ethernet_payload(frame: &[u8]) -> Option<(u16, &[u8])> {
    if frame.len() < 14 {
        return None;
    }
    let ethertype = u16::from_be_bytes([frame[12], frame[13]]);
    unwrap_vlan_tags(ethertype, &frame[14..])
}

fn unwrap_vlan_tags(mut ethertype: u16, mut slice: &[u8]) -> Option<(u16, &[u8])> {
    // Unwrap up to 2 stacked 802.1Q / 802.1ad VLAN tags across Ethernet and Linux SLL/SLL2.
    for _ in 0..2 {
        if matches!(ethertype, 0x8100 | 0x88A8 | 0x9100) {
            if slice.len() < 4 {
                return None;
            }
            ethertype = u16::from_be_bytes([slice[2], slice[3]]);
            slice = &slice[4..];
        } else {
            break;
        }
    }
    Some((ethertype, slice))
}

fn parse_ipv4_udp(ip: &[u8]) -> Option<&[u8]> {
    if ip.len() < 20 {
        return None;
    }
    if (ip[0] >> 4) != 4 {
        return None;
    }
    let ihl = usize::from(ip[0] & 0x0F) * 4;
    if ihl < 20 || ip.len() < ihl {
        return None;
    }
    if ip[9] != 17 {
        return None;
    }
    let total_len = usize::from(u16::from_be_bytes([ip[2], ip[3]]));
    // No IP reassembly here. Never forward a fragment as a complete UDP message.
    if u16::from_be_bytes([ip[6], ip[7]]) & 0x3fff != 0 {
        return None;
    }
    ip.get(ihl..total_len)
}

fn parse_ipv6_udp(ip: &[u8]) -> Option<&[u8]> {
    if ip.len() < 40 || (ip[0] >> 4) != 6 {
        return None;
    }
    let payload_len = usize::from(u16::from_be_bytes([ip[4], ip[5]]));
    let end = 40 + payload_len;
    ip.get(..end)?;
    let mut next_hdr = ip[6];
    let mut offset = 40usize;
    for _ in 0..=4 {
        match next_hdr {
            17 => return Some(&ip[offset..end]),
            // Hop-by-Hop (0), Routing (43), Destination Options (60)
            0 | 43 | 60 => {
                if offset + 2 > end {
                    return None;
                }
                next_hdr = ip[offset];
                let ext_len = (usize::from(ip[offset + 1]) + 1) * 8;
                offset = offset.checked_add(ext_len)?;
                if offset > end {
                    return None;
                }
            }
            // Fragment header (44)
            44 => {
                if offset + 8 > end || ip[offset + 2..offset + 4] != [0, 0] {
                    return None;
                }
                next_hdr = ip[offset];
                offset += 8;
            }
            _ => return None,
        }
    }
    None
}

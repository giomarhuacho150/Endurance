#[cfg(target_os = "linux")]
use std::io::BufReader;
use std::io::{self, BufWriter, Read, Write};
#[cfg(target_os = "linux")]
use std::process::{Child, ChildStdout, Command, Stdio};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use crate::capture::source::{CaptureSourceError, PacketSource, PcapPacketSource, RawUdpDatagram};
use crate::core::config::AlbionServer;

pub const HELPER_MAGIC: &[u8; 4] = b"PND1";
pub const FRAME_HEARTBEAT: u8 = 0x00;
pub const FRAME_DATAGRAM: u8 = 0x01;
pub const FRAME_DATAGRAM_WITH_SERVER: u8 = 0x02;
pub const FRAME_ERROR: u8 = 0xFF;
const MAX_FRAME_PAYLOAD_LEN: usize = 262_144;
const MAX_MESSAGE_LEN: usize = 4_096;

fn encode_server_tag(server: Option<AlbionServer>) -> u8 {
    match server {
        None => 0,
        Some(AlbionServer::Americas) => 1,
        Some(AlbionServer::Europe) => 2,
        Some(AlbionServer::Asia) => 3,
    }
}

fn decode_server_tag(tag: u8) -> Option<AlbionServer> {
    match tag {
        1 => Some(AlbionServer::Americas),
        2 => Some(AlbionServer::Europe),
        3 => Some(AlbionServer::Asia),
        _ => None,
    }
}

/// Encodes a single `RawUdpDatagram` frame for the capture helper stdout pipe.
pub fn encode_datagram_frame(dgram: &RawUdpDatagram, out: &mut impl Write) -> io::Result<()> {
    let payload_len = dgram.payload.len();
    if payload_len > MAX_FRAME_PAYLOAD_LEN {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Oversized UDP frame"));
    }
    if dgram.server_hint.is_some() {
        out.write_all(&[FRAME_DATAGRAM_WITH_SERVER, encode_server_tag(dgram.server_hint)])?;
    } else {
        out.write_all(&[FRAME_DATAGRAM])?;
    }
    out.write_all(&dgram.src_port.to_le_bytes())?;
    out.write_all(&dgram.dst_port.to_le_bytes())?;
    out.write_all(&dgram.timestamp_ms.to_le_bytes())?;
    out.write_all(&(payload_len as u32).to_le_bytes())?;
    out.write_all(&dgram.payload)?;
    out.flush()
}

pub fn encode_heartbeat_frame(out: &mut impl Write) -> io::Result<()> {
    out.write_all(&[FRAME_HEARTBEAT])?;
    out.flush()
}

fn write_message(msg: &str, tag: u8, out: &mut impl Write) -> io::Result<()> {
    let len = msg.floor_char_boundary(MAX_MESSAGE_LEN);
    let bytes = msg.as_bytes().get(..len).ok_or(io::ErrorKind::InvalidInput)?;
    out.write_all(&[tag])?;
    out.write_all(&(len as u32).to_le_bytes())?;
    out.write_all(bytes)?;
    out.flush()
}

pub fn encode_error_frame(msg: &str, out: &mut impl Write) -> io::Result<()> {
    write_message(msg, FRAME_ERROR, out)
}

pub fn encode_handshake_ok(adapter_id: &str, adapter_label: &str, out: &mut impl Write) -> io::Result<()> {
    out.write_all(HELPER_MAGIC)?;
    write_message(&format!("{adapter_id}\n{adapter_label}"), 0, out)
}

pub fn encode_handshake_err(msg: &str, out: &mut impl Write) -> io::Result<()> {
    out.write_all(HELPER_MAGIC)?;
    write_message(msg, FRAME_ERROR, out)
}

/// Decodes a single helper frame from `reader`.
/// Returns `Ok(Some(datagram))` on datagram, `Ok(None)` on heartbeat,
/// or `Err(...)` on EOF, error frame or malformed stream.
pub fn decode_next_frame(reader: &mut impl Read) -> Result<Option<RawUdpDatagram>, CaptureSourceError> {
    let mut tag = [0u8; 1];
    match reader.read_exact(&mut tag) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => {
            return Err(CaptureSourceError::CaptureFailed(
                "El lector de red se detuvo inesperadamente".to_string(),
            ));
        }
        Err(e) => return Err(CaptureSourceError::CaptureFailed(e.to_string())),
    }

    match tag[0] {
        FRAME_HEARTBEAT => Ok(None),
        FRAME_DATAGRAM | FRAME_DATAGRAM_WITH_SERVER => {
            let server_hint = if tag[0] == FRAME_DATAGRAM_WITH_SERVER {
                let mut srv = [0u8; 1];
                reader
                    .read_exact(&mut srv)
                    .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
                decode_server_tag(srv[0])
            } else {
                None
            };
            let mut hdr = [0u8; 16];
            reader
                .read_exact(&mut hdr)
                .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
            let src_port = u16::from_le_bytes([hdr[0], hdr[1]]);
            let dst_port = u16::from_le_bytes([hdr[2], hdr[3]]);
            let timestamp_ms = i64::from_le_bytes([
                hdr[4], hdr[5], hdr[6], hdr[7], hdr[8], hdr[9], hdr[10], hdr[11],
            ]);
            let len = u32::from_le_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]) as usize;
            if len > MAX_FRAME_PAYLOAD_LEN {
                return Err(CaptureSourceError::CaptureFailed(
                    "Paquete excede tamaño máximo permitido".to_string(),
                ));
            }
            let mut payload = vec![0u8; len];
            reader
                .read_exact(&mut payload)
                .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
            Ok(Some(RawUdpDatagram {
                src_port,
                dst_port,
                payload,
                timestamp_ms,
                server_hint,
            }))
        }
        FRAME_ERROR => {
            let mut len_buf = [0u8; 4];
            reader
                .read_exact(&mut len_buf)
                .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
            let len = (u32::from_le_bytes(len_buf) as usize).min(MAX_MESSAGE_LEN);
            let mut msg_buf = vec![0u8; len];
            reader
                .read_exact(&mut msg_buf)
                .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
            let msg = String::from_utf8_lossy(&msg_buf).into_owned();
            if msg.to_ascii_lowercase().contains("permis")
                || msg.to_ascii_lowercase().contains("denied")
                || msg.to_ascii_lowercase().contains("eperm")
            {
                Err(CaptureSourceError::PermissionDenied(msg))
            } else {
                Err(CaptureSourceError::CaptureFailed(msg))
            }
        }
        _ => Err(CaptureSourceError::CaptureFailed(
            "Trama desconocida del lector de red".to_string(),
        )),
    }
}

/// Runs the strictly passive, headless `--capture-helper` subprocess mode.
/// Invoked from `main.rs` BEFORE GTK/WebKit/Tauri initializes.
/// Exits automatically when stdin closes (parent exit) or stdout pipe breaks.
pub fn run_capture_helper_cli() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.iter().any(|a| a == "--check") {
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "PND1_HELPER_OK");
        return ExitCode::SUCCESS;
    }
    let mut args = args.into_iter();
    let adapter = args.find(|flag| flag == "--adapter")
        .and_then(|_| args.next()?.into_string().ok())
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("auto"));

    // Watch stdin for EOF so the helper terminates cleanly whenever Endurance closes.
    let stop_flag = Arc::new(AtomicBool::new(false));
    let watchdog_stop = Arc::clone(&stop_flag);
    let _ = std::thread::Builder::new()
        .name("endurance-helper-stdin-watchdog".to_string())
        .spawn(move || {
            let mut stdin = io::stdin().lock();
            let mut sink = [0u8; 64];
            loop {
                match stdin.read(&mut sink) {
                    Ok(0) | Err(_) => {
                        watchdog_stop.store(true, Ordering::Relaxed);
                        break;
                    }
                    Ok(_) => {}
                }
            }
        });

    let mut stdout = BufWriter::with_capacity(64 * 1024, io::stdout().lock());
    let mut source = match PcapPacketSource::open(adapter.as_deref()) {
        Ok(src) => src,
        Err(err) => {
            let _ = encode_handshake_err(&err.to_string(), &mut stdout);
            return ExitCode::from(2);
        }
    };

    if encode_handshake_ok(source.adapter_id(), source.adapter_label(), &mut stdout).is_err() {
        return ExitCode::SUCCESS;
    }

    while !stop_flag.load(Ordering::Relaxed) {
        match source.next_datagram() {
            Ok(Some(dgram)) => {
                if encode_datagram_frame(&dgram, &mut stdout).is_err() {
                    break;
                }
            }
            Ok(None) => {
                if encode_heartbeat_frame(&mut stdout).is_err() {
                    break;
                }
            }
            Err(mut err) => {
                // Keep the existing, explicitly authorized helper alive on resume.
                // Heartbeats let the parent expire the old decoder and roster.
                drop(source);
                loop {
                    if matches!(err, CaptureSourceError::PermissionDenied(_) | CaptureSourceError::DriverMissing(_)) {
                        let _ = encode_error_frame(&err.to_string(), &mut stdout);
                        return ExitCode::from(3);
                    }
                    if stop_flag.load(Ordering::Acquire) || encode_heartbeat_frame(&mut stdout).is_err() {
                        return ExitCode::SUCCESS;
                    }
                    match PcapPacketSource::open(adapter.as_deref()) {
                        Ok(opened) => {
                            source = opened;
                            break;
                        }
                        Err(failure) => err = failure,
                    }
                    for _ in 0..20 {
                        if stop_flag.load(Ordering::Acquire) {
                            return ExitCode::SUCCESS;
                        }
                        std::thread::park_timeout(std::time::Duration::from_millis(100));
                    }
                }
            }
        }
    }

    ExitCode::SUCCESS
}

/// Parent-side `PacketSource` reading Albion UDP datagrams streamed from a `--capture-helper`
/// child process (either an unprivileged post-`setcap` child or a user-authorized `pkexec`
/// AppImage helper on Linux).
#[cfg(target_os = "linux")]
pub struct HelperPacketSource {
    adapter_id: String,
    adapter_label: String,
    child: Child,
    stdout: BufReader<ChildStdout>,
}

#[cfg(target_os = "linux")]
impl HelperPacketSource {
    /// Spawns `<current_exe> --capture-helper` without elevation (used right after `setcap`
    /// succeeds so the newly granted file capability takes effect immediately without restarting).
    #[cfg(target_os = "linux")]
    pub fn spawn_local(preferred_adapter: Option<&str>) -> Result<Self, CaptureSourceError> {
        let exe = std::env::current_exe()
            .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
        let mut cmd = Command::new(exe);
        cmd.arg("--capture-helper");
        if let Some(ad) = preferred_adapter
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        {
            cmd.arg("--adapter").arg(ad);
        }
        Self::spawn_command(cmd, false)
    }

    /// Temporary authorization for the standalone diagnostic. Only the binary
    /// framing helper runs elevated, never the decoder, database or UI.
    pub fn spawn_pkexec_native(adapter: Option<&str>) -> Result<Self, CaptureSourceError> {
        let exe = std::env::current_exe()
            .map_err(|e| CaptureSourceError::CaptureFailed(e.to_string()))?;
        let mut cmd = Command::new("pkexec");
        cmd.arg(exe).arg("--capture-helper");
        if let Some(adapter) = adapter {
            cmd.arg("--adapter").arg(adapter);
        }
        Self::spawn_command(cmd, true)
    }

    /// Spawns `pkexec env APPIMAGE_EXTRACT_AND_RUN=1 <APPIMAGE> --capture-helper` for read-only
    /// Linux `.AppImage` mounts ONLY when explicitly requested by the user.
    #[cfg(target_os = "linux")]
    pub fn spawn_pkexec_appimage(
        preferred_adapter: Option<&str>,
    ) -> Result<Self, CaptureSourceError> {
        let appimage = std::env::var("APPIMAGE")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                CaptureSourceError::CaptureFailed(
                    "No se encontró la ruta del archivo AppImage".to_string(),
                )
            })?;
        let mut cmd = Command::new("pkexec");
        cmd.arg("env")
            .arg("APPIMAGE_EXTRACT_AND_RUN=1")
            .arg(appimage)
            .arg("--capture-helper");
        if let Some(ad) = preferred_adapter
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        {
            cmd.arg("--adapter").arg(ad);
        }
        Self::spawn_command(cmd, true)
    }

    #[cfg(target_os = "linux")]
    fn spawn_command(mut cmd: Command, via_pkexec: bool) -> Result<Self, CaptureSourceError> {
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().map_err(|e| {
            if via_pkexec {
                CaptureSourceError::PermissionDenied(format!(
                    "No se pudo abrir la ventana de autorización del sistema ({e})"
                ))
            } else {
                CaptureSourceError::CaptureFailed(e.to_string())
            }
        })?;

        let raw_stdout = child.stdout.take().ok_or_else(|| {
            let _ = child.kill();
            let _ = child.wait();
            CaptureSourceError::CaptureFailed("No se pudo leer el canal del lector de red".to_string())
        })?;
        let mut stdout = BufReader::with_capacity(64 * 1024, raw_stdout);

        // Read handshake header `PND1` + status byte + u32 len + payload
        let mut magic = [0u8; 4];
        if let Err(err) = stdout.read_exact(&mut magic) {
            let status_code = child.wait().ok().and_then(|s| s.code());
            let _ = child.kill();
            let _ = child.wait();
            if via_pkexec && matches!(status_code, Some(126) | Some(127)) {
                return Err(CaptureSourceError::PermissionDenied(
                    "Autorización cancelada por el usuario".to_string(),
                ));
            }
            return Err(CaptureSourceError::PermissionDenied(format!(
                "No se pudo iniciar el lector de red ({err})"
            )));
        }

        if &magic != HELPER_MAGIC {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CaptureSourceError::CaptureFailed(
                "Respuesta inesperada del lector de red".to_string(),
            ));
        }

        let mut status_and_len = [0u8; 5];
        if stdout.read_exact(&mut status_and_len).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CaptureSourceError::CaptureFailed(
                "Error leyendo estado inicial del lector de red".to_string(),
            ));
        }
        let status = status_and_len[0];
        let len = (u32::from_le_bytes([
            status_and_len[1],
            status_and_len[2],
            status_and_len[3],
            status_and_len[4],
        ]) as usize)
            .min(MAX_MESSAGE_LEN);
        let mut msg_buf = vec![0u8; len];
        if stdout.read_exact(&mut msg_buf).is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CaptureSourceError::CaptureFailed(
                "Error leyendo cabecera del lector de red".to_string(),
            ));
        }
        let msg = String::from_utf8_lossy(&msg_buf).into_owned();

        if status != 0x00 {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CaptureSourceError::PermissionDenied(msg));
        }

        let (adapter_id, adapter_label) = msg
            .split_once('\n')
            .map(|(id, lbl)| (id.to_string(), lbl.to_string()))
            .unwrap_or_else(|| ("any".to_string(), msg));

        Ok(Self {
            adapter_id,
            adapter_label,
            child,
            stdout,
        })
    }
}

#[cfg(target_os = "linux")]
impl PacketSource for HelperPacketSource {
    fn stop_hook(&mut self) -> Option<super::source::StopHook> {
        // EOF wakes the helper watchdog even when the parent is reading stdout.
        let stdin = self.child.stdin.take()?;
        Some(Box::new(move || drop(stdin)))
    }

    fn adapter_id(&self) -> &str {
        &self.adapter_id
    }

    fn adapter_label(&self) -> &str {
        &self.adapter_label
    }

    fn next_datagram(&mut self) -> Result<Option<RawUdpDatagram>, CaptureSourceError> {
        decode_next_frame(&mut self.stdout)
    }
}

#[cfg(target_os = "linux")]
impl Drop for HelperPacketSource {
    fn drop(&mut self) {
        // Closing stdin notifies the helper watchdog to stop cleanly before kill fallback.
        drop(self.child.stdin.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// On native (non-AppImage) Linux installations, invokes `pkexec setcap` once so Endurance
/// gains permanent passive `cap_net_raw` without ever running as root.
#[cfg(target_os = "linux")]
pub fn grant_linux_native_setcap() -> Result<(), String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("No se pudo ubicar el ejecutable de Endurance ({e})"))?;
    let setcap_bin = if std::path::Path::new("/usr/bin/setcap").exists() {
        "/usr/bin/setcap"
    } else if std::path::Path::new("/sbin/setcap").exists() {
        "/sbin/setcap"
    } else {
        "setcap"
    };

    let output = Command::new("pkexec")
        .arg(setcap_bin)
        .arg("cap_net_raw,cap_net_admin=eip")
        .arg(&exe)
        .output()
        .map_err(|e| format!("No se pudo abrir la autorización del sistema ({e})"))?;

    if output.status.success() {
        return Ok(());
    }

    match output.status.code() {
        Some(126) | Some(127) => Err("Autorización cancelada.".to_string()),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if stderr.is_empty() {
                Err("No se pudo aplicar el permiso de red.".to_string())
            } else {
                Err(format!("No se pudo aplicar el permiso de red ({stderr})"))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn helper_frame_codec_roundtrips_datagrams_heartbeats_and_errors() {
        let mut buf = Vec::new();
        let sample = RawUdpDatagram {
            src_port: 5056,
            dst_port: 54321,
            payload: vec![0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02],
            timestamp_ms: 1_750_000_123_456,
            server_hint: None,
        };
        let eu_sample = RawUdpDatagram {
            src_port: 5056,
            dst_port: 54321,
            payload: vec![0xCA, 0xFE],
            timestamp_ms: 1_750_000_123_999,
            server_hint: Some(AlbionServer::Europe),
        };
        encode_heartbeat_frame(&mut buf).expect("heartbeat");
        encode_datagram_frame(&sample, &mut buf).expect("datagram");
        encode_datagram_frame(&eu_sample, &mut buf).expect("eu datagram");
        encode_error_frame("Operation not permitted (EPERM)", &mut buf).expect("error");

        let mut cursor = Cursor::new(buf);
        assert!(decode_next_frame(&mut cursor).expect("decode hb").is_none());
        let decoded = decode_next_frame(&mut cursor)
            .expect("decode dgram")
            .expect("some dgram");
        assert_eq!(decoded, sample);
        let decoded_eu = decode_next_frame(&mut cursor)
            .expect("decode eu dgram")
            .expect("some eu dgram");
        assert_eq!(decoded_eu, eu_sample);
        let err = decode_next_frame(&mut cursor).expect_err("decode err");
        assert!(matches!(err, CaptureSourceError::PermissionDenied(_)));
    }

    #[test]
    fn helper_frame_codec_rejects_oversized_and_truncated_frames_without_panicking() {
        let bad_tag = vec![0x99];
        assert!(decode_next_frame(&mut Cursor::new(bad_tag)).is_err());

        let mut oversized = vec![FRAME_DATAGRAM];
        oversized.extend_from_slice(&5056u16.to_le_bytes());
        oversized.extend_from_slice(&5056u16.to_le_bytes());
        oversized.extend_from_slice(&12345i64.to_le_bytes());
        oversized.extend_from_slice(&(999_999u32).to_le_bytes());
        assert!(decode_next_frame(&mut Cursor::new(oversized)).is_err());

        let truncated = vec![FRAME_DATAGRAM, 0x01, 0x02];
        assert!(decode_next_frame(&mut Cursor::new(truncated)).is_err());
    }
}

//! Headless live diagnostics. Never format a packet, player, path, or parameter value.
use std::process::ExitCode;

use super::photon::{PhotonDecoder, PhotonMessage};
use super::source::{datalink_label, CaptureSourceError, PacketSource, PcapPacketSource};
use super::{AlbionServer, Database, ItemCatalog, PhotonEventsConfig, SessionTracker};
use crate::api::catalog::{bundled_fallback_catalog, CatalogSource};

fn open(adapter: Option<&str>) -> Result<Box<dyn PacketSource>, CaptureSourceError> {
    match PcapPacketSource::open(adapter) {
        Ok(source) => {
            eprintln!("Capture: {}", datalink_label(source.datalink_id()));
            Ok(Box::new(source))
        }
        #[cfg(target_os = "linux")]
        Err(CaptureSourceError::PermissionDenied(_)) => {
            use super::helper::HelperPacketSource;
            eprintln!("Capture: requesting temporary helper authorization");
            let helper = if super::source::is_running_in_appimage() {
                HelperPacketSource::spawn_pkexec_appimage(adapter)?
            } else {
                HelperPacketSource::spawn_pkexec_native(adapter)?
            };
            Ok(Box::new(helper))
        }
        Err(err) => Err(err),
    }
}

pub(super) fn summary(message: &PhotonMessage) -> String {
    let code = match message {
        PhotonMessage::EventData { .. } => "EventCode",
        _ => "OpCode",
    };
    let keys: Vec<_> = message.parameters().keys().collect();
    format!("{code}={} keys={keys:?}", message.albion_code())
}

pub fn run() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(2).map(|s| s.to_string_lossy().into_owned()).collect();
    let adapter = match args.as_slice() {
        [] => None,
        [flag, name] if flag == "--adapter" => Some(name.as_str()),
        [flag] if flag == "--help" => {
            eprintln!("Usage: endurance --debug-capture [--adapter any]");
            return ExitCode::SUCCESS;
        }
        _ => {
            eprintln!("Usage: endurance --debug-capture [--adapter any]");
            return ExitCode::from(2);
        }
    };
    let Ok(mut source) = open(adapter) else {
        eprintln!("Capture unavailable. Check adapter and capture permissions.");
        return ExitCode::FAILURE;
    };
    let Ok(db) = Database::open_in_memory() else {
        eprintln!("Diagnostic session unavailable.");
        return ExitCode::FAILURE;
    };
    let catalog = ItemCatalog::new_in_memory(bundled_fallback_catalog(), CatalogSource::Fallback);
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();
    let mut packets = 0u64;
    eprintln!("Capture active. Press Ctrl+C to stop.");
    loop {
        let packet = match source.next_datagram() {
            Ok(Some(packet)) => packet,
            Ok(None) => continue,
            Err(_) => {
                eprintln!("Capture interrupted.");
                return ExitCode::FAILURE;
            }
        };
        packets = packets.saturating_add(1);
        let now = packet.timestamp_ms;
        let messages =
            decoder.decode_udp_payload(packet.src_port, packet.dst_port, &packet.payload, now);
        let header = match packet.payload.get(2) {
            Some(0xcc) => "CRC",
            Some(1) => "encrypted",
            Some(0) => "standard",
            _ => "unknown",
        };
        eprintln!("UDP packets seen={packets} Photon commands decoded={} header={header} messages={} fragments_pending={}",
            decoder.commands_decoded, messages.len(), decoder.pending_fragment_assemblies());
        tracker.set_connected(true, now);
        for message in messages {
            eprintln!("{}", summary(&message));
            let flags = tracker.process_message(&message, now, &catalog, &db);
            if flags.session_changed || flags.combat_loot_changed {
                eprintln!(
                    "Tracker emitted: session={} combat={} loot={}",
                    flags.session_changed, flags.combat_loot_changed, flags.loot_changed
                );
            }
        }
    }
}

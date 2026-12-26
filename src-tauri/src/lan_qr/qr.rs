use std::net::{IpAddr, Ipv4Addr, UdpSocket};

use qrcode::render::svg;
use qrcode::{EcLevel, QrCode};
use uuid::Uuid;

/// Generates a fresh 128-bit URL-safe random ephemeral session token.
pub fn generate_ephemeral_token() -> String {
    Uuid::new_v4().simple().to_string()
}

/// Constant-time equality comparison for session token verification.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Renders a crisp, scannable pure-Rust SVG QR code with a clean light quiet zone
/// so mobile cameras scan reliably off dark OLED displays.
pub fn render_qr_svg(content: &str) -> Result<String, String> {
    let code = QrCode::with_error_correction_level(content.as_bytes(), EcLevel::M)
        .map_err(|e| format!("No se pudo generar el código QR ({e})"))?;
    let svg_str = code
        .render::<svg::Color<'_>>()
        .min_dimensions(220, 220)
        .quiet_zone(true)
        .dark_color(svg::Color("#08080A"))
        .light_color(svg::Color("#FAFAFA"))
        .build();
    Ok(svg_str)
}

/// Detects the best local LAN IPv4 address for phones on the same Wi-Fi/router.
/// Never sends packets to the internet: UDP `connect` only queries the OS routing table,
/// with interface enumeration as a full offline LAN fallback.
pub fn detect_lan_ipv4() -> String {
    // Method 1: OS routing table lookup via unconnected-wire UDP socket.
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("192.0.2.1:80").is_ok() || sock.connect("10.255.255.254:80").is_ok() {
            if let Ok(local) = sock.local_addr() {
                if let IpAddr::V4(v4) = local.ip() {
                    if is_usable_lan_ipv4(v4) {
                        return v4.to_string();
                    }
                }
            }
        }
    }

    // Method 2: Enumerate local network interfaces (works even on an air-gapped LAN router).
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        let mut candidates: Vec<(i32, Ipv4Addr)> = Vec::new();
        for (name, ip) in ifaces {
            let IpAddr::V4(v4) = ip else {
                continue;
            };
            if !is_usable_lan_ipv4(v4) {
                continue;
            }
            let lower = name.to_ascii_lowercase();
            if lower.starts_with("docker")
                || lower.starts_with("br-")
                || lower.starts_with("veth")
                || lower.starts_with("virbr")
                || lower.starts_with("vbox")
                || lower.starts_with("vmnet")
                || lower == "lo"
                || lower == "lo0"
            {
                continue;
            }
            let score = lan_ipv4_priority(&lower, v4);
            candidates.push((score, v4));
        }
        candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
        if let Some((_, best)) = candidates.first() {
            return best.to_string();
        }
    }

    if let Ok(IpAddr::V4(v4)) = local_ip_address::local_ip() {
        if !v4.is_loopback() && !v4.is_unspecified() {
            return v4.to_string();
        }
    }

    "127.0.0.1".to_string()
}

fn is_usable_lan_ipv4(ip: Ipv4Addr) -> bool {
    !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() && !ip.is_multicast()
}

fn lan_ipv4_priority(iface_lower: &str, ip: Ipv4Addr) -> i32 {
    let octets = ip.octets();
    let mut score = 0;
    if octets[0] == 192 && octets[1] == 168 {
        score += 100;
    } else if octets[0] == 10 {
        score += 80;
    } else if octets[0] == 172 && (16..=31).contains(&octets[1]) {
        score += 70;
    } else {
        score += 20;
    }

    if iface_lower.starts_with("wl")
        || iface_lower.contains("wifi")
        || iface_lower.contains("wi-fi")
        || iface_lower.starts_with("en")
        || iface_lower.starts_with("eth")
    {
        score += 30;
    }
    if iface_lower.starts_with("tun")
        || iface_lower.starts_with("wg")
        || iface_lower.contains("tailscale")
        || iface_lower.contains("vpn")
    {
        // Prefer physical Wi-Fi / LAN interface for phones on the same home Wi-Fi.
        score -= 40;
    }
    score
}

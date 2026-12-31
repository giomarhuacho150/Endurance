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

/// The default route can belong to a VPN. Use it as a tie-breaker after
/// ranking all local addresses. UDP connect only asks the OS for a route.
pub(super) fn lan_ipv4_candidates() -> Vec<Ipv4Addr> {
    let route = UdpSocket::bind("0.0.0.0:0").ok().and_then(|socket| {
        socket.connect("192.0.2.1:80").ok()?;
        Some(socket.local_addr().ok()?.ip())
    }).or_else(|| local_ip_address::local_ip().ok());
    rank_ipv4(local_ip_address::list_afinet_netifas().unwrap_or_default(), route)
}

fn rank_ipv4(mut interfaces: Vec<(String, IpAddr)>, route: Option<IpAddr>) -> Vec<Ipv4Addr> {
    if let Some(ip) = route {
        // Never add a second, nameless copy of a known tunnel address.
        if !interfaces.iter().any(|(_, addr)| *addr == ip) {
            interfaces.push((String::new(), ip));
        }
    }
    let mut ranked = Vec::new();
    for (name, addr) in interfaces {
        let IpAddr::V4(ip) = addr else { continue };
        // Do not expose a server on a public, loopback or all-interfaces address.
        if !ip.is_private() && !ip.is_link_local() {
            continue;
        }
        let name = name.to_ascii_lowercase();
        let virtual_adapter = [
            "vethernet", "virtualbox", "vmware", "hyper-v", "hyperv", "wsl",
            "tailscale", "wireguard", "wintun", "hamachi", "vpn", "zerotier",
            "docker", "virtual ethernet", "tap-windows", "exitlag", "cloudflare",
        ].iter().any(|pattern| name.contains(pattern))
            || ["veth", "br-", "virbr", "vbox", "vmnet", "wg", "tun", "utun",
                "tap", "podman", "lxc", "zt", "ppp"].iter().any(|prefix| name.starts_with(prefix));
        let physical = ["eth", "en", "wl"].iter().any(|prefix| name.starts_with(prefix))
            || ["ethernet", "wifi", "wi-fi", "wi‑fi", "wireless", "802.11", "inalámbrica"]
                .iter().any(|pattern| name.contains(pattern));
        let class = if ip.is_link_local() {
            0
        } else if virtual_adapter {
            1
        } else if physical {
            3
        } else {
            // Includes tethering, mobile hotspots and locally renamed adapters.
            2
        };
        ranked.push((class, Some(addr) == route, ip));
    }
    ranked.sort_unstable_by_key(|&(class, routed, ip)| (std::cmp::Reverse((class, routed)), ip));
    let mut candidates = Vec::new();
    for (_, _, ip) in ranked {
        if !candidates.contains(&ip) {
            candidates.push(ip);
        }
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rank(rows: &[(&str, &str)], route: &str) -> Vec<String> {
        rank_ipv4(rows.iter().map(|(name, ip)| (name.to_string(), ip.parse().unwrap())).collect(),
            route.parse().ok()).iter().map(ToString::to_string).collect()
    }

    #[test]
    fn lan_beats_routed_tunnels_containers_and_link_local() {
        for name in ["vEthernet (WSL)", "Hyper-V Virtual Ethernet", "docker0", "br-1",
            "VirtualBox Host-Only Ethernet", "VMware Network Adapter VMnet8",
            "Tailscale", "WireGuard", "wg0", "Hamachi", "Mullvad VPN", "tun0"] {
            for (lan, ip) in [("Wi-Fi", "172.31.0.2"), ("enp4s0", "10.1.1.2"),
                ("Ethernet 2", "192.168.10.8"), ("wlan0", "172.16.0.3")] {
                let ranked = rank(&[(name, "192.168.0.1"), (lan, ip), ("en1", "169.254.1.2")],
                    "192.168.0.1");
                assert_eq!(ranked[0], ip, "{name}");
                assert_eq!(ranked.len(), 3);
            }
        }
    }

    #[test]
    fn route_breaks_lan_ties_and_hotspots_survive_offline() {
        assert_eq!(rank(&[("Wi-Fi", "192.168.1.1"), ("eth0", "10.42.0.1")], "192.168.1.1")[0], "192.168.1.1");
        assert_eq!(rank(&[("Punto de acceso", "172.20.10.2"), ("docker0", "172.17.0.1")], "")[0], "172.20.10.2");
        assert_eq!(rank(&[], "10.10.0.2"), ["10.10.0.2"]);
        assert!(rank(&[("en1", "172.32.1.2"), ("lo", "127.0.0.1"), ("eth0", "::1")], "0.0.0.0").is_empty());
    }
}

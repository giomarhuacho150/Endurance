use super::{be16, ALBION_PHOTON_PORTS};
use std::collections::HashMap;

// Shared across adapters. The key isolates device, IPv4 endpoints and identification.
// Only protocol 17 (UDP) is admitted.
type Key = (usize, [u8; 8], u16);

struct Partial {
    created: i64,
    data: Vec<u8>,
    blocks: [u64; 128],
    received: usize,
    high: usize,
    end: Option<usize>,
    header: Option<usize>,
}

#[derive(Default)]
pub(super) struct Pool {
    pending: HashMap<Key, Partial>,
    sweep: Option<i64>,
}

impl Pool {
    pub fn expire(&mut self, now: i64) {
        if self.sweep.is_none_or(|t| now.abs_diff(t) >= 1000) {
            self.pending.retain(|_, a| now.abs_diff(a.created) < 15_000);
            self.sweep = Some(now);
        }
    }

    pub fn push(&mut self, device: usize, ip: &[u8], now: i64) -> Option<Vec<u8>> {
        let ihl = usize::from(ip.first()? & 15) * 4;
        let flags = be16(ip, 6)?;
        if ip[0] >> 4 != 4 || ihl < 20 || *ip.get(9)? != 17 || flags & 0xc000 != 0 {
            return None;
        }
        let bytes = ip.get(ihl..usize::from(be16(ip, 2)?))?;
        let more = flags & 0x2000 != 0;
        let start = usize::from(flags & 0x1fff) * 8;
        let end = start.checked_add(bytes.len())?;
        if bytes.is_empty() || end > 65535 - 20 || (more && bytes.len() % 8 != 0) {
            return None;
        }
        let key = (device, ip.get(12..20)?.try_into().ok()?, be16(ip, 4)?);
        if start == 0
            && !ALBION_PHOTON_PORTS.contains(&be16(bytes, 0)?)
            && !ALBION_PHOTON_PORTS.contains(&be16(bytes, 2)?)
        {
            self.pending.remove(&key);
            return None;
        }
        if self
            .pending
            .get(&key)
            .is_some_and(|a| now.abs_diff(a.created) >= 15_000)
        {
            self.pending.remove(&key);
        }
        // 62 full buffers plus bitmaps stay below the reserved 4 MiB.
        if self.pending.len() >= 62 && !self.pending.contains_key(&key) {
            return None;
        }
        let a = self.pending.entry(key).or_insert_with(|| Partial {
            created: now,
            data: vec![0; 65535 - 20],
            blocks: [0; 128],
            received: 0,
            high: 0,
            end: None,
            header: None,
        });
        let blocks = start / 8..end.div_ceil(8);
        if a.end.is_some_and(|n| !more || end >= n)
            || (!more && end <= a.high)
            || blocks
                .clone()
                .any(|b| a.blocks[b / 64] & (1 << (b % 64)) != 0)
        {
            self.pending.remove(&key);
            return None;
        }
        for b in blocks {
            a.blocks[b / 64] |= 1 << (b % 64);
        }
        a.data[start..end].copy_from_slice(bytes);
        a.received += bytes.len();
        a.high = a.high.max(end);
        if start == 0 {
            a.header = Some(ihl);
        }
        if !more {
            a.end = Some(end);
        }
        if a.end != Some(a.received) {
            return None;
        }
        let mut a = self.pending.remove(&key)?;
        if a.received + a.header? > 65535 || usize::from(be16(&a.data, 4)?) != a.received {
            return None;
        }
        a.data.truncate(a.received);
        Some(a.data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fragment(id: u16, offset: u16, body: &[u8]) -> Vec<u8> {
        let mut ip = vec![0; 20];
        ip[0] = 0x45;
        ip[2..4].copy_from_slice(&((20 + body.len()) as u16).to_be_bytes());
        ip[4..6].copy_from_slice(&id.to_be_bytes());
        ip[6..8].copy_from_slice(&offset.to_be_bytes());
        ip[9] = 17;
        ip.extend_from_slice(body);
        ip
    }

    #[test]
    fn ipv4_out_of_order_overlap_expiry_and_limits() {
        let mut pool = Pool::default();
        let first = fragment(1, 0x2000, &[0x13, 0xc0, 0x99, 1, 0, 12, 0, 0]);
        let last = fragment(1, 1, &[1, 2, 3, 4]);
        assert!(pool.push(0, &last, 0).is_none());
        assert_eq!(&pool.push(0, &first, 1).unwrap()[8..], &[1, 2, 3, 4]);
        for packet in [&first, &first, &last] {
            assert!(pool.push(0, packet, 2).is_none());
        }
        assert!(pool.push(0, &first, 15002).is_none());
        for i in 2..400 {
            pool.push(0, &fragment(i, 1, &[1; 8]), 15002);
        }
        assert!(pool.pending.len() <= 64);
        pool.expire(30002);
        assert!(pool.pending.is_empty());
        assert!(pool.push(0, &fragment(2, 8191, &[1; 16]), 30003).is_none());
        assert!(pool.pending.is_empty());
    }
}

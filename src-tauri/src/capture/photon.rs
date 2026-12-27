use std::collections::{BTreeMap, HashMap};

/// Maximum size for a single reassembled Photon fragmented message (2 MiB safety cap).
const MAX_FRAGMENT_TOTAL_LEN: usize = 2 * 1024 * 1024;
/// Maximum concurrent incomplete fragment assemblies tracked in memory.
const MAX_ACTIVE_FRAGMENT_ASSEMBLIES: usize = 256;
/// Expiry window for incomplete fragment buffers (30 seconds).
const FRAGMENT_TTL_MS: i64 = 30_000;
/// Maximum recursion depth for nested Photon containers.
const MAX_PROTOCOL_DEPTH: usize = 16;

/// Decoded Photon Protocol16 value.
#[derive(Debug, Clone, PartialEq)]
pub enum Protocol16Value {
    Null,
    Bool(bool),
    Byte(u8),
    Short(i16),
    Int(i32),
    Long(i64),
    Float(f32),
    Double(f64),
    String(String),
    ByteArray(Vec<u8>),
    IntArray(Vec<i32>),
    StringArray(Vec<String>),
    Array(Vec<Protocol16Value>),
    Dictionary(Vec<(Protocol16Value, Protocol16Value)>),
    Custom { type_code: u8, data: Vec<u8> },
}

impl Protocol16Value {
    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Byte(v) => Some(i64::from(*v)),
            Self::Short(v) => Some(i64::from(*v)),
            Self::Int(v) => Some(i64::from(*v)),
            Self::Long(v) => Some(*v),
            Self::Float(v) if v.is_finite() => Some(*v as i64),
            Self::Double(v) if v.is_finite() => Some(*v as i64),
            Self::String(s) => s.trim().parse::<i64>().ok(),
            _ => None,
        }
    }

    pub fn as_i32(&self) -> Option<i32> {
        self.as_i64().and_then(|v| i32::try_from(v).ok())
    }

    pub fn as_u8(&self) -> Option<u8> {
        self.as_i64().and_then(|v| u8::try_from(v).ok())
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Float(v) if v.is_finite() => Some(f64::from(*v)),
            Self::Double(v) if v.is_finite() => Some(*v),
            Self::Byte(v) => Some(f64::from(*v)),
            Self::Short(v) => Some(f64::from(*v)),
            Self::Int(v) => Some(f64::from(*v)),
            Self::Long(v) => Some(*v as f64),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(b) => Some(*b),
            Self::Byte(b) => Some(*b != 0),
            Self::Int(i) => Some(*i != 0),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_string_list(&self) -> Option<Vec<String>> {
        match self {
            Self::StringArray(list) => Some(list.clone()),
            Self::Array(items) => {
                let strs: Vec<String> = items
                    .iter()
                    .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                    .collect();
                if strs.is_empty() && !items.is_empty() {
                    None
                } else {
                    Some(strs)
                }
            }
            Self::String(s) => Some(vec![s.clone()]),
            _ => None,
        }
    }

    pub fn as_i32_list(&self) -> Option<Vec<i32>> {
        match self {
            Self::IntArray(list) => Some(list.clone()),
            Self::Array(items) => {
                let ints: Vec<i32> = items.iter().filter_map(Self::as_i32).collect();
                if ints.is_empty() && !items.is_empty() {
                    None
                } else {
                    Some(ints)
                }
            }
            Self::ByteArray(bytes) => Some(bytes.iter().map(|b| i32::from(*b)).collect()),
            _ => None,
        }
    }

    pub fn as_i64_list(&self) -> Option<Vec<i64>> {
        match self {
            Self::ByteArray(bytes) => Some(bytes.iter().copied().map(i64::from).collect()),
            Self::IntArray(list) => Some(list.iter().map(|&v| i64::from(v)).collect()),
            Self::Array(items) => {
                let vals: Vec<i64> = items.iter().filter_map(Self::as_i64).collect();
                if vals.is_empty() && !items.is_empty() {
                    None
                } else {
                    Some(vals)
                }
            }
            _ => None,
        }
    }

    /// Concise shape summary for opt-in diagnostic calibration logs.
    pub fn debug_summary(&self) -> String {
        match self {
            Self::Null => "Null".to_string(),
            Self::Bool(b) => format!("Bool({b})"),
            Self::Byte(v) => format!("Byte({v})"),
            Self::Short(v) => format!("Short({v})"),
            Self::Int(v) => format!("Int({v})"),
            Self::Long(v) => format!("Long({v})"),
            Self::Float(v) => format!("Float({v:.2})"),
            Self::Double(v) => format!("Double({v:.2})"),
            Self::String(s) => {
                let clipped: String = s.chars().take(48).collect();
                format!("Str({clipped:?})")
            }
            Self::ByteArray(b) => format!("Bytes[{}]", b.len()),
            Self::IntArray(arr) => {
                let preview: Vec<String> = arr.iter().take(6).map(ToString::to_string).collect();
                format!("IntArr[{}]({})", arr.len(), preview.join(","))
            }
            Self::StringArray(arr) => {
                let preview: Vec<String> = arr.iter().take(6).map(|s| format!("{s:?}")).collect();
                format!("StrArr[{}]({})", arr.len(), preview.join(","))
            }
            Self::Array(arr) => {
                let preview: Vec<String> = arr.iter().take(4).map(Self::debug_summary).collect();
                format!("Arr[{}]({})", arr.len(), preview.join(", "))
            }
            Self::Dictionary(pairs) => format!("Dict[{}]", pairs.len()),
            Self::Custom { type_code, data } => {
                format!("Custom(0x{type_code:02X}, len={})", data.len())
            }
        }
    }
}

pub type ParameterMap = BTreeMap<u8, Protocol16Value>;

#[derive(Debug, Clone, PartialEq)]
pub enum PhotonMessage {
    EventData {
        event_code: u8,
        albion_code: i32,
        parameters: ParameterMap,
    },
    OperationRequest {
        op_code: u8,
        albion_code: i32,
        parameters: ParameterMap,
    },
    OperationResponse {
        op_code: u8,
        albion_code: i32,
        return_code: i16,
        debug_message: Option<String>,
        parameters: ParameterMap,
    },
}

impl PhotonMessage {
    pub fn parameters(&self) -> &ParameterMap {
        match self {
            Self::EventData { parameters, .. }
            | Self::OperationRequest { parameters, .. }
            | Self::OperationResponse { parameters, .. } => parameters,
        }
    }

    pub fn albion_code(&self) -> i32 {
        match self {
            Self::EventData { albion_code, .. }
            | Self::OperationRequest { albion_code, .. }
            | Self::OperationResponse { albion_code, .. } => *albion_code,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct FragmentKey {
    challenge: [u8; 4],
    src_port: u16,
    dst_port: u16,
    peer_id: u16,
    channel_id: u8,
    start_seq_num: i32,
}

#[derive(Debug)]
struct FragmentAssembly {
    fragment_count: usize,
    ranges: HashMap<usize, std::ops::Range<usize>>,
    buffer: Vec<u8>,
    created_at_ms: i64,
}

/// Pure-Rust stateful Photon eNet UDP + Protocol16/18 packet decoder with fragment reassembly.
#[derive(Debug, Default)]
pub struct PhotonDecoder {
    pub commands_decoded: u64,
    fragments: HashMap<FragmentKey, FragmentAssembly>,
}

impl PhotonDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear_fragments(&mut self) {
        self.fragments.clear();
    }

    pub fn pending_fragment_assemblies(&self) -> usize {
        self.fragments.len()
    }

    /// Decodes a single Photon UDP payload into zero or more Photon messages.
    /// Malformed or encrypted packets are skipped safely without panicking.
    pub fn decode_udp_payload(
        &mut self,
        src_port: u16,
        dst_port: u16,
        payload: &[u8],
        now_ms: i64,
    ) -> Vec<PhotonMessage> {
        let mut out = Vec::new();
        if payload.len() < 12 {
            return out;
        }

        let peer_id = u16::from_be_bytes([payload[0], payload[1]]);
        let flags = payload[2];
        let command_count = usize::from(payload[3]);

        // Encrypted Photon packet (flag 0x01) cannot be decoded passively; skip gracefully.
        if flags == 0x01 || command_count == 0 {
            return out;
        }

        let mut offset = 12usize;
        if flags == 0xcc {
            if payload.len() < 16 {
                return out;
            }
            // Photon includes a zeroed CRC field and omits the final IEEE XOR.
            let mut crc = crc32fast::Hasher::new();
            crc.update(&payload[..12]);
            crc.update(&[0; 4]);
            crc.update(&payload[16..]);
            if (!crc.finalize()).to_be_bytes() != payload[12..16] {
                return out;
            }
            offset = 16;
        }
        for _ in 0..command_count {
            if offset + 12 > payload.len() {
                break;
            }
            let cmd_type = payload[offset];
            let channel_id = payload[offset + 1];
            let cmd_len_raw = i32::from_be_bytes([
                payload[offset + 4],
                payload[offset + 5],
                payload[offset + 6],
                payload[offset + 7],
            ]);
            if cmd_len_raw < 12 {
                break;
            }
            let cmd_len = cmd_len_raw as usize;
            if offset + cmd_len > payload.len() {
                break;
            }

            let cmd_slice = &payload[offset..offset + cmd_len];
            offset += cmd_len;
            self.commands_decoded = self.commands_decoded.saturating_add(1);

            match cmd_type {
                // SendReliable: 12-byte command header + Photon message payload
                6 => {
                    if let Some(msg) = decode_photon_message(&cmd_slice[12..]) {
                        out.push(msg);
                    }
                }
                // SendUnreliable: 12-byte header + 4-byte unreliable seq num + payload
                7 if cmd_slice.len() > 16 => {
                    if let Some(msg) = decode_photon_message(&cmd_slice[16..]) {
                        out.push(msg);
                    }
                }
                // SendReliableFragment (8) or SendUnreliableFragment (11): 32-byte header + fragment
                8 | 11 if cmd_slice.len() >= 32 => {
                    let start_seq_num = i32::from_be_bytes([
                        cmd_slice[12],
                        cmd_slice[13],
                        cmd_slice[14],
                        cmd_slice[15],
                    ]);
                    let fragment_count = i32::from_be_bytes([
                        cmd_slice[16],
                        cmd_slice[17],
                        cmd_slice[18],
                        cmd_slice[19],
                    ]);
                    let fragment_number = i32::from_be_bytes([
                        cmd_slice[20],
                        cmd_slice[21],
                        cmd_slice[22],
                        cmd_slice[23],
                    ]);
                    let total_length = i32::from_be_bytes([
                        cmd_slice[24],
                        cmd_slice[25],
                        cmd_slice[26],
                        cmd_slice[27],
                    ]);
                    let fragment_offset = i32::from_be_bytes([
                        cmd_slice[28],
                        cmd_slice[29],
                        cmd_slice[30],
                        cmd_slice[31],
                    ]);

                    if let Some(assembled) = self.ingest_fragment(
                        FragmentKey {
                            challenge: payload[8..12].try_into().unwrap(),
                            src_port,
                            dst_port,
                            peer_id,
                            channel_id,
                            start_seq_num,
                        },
                        fragment_count,
                        fragment_number,
                        total_length,
                        fragment_offset,
                        &cmd_slice[32..],
                        now_ms,
                    ) {
                        if let Some(msg) = decode_photon_message(&assembled) {
                            out.push(msg);
                        }
                    }
                }
                // Ack (1), Connect (2), VerifyConnect (3), Disconnect (4), Ping (5), etc.
                _ => {}
            }
        }

        out
    }

    #[allow(clippy::too_many_arguments)]
    fn ingest_fragment(
        &mut self,
        key: FragmentKey,
        fragment_count: i32,
        fragment_number: i32,
        total_length: i32,
        fragment_offset: i32,
        data: &[u8],
        now_ms: i64,
    ) -> Option<Vec<u8>> {
        if fragment_count <= 0
            || fragment_count > 1024
            || fragment_number < 0
            || fragment_number >= fragment_count
            || total_length <= 0
            || fragment_offset < 0
        {
            return None;
        }
        let total_len = total_length as usize;
        let frag_off = fragment_offset as usize;
        let frag_cnt = fragment_count as usize;
        let frag_num = fragment_number as usize;

        if total_len > MAX_FRAGMENT_TOTAL_LEN || frag_off.saturating_add(data.len()) > total_len {
            return None;
        }

        if data.is_empty() || frag_cnt > total_len {
            return None;
        }
        if self.fragments.get(&key).is_some_and(|a| now_ms.saturating_sub(a.created_at_ms) > FRAGMENT_TTL_MS) {
            self.fragments.remove(&key);
        }
        if !self.fragments.contains_key(&key) && self.fragments.len() >= MAX_ACTIVE_FRAGMENT_ASSEMBLIES {
            self.fragments
                .retain(|_, asm| now_ms.saturating_sub(asm.created_at_ms) <= FRAGMENT_TTL_MS);
            if self.fragments.len() >= MAX_ACTIVE_FRAGMENT_ASSEMBLIES {
                // Evict oldest incomplete fragment buffer to stay strictly memory-bounded.
                if let Some(oldest_key) = self
                    .fragments
                    .iter()
                    .min_by_key(|(_, asm)| asm.created_at_ms)
                    .map(|(k, _)| *k)
                {
                    self.fragments.remove(&oldest_key);
                }
            }
        }

        let entry = self.fragments.entry(key).or_insert_with(|| FragmentAssembly {
            fragment_count: frag_cnt,
            ranges: HashMap::with_capacity(frag_cnt),
            buffer: vec![0u8; total_len],
            created_at_ms: now_ms,
        });

        if entry.buffer.len() != total_len || entry.fragment_count != frag_cnt {
            self.fragments.remove(&key);
            return None;
        }

        let range = frag_off..frag_off + data.len();
        if let Some(old) = entry.ranges.get(&frag_num) {
            if old != &range || &entry.buffer[range] != data {
                self.fragments.remove(&key);
            }
            return None;
        }
        entry.buffer[range.clone()].copy_from_slice(data);
        entry.ranges.insert(frag_num, range);

        if entry.ranges.len() == entry.fragment_count {
            let mut end = 0;
            for i in 0..frag_cnt {
                let r = &entry.ranges[&i];
                if r.start != end {
                    self.fragments.remove(&key);
                    return None;
                }
                end = r.end;
            }
            if end != total_len {
                self.fragments.remove(&key);
                return None;
            }
            return self.fragments.remove(&key).map(|asm| asm.buffer);
        }
        None
    }
}

/// Require an exact table boundary so a Protocol16 count cannot look like empty Protocol18.
pub fn decode_photon_message(data: &[u8]) -> Option<PhotonMessage> {
    if data.len() < 3 {
        return None;
    }
    let signature = data[0];
    if !matches!(signature, 0xf3 | 0xf1 | 0) {
        return None;
    }
    let raw_msg_type = data[1];
    // High bit indicates encrypted message payload.
    if (raw_msg_type & 0x80) != 0 {
        return None;
    }
    decode_body(raw_msg_type, &data[2..], true)
        .or_else(|| decode_body(raw_msg_type, &data[2..], false))
}

fn decode_body(msg_type: u8, data: &[u8], v18: bool) -> Option<PhotonMessage> {
    let mut reader = Cursor::new(data);
    let params = |r: &mut Cursor<'_>| if v18 { r.params18(0) } else { read_parameter_table(r, 0) };
    let message = match msg_type {
        // OperationRequest / InternalOperationRequest
        2 | 6 => {
            let op_code = reader.read_u8()?;
            let parameters = params(&mut reader)?;
            let albion_code = parameters
                .get(&253)
                .and_then(Protocol16Value::as_i32)
                .unwrap_or_else(|| i32::from(op_code));
            Some(PhotonMessage::OperationRequest {
                op_code,
                albion_code,
                parameters,
            })
        }
        // OperationResponse / InternalOperationResponse
        3 | 7 => {
            let op_code = reader.read_u8()?;
            let return_code = if v18 { reader.short18()? } else { reader.read_i16()? };
            let debug_val = if v18 { reader.typed18(0)? } else { read_typed_value(&mut reader, 0)? };
            let debug_message = debug_val.as_str().map(ToOwned::to_owned);
            let parameters = params(&mut reader)?;
            let albion_code = parameters
                .get(&253)
                .and_then(Protocol16Value::as_i32)
                .unwrap_or_else(|| i32::from(op_code));
            Some(PhotonMessage::OperationResponse {
                op_code,
                albion_code,
                return_code,
                debug_message,
                parameters,
            })
        }
        // EventData
        4 => {
            let event_code = reader.read_u8()?;
            let parameters = params(&mut reader)?;
            let albion_code = parameters
                .get(&252)
                .and_then(Protocol16Value::as_i32)
                .unwrap_or_else(|| i32::from(event_code));
            Some(PhotonMessage::EventData {
                event_code,
                albion_code,
                parameters,
            })
        }
        _ => None,
    }?;
    (reader.remaining() == 0).then_some(message)
}

struct Cursor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn read_bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        if self.remaining() < len {
            return None;
        }
        let slice = &self.buf[self.pos..self.pos + len];
        self.pos += len;
        Some(slice)
    }

    fn read_u8(&mut self) -> Option<u8> {
        self.read_bytes(1).map(|b| b[0])
    }

    fn read_u16(&mut self) -> Option<u16> {
        let b = self.read_bytes(2)?;
        Some(u16::from_be_bytes([b[0], b[1]]))
    }

    fn read_i16(&mut self) -> Option<i16> {
        let b = self.read_bytes(2)?;
        Some(i16::from_be_bytes([b[0], b[1]]))
    }

    fn read_i32(&mut self) -> Option<i32> {
        let b = self.read_bytes(4)?;
        Some(i32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_i64(&mut self) -> Option<i64> {
        let b = self.read_bytes(8)?;
        Some(i64::from_be_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_f32(&mut self) -> Option<f32> {
        let b = self.read_bytes(4)?;
        Some(f32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_f64(&mut self) -> Option<f64> {
        let b = self.read_bytes(8)?;
        Some(f64::from_be_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_string(&mut self) -> Option<String> {
        let len = usize::from(self.read_u16()?);
        let bytes = self.read_bytes(len)?;
        Some(String::from_utf8_lossy(bytes).into_owned())
    }
}

mod protocol18;

fn read_parameter_table(cursor: &mut Cursor<'_>, depth: usize) -> Option<ParameterMap> {
    if depth > MAX_PROTOCOL_DEPTH {
        return None;
    }
    let count = usize::from(cursor.read_u16()?);
    let mut map = BTreeMap::new();
    for _ in 0..count {
        let key = cursor.read_u8()?;
        let val = read_typed_value(cursor, depth + 1)?;
        map.insert(key, val);
    }
    Some(map)
}

fn read_typed_value(cursor: &mut Cursor<'_>, depth: usize) -> Option<Protocol16Value> {
    if depth > MAX_PROTOCOL_DEPTH {
        return None;
    }
    let type_code = cursor.read_u8()?;
    read_value_of_type(cursor, type_code, depth + 1)
}

fn read_value_of_type(
    cursor: &mut Cursor<'_>,
    type_code: u8,
    depth: usize,
) -> Option<Protocol16Value> {
    if depth > MAX_PROTOCOL_DEPTH {
        return None;
    }
    match type_code {
        // Unknown / Null
        0x00 | 0x2A => Some(Protocol16Value::Null),
        // Boolean ('o')
        0x6F => Some(Protocol16Value::Bool(cursor.read_u8()? != 0)),
        // Byte ('b')
        0x62 => Some(Protocol16Value::Byte(cursor.read_u8()?)),
        // Short ('k')
        0x6B => Some(Protocol16Value::Short(cursor.read_i16()?)),
        // Integer ('i')
        0x69 => Some(Protocol16Value::Int(cursor.read_i32()?)),
        // Long ('l')
        0x6C => Some(Protocol16Value::Long(cursor.read_i64()?)),
        // Float ('f')
        0x66 => Some(Protocol16Value::Float(cursor.read_f32()?)),
        // Double ('d')
        0x64 => Some(Protocol16Value::Double(cursor.read_f64()?)),
        // String ('s')
        0x73 => Some(Protocol16Value::String(cursor.read_string()?)),
        // ByteArray ('x')
        0x78 => {
            let len = cursor.read_i32()?;
            if len < 0 || (len as usize) > cursor.remaining() {
                return None;
            }
            Some(Protocol16Value::ByteArray(
                cursor.read_bytes(len as usize)?.to_vec(),
            ))
        }
        // IntegerArray ('n')
        0x6E => {
            let count = cursor.read_i32()?;
            if count < 0 || (count as usize).saturating_mul(4) > cursor.remaining() {
                return None;
            }
            let mut vals = Vec::with_capacity(count as usize);
            for _ in 0..count {
                vals.push(cursor.read_i32()?);
            }
            Some(Protocol16Value::IntArray(vals))
        }
        // StringArray ('a')
        0x61 => {
            let count = usize::from(cursor.read_u16()?);
            if count.saturating_mul(2) > cursor.remaining() {
                return None;
            }
            let mut vals = Vec::with_capacity(count);
            for _ in 0..count {
                vals.push(cursor.read_string()?);
            }
            Some(Protocol16Value::StringArray(vals))
        }
        // ObjectArray ('z')
        0x7A => {
            let count = usize::from(cursor.read_u16()?);
            if count > cursor.remaining() {
                return None;
            }
            let mut vals = Vec::with_capacity(count);
            for _ in 0..count {
                vals.push(read_typed_value(cursor, depth + 1)?);
            }
            Some(Protocol16Value::Array(vals))
        }
        // Array ('y'): u16 count + u8 element_type + elements
        0x79 => {
            let count = usize::from(cursor.read_u16()?);
            let elem_type = cursor.read_u8()?;
            if elem_type == 0x62 {
                if count > cursor.remaining() {
                    return None;
                }
                return Some(Protocol16Value::ByteArray(
                    cursor.read_bytes(count)?.to_vec(),
                ));
            }
            if count > cursor.remaining() && elem_type != 0x00 && elem_type != 0x2A {
                return None;
            }
            let mut vals = Vec::with_capacity(count.min(4096));
            for _ in 0..count {
                vals.push(read_value_of_type(cursor, elem_type, depth + 1)?);
            }
            Some(Protocol16Value::Array(vals))
        }
        // Hashtable ('h'): u16 count + (typed key, typed val)
        0x68 => {
            let count = usize::from(cursor.read_u16()?);
            if count.saturating_mul(2) > cursor.remaining() {
                return None;
            }
            let mut pairs = Vec::with_capacity(count.min(4096));
            for _ in 0..count {
                let k = read_typed_value(cursor, depth + 1)?;
                let v = read_typed_value(cursor, depth + 1)?;
                pairs.push((k, v));
            }
            Some(Protocol16Value::Dictionary(pairs))
        }
        // Dictionary ('D'): u8 key_type + u8 val_type + u16 count + entries
        0x44 => {
            let key_type = cursor.read_u8()?;
            let val_type = cursor.read_u8()?;
            let count = usize::from(cursor.read_u16()?);
            let mut pairs = Vec::with_capacity(count.min(4096));
            for _ in 0..count {
                let k = if key_type == 0x00 || key_type == 0x2A {
                    read_typed_value(cursor, depth + 1)?
                } else {
                    read_value_of_type(cursor, key_type, depth + 1)?
                };
                let v = if val_type == 0x00 || val_type == 0x2A {
                    read_typed_value(cursor, depth + 1)?
                } else {
                    read_value_of_type(cursor, val_type, depth + 1)?
                };
                pairs.push((k, v));
            }
            Some(Protocol16Value::Dictionary(pairs))
        }
        // Custom ('c'): u8 custom_type_code + u16 length + raw bytes
        0x63 => {
            let custom_type = cursor.read_u8()?;
            let len = usize::from(cursor.read_u16()?);
            let bytes = cursor.read_bytes(len)?.to_vec();
            Some(Protocol16Value::Custom {
                type_code: custom_type,
                data: bytes,
            })
        }
        // Nested EventData ('e')
        0x65 => {
            let _code = cursor.read_u8()?;
            let params = read_parameter_table(cursor, depth + 1)?;
            Some(Protocol16Value::Dictionary(
                params
                    .into_iter()
                    .map(|(k, v)| (Protocol16Value::Byte(k), v))
                    .collect(),
            ))
        }
        // Nested OperationRequest ('q')
        0x71 => {
            let _code = cursor.read_u8()?;
            let params = read_parameter_table(cursor, depth + 1)?;
            Some(Protocol16Value::Dictionary(
                params
                    .into_iter()
                    .map(|(k, v)| (Protocol16Value::Byte(k), v))
                    .collect(),
            ))
        }
        // Nested OperationResponse ('p')
        0x70 => {
            let _code = cursor.read_u8()?;
            let _ret = cursor.read_i16()?;
            let _dbg = read_typed_value(cursor, depth + 1)?;
            let params = read_parameter_table(cursor, depth + 1)?;
            Some(Protocol16Value::Dictionary(
                params
                    .into_iter()
                    .map(|(k, v)| (Protocol16Value::Byte(k), v))
                    .collect(),
            ))
        }
        _ => None,
    }
}

/// Synthetic Photon Protocol16 wire encoder used by deterministic unit tests.
#[cfg(test)]
pub mod wire {
    use super::*;

    pub fn encode_value(buf: &mut Vec<u8>, value: &Protocol16Value) {
        match value {
            Protocol16Value::Null => buf.push(0x2A),
            Protocol16Value::Bool(b) => {
                buf.push(0x6F);
                buf.push(u8::from(*b));
            }
            Protocol16Value::Byte(v) => {
                buf.push(0x62);
                buf.push(*v);
            }
            Protocol16Value::Short(v) => {
                buf.push(0x6B);
                buf.extend_from_slice(&v.to_be_bytes());
            }
            Protocol16Value::Int(v) => {
                buf.push(0x69);
                buf.extend_from_slice(&v.to_be_bytes());
            }
            Protocol16Value::Long(v) => {
                buf.push(0x6C);
                buf.extend_from_slice(&v.to_be_bytes());
            }
            Protocol16Value::Float(v) => {
                buf.push(0x66);
                buf.extend_from_slice(&v.to_be_bytes());
            }
            Protocol16Value::Double(v) => {
                buf.push(0x64);
                buf.extend_from_slice(&v.to_be_bytes());
            }
            Protocol16Value::String(s) => {
                buf.push(0x73);
                buf.extend_from_slice(&(s.len() as u16).to_be_bytes());
                buf.extend_from_slice(s.as_bytes());
            }
            Protocol16Value::ByteArray(bytes) => {
                buf.push(0x78);
                buf.extend_from_slice(&(bytes.len() as i32).to_be_bytes());
                buf.extend_from_slice(bytes);
            }
            Protocol16Value::IntArray(ints) => {
                buf.push(0x6E);
                buf.extend_from_slice(&(ints.len() as i32).to_be_bytes());
                for v in ints {
                    buf.extend_from_slice(&v.to_be_bytes());
                }
            }
            Protocol16Value::StringArray(strs) => {
                buf.push(0x61);
                buf.extend_from_slice(&(strs.len() as u16).to_be_bytes());
                for s in strs {
                    buf.extend_from_slice(&(s.len() as u16).to_be_bytes());
                    buf.extend_from_slice(s.as_bytes());
                }
            }
            Protocol16Value::Array(items) => {
                buf.push(0x7A);
                buf.extend_from_slice(&(items.len() as u16).to_be_bytes());
                for item in items {
                    encode_value(buf, item);
                }
            }
            Protocol16Value::Dictionary(pairs) => {
                buf.push(0x68);
                buf.extend_from_slice(&(pairs.len() as u16).to_be_bytes());
                for (k, v) in pairs {
                    encode_value(buf, k);
                    encode_value(buf, v);
                }
            }
            Protocol16Value::Custom { type_code, data } => {
                buf.push(0x63);
                buf.push(*type_code);
                buf.extend_from_slice(&(data.len() as u16).to_be_bytes());
                buf.extend_from_slice(data);
            }
        }
    }

    fn encode_params(buf: &mut Vec<u8>, params: &[(u8, Protocol16Value)]) {
        buf.extend_from_slice(&(params.len() as u16).to_be_bytes());
        for (k, v) in params {
            buf.push(*k);
            encode_value(buf, v);
        }
    }

    pub fn encode_albion_event(albion_event_code: i16, extra_params: &[(u8, Protocol16Value)]) -> Vec<u8> {
        let mut msg = vec![0xF3, 4, 1];
        let mut params = extra_params.to_vec();
        params.push((252, Protocol16Value::Short(albion_event_code)));
        encode_params(&mut msg, &params);
        msg
    }

    pub fn encode_albion_op_response(
        albion_op_code: i16,
        return_code: i16,
        extra_params: &[(u8, Protocol16Value)],
    ) -> Vec<u8> {
        let mut msg = vec![0xF3, 3, 1];
        msg.extend_from_slice(&return_code.to_be_bytes());
        msg.push(0x2A); // null debug message
        let mut params = extra_params.to_vec();
        params.push((253, Protocol16Value::Short(albion_op_code)));
        encode_params(&mut msg, &params);
        msg
    }

    pub fn wrap_reliable_udp(peer_id: u16, seq: i32, photon_msg: &[u8]) -> Vec<u8> {
        let cmd_len = (12 + photon_msg.len()) as i32;
        let mut pkt = Vec::with_capacity(12 + cmd_len as usize);
        pkt.extend_from_slice(&peer_id.to_be_bytes());
        pkt.push(0); // flags
        pkt.push(1); // command_count
        pkt.extend_from_slice(&1000u32.to_be_bytes());
        pkt.extend_from_slice(&0i32.to_be_bytes());
        // SendReliable header
        pkt.push(6);
        pkt.push(0); // channel
        pkt.push(1); // flags
        pkt.push(0); // reserved
        pkt.extend_from_slice(&cmd_len.to_be_bytes());
        pkt.extend_from_slice(&seq.to_be_bytes());
        pkt.extend_from_slice(photon_msg);
        pkt
    }

    pub fn wrap_unreliable_udp(peer_id: u16, seq: i32, photon_msg: &[u8]) -> Vec<u8> {
        let cmd_len = (16 + photon_msg.len()) as i32;
        let mut pkt = Vec::with_capacity(12 + cmd_len as usize);
        pkt.extend_from_slice(&peer_id.to_be_bytes());
        pkt.push(0);
        pkt.push(1);
        pkt.extend_from_slice(&1000u32.to_be_bytes());
        pkt.extend_from_slice(&0i32.to_be_bytes());
        // SendUnreliable header
        pkt.push(7);
        pkt.push(0);
        pkt.push(0);
        pkt.push(0);
        pkt.extend_from_slice(&cmd_len.to_be_bytes());
        pkt.extend_from_slice(&seq.to_be_bytes());
        pkt.extend_from_slice(&seq.to_be_bytes()); // unreliable seq
        pkt.extend_from_slice(photon_msg);
        pkt
    }

    pub fn wrap_fragmented_udp(
        peer_id: u16,
        start_seq: i32,
        photon_msg: &[u8],
        chunk_size: usize,
    ) -> Vec<Vec<u8>> {
        let chunks: Vec<&[u8]> = photon_msg.chunks(chunk_size.max(1)).collect();
        let frag_count = chunks.len() as i32;
        let total_len = photon_msg.len() as i32;
        let mut packets = Vec::with_capacity(chunks.len());
        let mut offset = 0i32;

        for (idx, chunk) in chunks.iter().enumerate() {
            let cmd_len = (32 + chunk.len()) as i32;
            let mut pkt = Vec::with_capacity(12 + cmd_len as usize);
            pkt.extend_from_slice(&peer_id.to_be_bytes());
            pkt.push(0);
            pkt.push(1);
            pkt.extend_from_slice(&2000u32.to_be_bytes());
            pkt.extend_from_slice(&0i32.to_be_bytes());

            pkt.push(8); // SendReliableFragment
            pkt.push(0); // channel
            pkt.push(1);
            pkt.push(0);
            pkt.extend_from_slice(&cmd_len.to_be_bytes());
            pkt.extend_from_slice(&(start_seq + idx as i32).to_be_bytes());
            pkt.extend_from_slice(&start_seq.to_be_bytes());
            pkt.extend_from_slice(&frag_count.to_be_bytes());
            pkt.extend_from_slice(&(idx as i32).to_be_bytes());
            pkt.extend_from_slice(&total_len.to_be_bytes());
            pkt.extend_from_slice(&offset.to_be_bytes());
            pkt.extend_from_slice(chunk);

            offset += chunk.len() as i32;
            packets.push(pkt);
        }

        packets
    }
}

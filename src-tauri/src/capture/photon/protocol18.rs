// Protocol18 shares the tracker's value model with Protocol16, but uses little-endian
// scalars, base-128 lengths and compact integer/zero tags.
use super::{Cursor, ParameterMap, Protocol16Value as V, MAX_PROTOCOL_DEPTH};

impl Cursor<'_> {
    fn var18(&mut self) -> Option<u64> {
        let mut n = 0;
        for shift in (0..64).step_by(7) {
            let b = self.read_u8()?;
            if shift == 63 && b > 1 {
                return None;
            }
            n |= u64::from(b & 127) << shift;
            if b < 128 {
                return Some(n);
            }
        }
        None
    }

    fn count18(&mut self) -> Option<usize> {
        let n = usize::try_from(self.var18()?).ok()?;
        (n <= 65535).then_some(n)
    }

    fn bytes18(&mut self) -> Option<&[u8]> {
        let n = usize::try_from(self.var18()?).ok()?;
        self.read_bytes(n)
    }

    pub(super) fn short18(&mut self) -> Option<i16> {
        Some(i16::from_le_bytes(self.read_bytes(2)?.try_into().ok()?))
    }

    pub(super) fn params18(&mut self, depth: usize) -> Option<ParameterMap> {
        let mut map = ParameterMap::new();
        for _ in 0..self.read_u8()? {
            let key = self.read_u8()?;
            if map.insert(key, self.typed18(depth + 1)?).is_some() {
                return None;
            }
        }
        Some(map)
    }

    pub(super) fn typed18(&mut self, depth: usize) -> Option<V> {
        let tag = self.read_u8()?;
        self.value18(tag, depth)
    }

    fn dict18(&mut self, tags: (u8, u8), depth: usize) -> Option<V> {
        let n = self.count18()?;
        let mut pairs = Vec::new();
        for _ in 0..n {
            let mut field = |tag| {
                if tag == 0 {
                    self.typed18(depth + 1)
                } else {
                    self.value18(tag, depth + 1)
                }
            };
            pairs.push((field(tags.0)?, field(tags.1)?));
        }
        Some(V::Dictionary(pairs))
    }

    fn value18(&mut self, tag: u8, depth: usize) -> Option<V> {
        if depth > MAX_PROTOCOL_DEPTH {
            return None;
        }
        self.remaining_values = self.remaining_values.checked_sub(1)?;
        Some(match tag {
            2 => V::Bool(self.read_u8()? != 0),
            3 => V::Byte(self.read_u8()?),
            4 => V::Short(self.short18()?),
            5 => V::Float(f32::from_le_bytes(self.read_bytes(4)?.try_into().ok()?)),
            6 => V::Double(f64::from_le_bytes(self.read_bytes(8)?.try_into().ok()?)),
            7 => V::String(std::str::from_utf8(self.bytes18()?).ok()?.to_owned()),
            8 => V::Null,
            9 | 10 => {
                let n = self.var18()?;
                let signed = ((n >> 1) as i64) ^ -((n & 1) as i64);
                if tag == 9 {
                    V::Int(i32::try_from(signed).ok()?)
                } else {
                    V::Long(signed)
                }
            }
            11..=18 => {
                let magnitude = if matches!(tag, 11 | 12 | 15 | 16) {
                    i32::from(self.read_u8()?)
                } else {
                    i32::from(self.short18()? as u16)
                };
                let n = if tag & 1 == 0 { -magnitude } else { magnitude };
                if tag < 15 {
                    V::Int(n)
                } else {
                    V::Long(i64::from(n))
                }
            }
            19 | 128..=255 => V::Custom {
                type_code: if tag == 19 {
                    self.read_u8()?
                } else {
                    tag - 128
                },
                data: self.bytes18()?.to_vec(),
            },
            20 => {
                let tags = (self.read_u8()?, self.read_u8()?);
                self.dict18(tags, depth)?
            }
            21 => self.dict18((0, 0), depth)?,
            24..=26 => {
                self.read_u8()?;
                if tag == 25 {
                    self.short18()?;
                    self.typed18(depth + 1)?;
                }
                V::Dictionary(
                    self.params18(depth)?
                        .into_iter()
                        .map(|(k, v)| (V::Byte(k), v))
                        .collect(),
                )
            }
            27 | 28 => V::Bool(tag == 28),
            29 => V::Short(0),
            30 => V::Int(0),
            31 => V::Long(0),
            32 => V::Float(0.0),
            33 => V::Double(0.0),
            34 => V::Byte(0),
            66 => {
                let n = self.count18()?;
                self.remaining_values = self.remaining_values.checked_sub(n)?;
                let bits = self.read_bytes(n.div_ceil(8))?;
                V::Array(
                    bits.iter()
                        .flat_map(|byte| (0..8).map(move |bit| V::Bool(byte & (1 << bit) != 0)))
                        .take(n)
                        .collect(),
                )
            }
            67 => V::ByteArray(self.bytes18()?.to_vec()),
            23 | 64 | 68..=71 | 73..=85 => {
                // Dictionary arrays share a type header before the count.
                let tags = if tag == 84 {
                    (self.read_u8()?, self.read_u8()?)
                } else {
                    (0, 0)
                };
                let n = self.count18()?;
                let custom = if tag == 83 { self.read_u8()? } else { 0 };
                if n > self.remaining() {
                    return None;
                }
                let mut values = Vec::new();
                for _ in 0..n {
                    values.push(match tag {
                        23 | 64 => self.typed18(depth + 1)?,
                        83 => V::Custom {
                            type_code: custom,
                            data: self.bytes18()?.to_vec(),
                        },
                        84 => self.dict18(tags, depth + 1)?,
                        _ => self.value18(tag - 64, depth + 1)?,
                    });
                }
                V::Array(values)
            }
            _ => return None,
        })
    }
}

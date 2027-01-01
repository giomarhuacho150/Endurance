use std::collections::HashMap;

use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;

use super::opcodes::{first_i64, first_i64_list, first_str, first_string_list};
use super::photon::{ParameterMap, Protocol16Value};

const UNIX_EPOCH_TICKS: i64 = 621_355_968_000_000_000;
const LAST_DOTNET_TICK: i64 = 3_155_378_975_999_999_999;

#[derive(Clone, Copy)]
enum MailKind {
    BuyFinished,
    SellFinished,
    SellExpired,
    BuyExpired,
}

impl MailKind {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "MARKETPLACE_BUYORDER_FINISHED_SUMMARY" => Some(Self::BuyFinished),
            "MARKETPLACE_SELLORDER_FINISHED_SUMMARY" => Some(Self::SellFinished),
            "MARKETPLACE_SELLORDER_EXPIRED_SUMMARY" | "BLACKMARKET_SELLORDER_EXPIRED_SUMMARY" => {
                Some(Self::SellExpired)
            }
            "MARKETPLACE_BUYORDER_EXPIRED_SUMMARY" => Some(Self::BuyExpired),
            _ => None,
        }
    }
}

#[derive(Clone, Serialize)]
struct Metadata {
    batch: uuid::Uuid,
    subject: String,
    mail_type: String,
    ticks: i64,
}

#[derive(Serialize)]
pub(crate) struct MarketMail {
    pub id: i64,
    metadata: Metadata,
    item_id: String,
    executed: i32,
    original: i32,
    gross_fp: i64,
    unit_fp: i64,
    refund_fp: i64,
    setup_fee_fp: i64,
    sale_tax_fp: i64,
    distance_fee_fp: i64,
    pub net_fp: i64,
}

impl MarketMail {
    pub fn date(&self, observed_at_ms: i64) -> Option<NaiveDate> {
        let ticks = self.metadata.ticks;
        let timestamp = if (1..=LAST_DOTNET_TICK).contains(&ticks) {
            DateTime::from_timestamp_millis((ticks - UNIX_EPOCH_TICKS).div_euclid(10_000))
        } else {
            DateTime::<Utc>::from_timestamp_millis(observed_at_ms)
        };
        timestamp.map(|date| date.date_naive())
    }
}

#[derive(Default)]
pub(super) struct MailCache {
    metadata: HashMap<i64, Metadata>,
}

impl MailCache {
    pub fn store(&mut self, params: &ParameterMap) {
        let Some(Protocol16Value::ByteArray(bytes)) = params.get(&0) else {
            return;
        };
        let Ok(bytes) = <[u8; 16]>::try_from(bytes.as_slice()) else {
            return;
        };
        let batch = uuid::Uuid::from_bytes_le(bytes);
        let (Some(ids), Some(subjects), Some(types), Some(ticks)) = (
            first_i64_list(params, &[3]),
            first_string_list(params, &[7]),
            first_string_list(params, &[11]),
            first_i64_list(params, &[12]),
        ) else {
            return;
        };
        for (((id, subject), mail_type), ticks) in
            ids.into_iter().zip(subjects).zip(types).zip(ticks)
        {
            if id > 0 {
                self.metadata.insert(
                    id,
                    Metadata {
                        batch,
                        subject,
                        mail_type,
                        ticks,
                    },
                );
            }
        }
    }

    pub fn read(&self, params: &ParameterMap) -> Option<MarketMail> {
        let id = first_i64(params, &[0])?;
        let metadata = self.metadata.get(&id)?;
        let kind = MailKind::parse(&metadata.mail_type)?;
        let mut fields = first_str(params, &[1])?.split('|');
        let executed: i32 = fields.next()?.trim().parse().ok()?;
        let second = fields.next()?.trim();
        let amount: i64 = fields.next()?.trim().parse().ok()?;
        let fourth = fields.next()?.trim();
        let sale = matches!(kind, MailKind::SellFinished | MailKind::SellExpired);
        let expired = matches!(kind, MailKind::BuyExpired | MailKind::SellExpired);
        let distance_fee_fp = if sale {
            0
        } else {
            fields
                .next()
                .filter(|s| !s.trim().is_empty())
                .map_or(Some(0i64), |s| s.trim().parse().ok())?
        };
        let (original, item_id, quoted_unit) = if expired {
            (second.parse::<i32>().ok()?, fourth, 0)
        } else {
            (executed, second, fourth.parse::<i64>().ok()?)
        };
        if item_id.is_empty()
            || executed < 0
            || original < executed
            || amount < 0
            || quoted_unit < 0
            || distance_fee_fp < 0
        {
            return None;
        }
        let (gross_fp, unit_fp, refund_fp) = if matches!(kind, MailKind::BuyExpired) {
            let pending = i64::from(original - executed);
            if pending <= 0 {
                return None;
            }
            // Match FixPoint's nearest-integer conversion with ties to even.
            let (whole, remainder) = (amount / pending, amount % pending);
            let unit = whole
                + i64::from(
                    remainder * 2 > pending || (remainder * 2 == pending && whole % 2 == 1),
                );
            (unit.checked_mul(i64::from(executed))?, unit, amount)
        } else {
            (amount, quoted_unit, 0)
        };
        if gross_fp == 0 && executed == 0 {
            return None;
        }

        let fee = |bps| crate::api::recipes::market_fees(gross_fp, bps);
        let setup_fee_fp = fee(250);
        let sale_tax_fp = if sale { fee(400) } else { 0 };
        let net_fp = if sale {
            gross_fp - setup_fee_fp - sale_tax_fp
        } else {
            -gross_fp
                .checked_add(setup_fee_fp)?
                .checked_add(distance_fee_fp)?
        };
        Some(MarketMail {
            id,
            metadata: metadata.clone(),
            item_id: item_id.to_owned(),
            executed,
            original,
            gross_fp,
            unit_fp,
            refund_fp,
            setup_fee_fp,
            sale_tax_fp,
            distance_fee_fp,
            net_fp,
        })
    }

    pub fn forget(&mut self, id: i64) {
        self.metadata.remove(&id);
    }
}

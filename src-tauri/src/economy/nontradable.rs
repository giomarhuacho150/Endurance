//! Redeemable value is personal and never a market quote or a chest obligation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Nontradable {
    SilverBag(i64),
    Tome,
}

pub(crate) fn nontradable(item_id: &str) -> Option<Nontradable> {
    let id = item_id.split('@').next()?.trim().to_ascii_uppercase();
    if id == "OVERGIVENTOMEMETA" || (id.contains("_SKILLBOOK_") && id.ends_with("_NONTRADABLE")) {
        return Some(Nontradable::Tome);
    }
    let tier = id.strip_suffix("_SILVERBAG_NONTRADABLE")?;
    // Bag of Silver consumable rewards, https://aomct.app/db/items/bag-of-silver
    // Unknown tiers are still bound. Never estimate a deduction for them.
    Some(Nontradable::SilverBag(match tier {
        "T1" => 1_000,
        "T2" => 2_000,
        "T3" => 5_000,
        "T4" => 10_000,
        "T5" => 20_000,
        "T6" => 50_000,
        "T7" => 100_000,
        "T8" => 200_000,
        _ => 0,
    }))
}

pub(crate) fn bag_silver(item_id: &str, quantity: i64) -> i64 {
    match nontradable(item_id) {
        Some(Nontradable::SilverBag(value)) => value.saturating_mul(quantity.max(0)),
        _ => 0,
    }
}

//! UpdateMoney is the authoritative debit. Action completions label a debit
//! in either packet order, never create a second charge. Pickup withholding
//! happens before the wallet credit and is accounted for separately.
use super::opcodes::{first_i64, first_string_list, PhotonEventsConfig};
use super::photon::PhotonMessage;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};

const PAIR_MS: i64 = 1_200;
const SCALE: i128 = 10_000;

#[derive(Default, Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SilverSpent {
    pub repairs: i64,
    pub purchases: i64,
    pub trades: i64,
    pub taxes: i64,
    pub other: i64,
    pub withheld: i64,
}

#[derive(Clone, Copy)]
enum Category {
    Repairs,
    Purchases,
    Trades,
    Taxes,
    Other,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct BuyOrder {
    id: i64,
    unit_price_silver: i64,
}

// A sale normally credits the net amount. The corresponding buy order and
// requested quantity give us the gross, without assuming the premium rate.
struct Sale {
    at: i64,
    gross: i64,
    confirmed: bool,
    credit: Option<i64>,
}

#[derive(Default)]
pub(super) struct Wallet {
    pickups: VecDeque<(i64, i64)>,
    orders: HashMap<i64, i64>,
    sale: Option<Sale>,
    balance: Option<i64>,
    trade: Option<(i64, i64)>,
    hints: VecDeque<(i64, Category, Option<i64>)>,
    unmatched: VecDeque<(i64, i64)>,
    spent: [i128; 5],
    withheld: i128,
}

impl Wallet {
    pub fn snapshot(&self) -> SilverSpent {
        let whole = |n: i128| (n / SCALE).min(i128::from(i64::MAX)) as i64;
        // Carry fractions across categories so the displayed rows sum to the debit.
        let mut sum = 0;
        let [repairs, purchases, trades, taxes, other] = self.spent.map(|amount| {
            let previous = whole(sum);
            sum += amount;
            whole(sum) - previous
        });
        let withheld = whole(self.withheld);
        SilverSpent {
            repairs,
            purchases,
            trades,
            taxes: taxes.saturating_add(withheld),
            other,
            withheld,
        }
    }

    // Distinct piles can pay identical amounts in the same frame.
    pub fn take_silver(&mut self, pickup: Option<(i64, i64)>, tax: i64) -> bool {
        if let Some(key) = pickup {
            if self.pickups.contains(&key) {
                return false;
            }
            if self.pickups.len() == 64 {
                self.pickups.pop_front();
            }
            self.pickups.push_back(key);
        }
        self.withheld += i128::from(tax);
        true
    }

    pub fn rebase(&mut self, balance: Option<i64>) {
        self.trade = None;
        self.balance = balance.filter(|v| *v >= 0);
        self.sale = None;
        self.orders.clear();
        self.pickups.clear();
        self.hints.clear();
        self.unmatched.clear();
    }

    pub fn reset(&mut self) {
        *self = Self {
            balance: self.balance,
            ..Self::default()
        };
    }

    fn settle_sale(&mut self) -> bool {
        let Some(Sale {
            confirmed: true,
            gross,
            credit: Some(net),
            ..
        }) = self.sale
        else {
            return false;
        };
        self.sale = None;
        if net <= 0 || net >= gross {
            return false;
        }
        self.spent[Category::Taxes as usize] += i128::from(gross - net);
        true
    }

    fn update_balance(&mut self, balance: i64, now: i64) -> bool {
        let Some(previous) = self.balance.replace(balance) else {
            return false;
        };
        if balance == previous {
            return false;
        }
        if balance > previous {
            if let Some(sale) = &mut self.sale {
                sale.credit.get_or_insert(balance - previous);
                return self.settle_sale();
            }
            return false;
        }
        if let Some(sale) = self.sale.take() {
            if sale.confirmed {
                self.spent[Category::Taxes as usize] += i128::from(previous - balance);
                return true;
            }
        }
        self.expire(now);
        let amount = previous - balance;
        // An exact trade amount is stronger evidence than a nearby action.
        let index = self
            .hints
            .iter()
            .position(|(_, _, v)| *v == Some(amount))
            .or_else(|| self.hints.iter().position(|(_, _, v)| v.is_none()));
        let category = index
            .and_then(|i| self.hints.remove(i))
            .map(|(_, kind, _)| kind)
            .unwrap_or_else(|| {
                self.unmatched.push_back((now, amount));
                Category::Other
            });
        self.spent[category as usize] += i128::from(amount);
        true
    }

    pub fn observe(
        &mut self,
        msg: &PhotonMessage,
        config: &PhotonEventsConfig,
        local: Option<i64>,
        now: i64,
    ) -> bool {
        let cfg = &config.silver_spent;
        let params = msg.parameters();
        let value = |key| first_i64(params, &[key]);
        let actor = || value(cfg.actor_key).is_some_and(|id| Some(id) == local);
        let code = msg.albion_code();
        if self
            .sale
            .as_ref()
            .is_some_and(|sale| now.saturating_sub(sale.at) > PAIR_MS)
        {
            self.sale = None;
        }
        if cfg.instant_sale_ops.contains(&code) {
            match msg {
                PhotonMessage::OperationRequest { .. } => {
                    let quote = value(cfg.order_id_key).and_then(|id| self.orders.get(&id));
                    let qty = value(cfg.sale_quantity_key).filter(|q| *q > 0);
                    self.sale = quote
                        .zip(qty)
                        .and_then(|(unit, qty)| unit.checked_mul(qty))
                        .map(|gross| Sale {
                            at: now,
                            gross,
                            confirmed: false,
                            credit: None,
                        });
                    return false;
                }
                PhotonMessage::OperationResponse { return_code, .. } => {
                    if *return_code != 0 {
                        self.sale = None;
                        return false;
                    }
                    if let Some(sale) = &mut self.sale {
                        sale.confirmed = true;
                        return self.settle_sale();
                    }
                }
                PhotonMessage::EventData { .. } => {}
            }
        }
        let mut expected = None;
        let category = match msg {
            PhotonMessage::OperationResponse {
                albion_code: code,
                return_code: 0,
                ..
            } => {
                if config.join_response.op_codes.contains(code) {
                    self.rebase(value(cfg.join_balance_key));
                    return false;
                } else if cfg.buy_order_list_ops.contains(code) {
                    self.orders = first_string_list(params, &[cfg.orders_key])
                        .unwrap_or_default()
                        .into_iter()
                        .filter_map(|json| serde_json::from_str::<BuyOrder>(&json).ok())
                        .filter(|order| order.id > 0 && order.unit_price_silver > 0)
                        .map(|order| (order.id, order.unit_price_silver))
                        .collect();
                    return false;
                } else if cfg.purchase_ops.contains(code) {
                    Category::Purchases
                } else if cfg.tax_ops.contains(code) || cfg.instant_sale_ops.contains(code) {
                    Category::Taxes
                } else if cfg.other_ops.contains(code) {
                    Category::Other
                } else {
                    return false;
                }
            }
            PhotonMessage::EventData {
                albion_code: code, ..
            } => {
                if cfg.balance_events.contains(code) && actor() {
                    let Some(balance) = value(cfg.balance_key).filter(|v| *v >= 0) else {
                        return false;
                    };
                    return self.update_balance(balance, now);
                } else if cfg.building_events.contains(code) && actor() {
                    match value(cfg.action_key) {
                        Some(action) if cfg.repair_actions.contains(&action) => Category::Repairs,
                        Some(action) if cfg.station_actions.contains(&action) => Category::Taxes,
                        Some(_) => Category::Other,
                        None => return false,
                    }
                } else if cfg.trade_update_events.contains(code) {
                    // Only the final offer matters. A trade can be changed or cancelled.
                    self.trade = value(cfg.trade_id_key).map(|id| {
                        let given = value(cfg.trade_local_key).unwrap_or_default().max(0);
                        let received = value(cfg.trade_partner_key).unwrap_or_default().max(0);
                        (id, given - received)
                    });
                    return false;
                } else if cfg.trade_events.contains(code) {
                    if let Some((_, debit)) = self
                        .trade
                        .take()
                        .filter(|(id, _)| Some(*id) == value(cfg.trade_id_key))
                    {
                        if debit <= 0 {
                            return false;
                        }
                        expected = Some(debit);
                    }
                    Category::Trades
                } else {
                    return false;
                }
            }
            _ => return false,
        };
        self.expire(now);
        let index = self
            .unmatched
            .iter()
            .rposition(|(_, amount)| expected.is_none_or(|v| v == *amount));
        if let Some((_, amount)) = index.and_then(|i| self.unmatched.remove(i)) {
            self.spent[Category::Other as usize] -= i128::from(amount);
            self.spent[category as usize] += i128::from(amount);
            return true;
        }
        self.hints.push_back((now, category, expected));
        false
    }

    fn expire(&mut self, now: i64) {
        self.unmatched
            .retain(|(at, _)| now.saturating_sub(*at) <= PAIR_MS);
        self.hints
            .retain(|(at, _, _)| now.saturating_sub(*at) <= PAIR_MS);
    }
}

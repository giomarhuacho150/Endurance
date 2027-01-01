//! Keep fixed-point amounts until the IPC snapshot. A confirmed trade carries
//! both legs even when UpdateMoney only reports a net (or unchanged) balance.
use super::opcodes::{batch_id, first_bool, first_i64, first_string_list, PhotonEventsConfig, TakeSilverMapping};
use super::photon::{ParameterMap, PhotonMessage, Protocol16Value};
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
    #[serde(default)]
    pub trade_received: i64,
    #[serde(default)]
    pub sale_net: i64,
    #[serde(default)]
    pub sale_tax: i64,
    #[serde(default)]
    pub setup_fees: i64,
    #[serde(default)]
    pub station_fees: i64,
    #[serde(default)]
    pub auto_respec: i64,
}

#[derive(Default, Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SilverPickupTotals {
    pub pre_tax_fp: i64,
    pub net_fp: i64,
    pub cluster_tax_fp: i64,
    pub guild_tax_fp: i64,
    pub alliance_penalty_fp: i64,
    pub premium: Option<bool>,
}

pub(super) struct TakeSilver {
    gross: i64,
    taxes: [i64; 3],
    premium: Option<bool>,
}

impl TakeSilver {
    pub fn parse(params: &ParameterMap, cfg: &TakeSilverMapping) -> Option<Self> {
        let gross = first_i64(params, &cfg.amount_keys).filter(|&amount| amount >= 0)?;
        let taxes = std::array::from_fn(|i| {
            cfg.tax_keys.get(i).and_then(|key| first_i64(params, &[*key])).unwrap_or(0).max(0)
        });
        let premium = first_bool(params, &[cfg.premium_key]);
        (gross > 0 || taxes != [0; 3]).then_some(Self { gross, taxes, premium })
    }

    pub fn net(&self) -> i64 {
        self.taxes.iter().fold(self.gross, |net, tax| net.saturating_sub(*tax)).max(0)
    }
}

#[derive(Default, Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReSpecPoints {
    pub balance_fp: Option<i64>,
    pub gained_fp: i64,
    pub paid_silver_fp: i64,
}

#[derive(Clone, Copy)]
enum Category {
    Repairs,
    Purchases,
    Trades,
    Taxes,
    Other,
    Station,
    Setup,
    SaleTax,
    AutoReSpec,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Quote {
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

struct Purchase {
    at: i64,
    code: i32,
    principal: i64,
    order: bool,
    confirmed: bool,
    debit: Option<i64>,
    refund: i64,
}

impl Purchase {
    fn matches(&self, amount: i64) -> bool {
        // The reservation includes 2.5%. Allow whole-silver rounding, but
        // never claim an unrelated larger withdrawal as an order fee.
        let fee = amount - self.principal;
        fee == 0 || (self.order && fee > 0 && fee.abs_diff(self.principal / 40) < SCALE as u64)
    }
}

#[derive(Default)]
pub(super) struct Wallet {
    pickups: VecDeque<(i64, i64)>,
    orders: HashMap<i64, i64>,
    sale: Option<Sale>,
    balance: Option<i64>,
    trade: Option<(i64, i64, i64, i64)>,
    last_trade: Option<i64>,
    received: i128,
    sale_net: i128,
    asks: HashMap<i64, i64>,
    purchases: VecDeque<Purchase>,
    station_fee: Option<(i64, i64)>,
    last_building: Option<i64>,
    last_repair_request: Option<i64>,
    repair_requests: VecDeque<(i64, Option<i64>)>,
    pub silver_pickups: SilverPickupTotals,
    pub respec: ReSpecPoints,
    // Already counted from the confirmation. Consume at most one later
    // UpdateMoney, whether the server reports the gross leg or net debit.
    reconciled: VecDeque<(i64, i64, i64)>,
    hints: VecDeque<(i64, Category, Option<i64>)>,
    unmatched: VecDeque<(i64, i64)>,
    spent: [i128; 9],
    withheld: i128,
}

impl Wallet {
    pub fn snapshot(&self) -> SilverSpent {
        let whole = |n: i128| (n / SCALE).min(i128::from(i64::MAX)) as i64;
        // Carry fractions across categories so the displayed rows sum to the debit.
        let mut sum = 0;
        let [repairs, purchases, trades, taxes, other, station_fees, setup_fees, sale_tax, auto_respec] =
            self.spent.map(|amount| {
                let previous = whole(sum);
                sum += amount;
                whole(sum) - previous
            });
        let withheld = whole(self.withheld);
        SilverSpent {
            repairs,
            purchases,
            trades,
            taxes: taxes
                .saturating_add(withheld)
                .saturating_add(station_fees)
                .saturating_add(setup_fees)
                .saturating_add(sale_tax),
            station_fees,
            setup_fees,
            sale_tax,
            trade_received: whole(self.received),
            sale_net: whole(self.sale_net),
            other,
            withheld,
            auto_respec,
        }
    }

    // Distinct piles can pay identical amounts in the same frame.
    pub fn take_silver(&mut self, pickup: Option<(i64, i64)>, silver: TakeSilver) -> bool {
        if let Some(key) = pickup {
            if self.pickups.contains(&key) {
                return false;
            }
            if self.pickups.len() == 64 {
                self.pickups.pop_front();
            }
            self.pickups.push_back(key);
        }
        let net = silver.net();
        self.withheld += i128::from(silver.gross - net);
        let totals = &mut self.silver_pickups;
        totals.pre_tax_fp = totals.pre_tax_fp.saturating_add(silver.gross);
        totals.net_fp = totals.net_fp.saturating_add(net);
        let [cluster, guild, alliance] = silver.taxes;
        totals.cluster_tax_fp = totals.cluster_tax_fp.saturating_add(cluster);
        totals.guild_tax_fp = totals.guild_tax_fp.saturating_add(guild);
        totals.alliance_penalty_fp = totals.alliance_penalty_fp.saturating_add(alliance);
        totals.premium = silver.premium;
        true
    }

    fn record_debit(&mut self, category: Category, amount: i64, now: i64) {
        self.expire(now);
        if let Some(i) = self.unmatched.iter().rposition(|&(_, v)| v == amount) {
            self.unmatched.remove(i);
            self.spent[Category::Other as usize] -= i128::from(amount);
        } else {
            self.reconciled.push_back((now, amount, amount));
        }
        self.spent[category as usize] += i128::from(amount);
    }

    fn update_respec(&mut self, params: &ParameterMap, now: i64) -> bool {
        if !matches!(params.get(&0), Some(Protocol16Value::Array(_) | Protocol16Value::IntArray(_))) {
            return false;
        }
        let Some(balance) = batch_id(params, &[0], 1).filter(|&balance| balance >= 0) else {
            return false;
        };
        let gained = first_i64(params, &[2]).unwrap_or(0).max(0);
        let paid = first_i64(params, &[3]).unwrap_or(0).max(0);
        let changed = self.respec.balance_fp != Some(balance) || gained > 0 || paid > 0;
        self.respec.balance_fp = Some(balance);
        self.respec.gained_fp = self.respec.gained_fp.saturating_add(gained);
        self.respec.paid_silver_fp = self.respec.paid_silver_fp.saturating_add(paid);
        if paid > 0 {
            self.record_debit(Category::AutoReSpec, paid, now);
        }
        changed
    }

    pub fn rebase(&mut self, balance: Option<i64>) {
        self.trade = None;
        self.last_trade = None;
        self.asks.clear();
        self.purchases.clear();
        self.station_fee = None;
        self.last_building = None;
        self.last_repair_request = None;
        self.repair_requests.clear();
        self.balance = balance.filter(|v| *v >= 0);
        self.sale = None;
        self.orders.clear();
        self.pickups.clear();
        self.reconciled.clear();
        self.hints.clear();
        self.unmatched.clear();
    }

    pub fn reset(&mut self) {
        *self = Self {
            balance: self.balance,
            respec: ReSpecPoints { balance_fp: self.respec.balance_fp, ..ReSpecPoints::default() },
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
        if net <= 0 || net > gross {
            return false;
        }
        self.sale_net += i128::from(net);
        self.spent[Category::SaleTax as usize] += i128::from(gross - net);
        true
    }

    // A filled limit order can return price improvements in several credits
    // between the initial reservation and the successful response.
    fn settle_purchase(&mut self, index: usize) -> bool {
        let p = &self.purchases[index];
        let Some(debit) = p.debit.filter(|_| p.confirmed) else {
            return false;
        };
        let Some(i) = self.unmatched.iter().position(|&(_, v)| v == debit) else {
            return false;
        };
        self.unmatched.remove(i);
        let p = self.purchases.remove(index).unwrap();
        self.spent[Category::Other as usize] -= i128::from(debit);
        self.spent[Category::Purchases as usize] += i128::from(p.principal - p.refund);
        self.spent[Category::Setup as usize] += i128::from(debit - p.principal);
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
            if let Some(order) = self.purchases.iter_mut().find(|p| {
                p.order
                    && p.debit.is_some()
                    && !p.confirmed
                    && balance - previous <= p.principal - p.refund
            }) {
                order.refund += balance - previous;
                return false;
            }
            if let Some(sale) = &mut self.sale {
                sale.credit.get_or_insert(balance - previous);
                return self.settle_sale();
            }
            return false;
        }
        self.expire(now);
        let amount = previous - balance;
        if let Some(i) = self
            .reconciled
            .iter()
            .position(|&(_, gross, net)| amount == gross || amount == net)
        {
            self.reconciled.remove(i);
            return false;
        }
        if let Some(i) = self
            .purchases
            .iter()
            .position(|p| p.debit.is_none() && p.matches(amount))
        {
            self.purchases[i].debit = Some(amount);
            self.spent[Category::Other as usize] += i128::from(amount);
            self.unmatched.push_back((now, amount));
            self.settle_purchase(i);
            return true;
        }
        // An exact station fee is stronger evidence than a nearby action.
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
        self.reconciled
            .retain(|(at, ..)| now.saturating_sub(*at) <= PAIR_MS);
        self.purchases
            .retain(|p| now.saturating_sub(p.at) <= PAIR_MS);
        if let PhotonMessage::OperationRequest { .. } = msg {
            if code == cfg.station_op {
                if value(2).is_some_and(|action| cfg.repair_actions.contains(&action)) {
                    let Some(fee) = value(cfg.station_fee_key).filter(|v| *v > 0) else {
                        return false;
                    };
                    if let Some(stamp) = value(0).filter(|&stamp| stamp > 0) {
                        if self.last_repair_request.replace(stamp) == Some(stamp) {
                            return false;
                        }
                    }
                    self.repair_requests.retain(|(at, _)| now.saturating_sub(*at) < 60_000);
                    self.repair_requests.push_back((now, value(1)));
                    self.record_debit(Category::Repairs, fee, now);
                    return true;
                }
                self.station_fee = value(cfg.station_fee_key)
                    .filter(|v| *v > 0)
                    .map(|fee| (now, fee));
            }
            let order = code == cfg.place_buy_op;
            let principal = if order {
                value(cfg.buy_price_key).zip(value(cfg.buy_quantity_key))
            } else if code == cfg.direct_buy_op {
                value(cfg.direct_order_key)
                    .and_then(|id| self.asks.get(&id).copied())
                    .zip(value(cfg.direct_quantity_key))
            } else {
                None
            };
            if let Some(principal) = principal
                .filter(|(price, q)| *price > 0 && *q > 0)
                .and_then(|(price, q)| price.checked_mul(q))
            {
                self.purchases.push_back(Purchase {
                    at: now,
                    code,
                    principal,
                    order,
                    confirmed: false,
                    debit: None,
                    refund: 0,
                });
            }
        }
        if let PhotonMessage::OperationResponse { return_code, .. } = msg {
            if let Some(i) = self
                .purchases
                .iter()
                .position(|p| p.code == code && !p.confirmed)
            {
                if *return_code != 0 {
                    self.purchases.remove(i);
                    return false;
                }
                self.purchases[i].confirmed = true;
                if !self.purchases[i].order && self.purchases[i].debit.is_none() {
                    let p = self.purchases.remove(i).unwrap();
                    self.spent[Category::Purchases as usize] += i128::from(p.principal);
                    self.reconciled.push_back((now, p.principal, p.principal));
                    return true;
                }
                return self.settle_purchase(i);
            }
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
                } else if cfg.buy_order_list_ops.contains(code)
                    || cfg.sell_order_list_ops.contains(code)
                {
                    let book = if cfg.sell_order_list_ops.contains(code) {
                        &mut self.asks
                    } else {
                        &mut self.orders
                    };
                    *book = first_string_list(params, &[cfg.orders_key])
                        .unwrap_or_default()
                        .into_iter()
                        .filter_map(|json| serde_json::from_str::<Quote>(&json).ok())
                        .filter(|order| order.id > 0 && order.unit_price_silver > 0)
                        .map(|order| (order.id, order.unit_price_silver))
                        .collect();
                    return false;
                } else if cfg.purchase_ops.contains(code) {
                    Category::Purchases
                } else if cfg.tax_ops.contains(code) {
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
                if *code == 84 {
                    return self.update_respec(params, now);
                } else if cfg.balance_events.contains(code) && actor() {
                    let Some(balance) = value(cfg.balance_key).filter(|v| *v >= 0) else {
                        return false;
                    };
                    return self.update_balance(balance, now);
                } else if cfg.building_events.contains(code) && actor() {
                    if let Some(stamp) = value(cfg.building_timestamp_key) {
                        if self.last_building.replace(stamp) == Some(stamp) {
                            return false;
                        }
                    }
                    match value(cfg.action_key) {
                        Some(action) if cfg.repair_actions.contains(&action) => {
                            let building = value(2);
                            if let Some(i) = self.repair_requests.iter().position(|&(at, id)| {
                                now.saturating_sub(at) < 60_000 && (id.is_none() || building.is_none() || id == building)
                            }) {
                                self.repair_requests.remove(i);
                                return false;
                            }
                            Category::Repairs
                        }
                        Some(action) if cfg.station_actions.contains(&action) => {
                            expected = self
                                .station_fee
                                .take()
                                .filter(|(at, _)| now.saturating_sub(*at) < 60_000)
                                .map(|(_, fee)| fee);
                            Category::Station
                        }
                        Some(_) => Category::Other,
                        None => return false,
                    }
                } else if cfg.trade_update_events.contains(code) {
                    let Some(id) = value(cfg.trade_id_key) else {
                        return false;
                    };
                    let revision = value(cfg.trade_revision_key).unwrap_or_default();
                    if self
                        .trade
                        .is_some_and(|(prev, r, _, _)| prev == id && r > revision)
                    {
                        return false;
                    }
                    let given = value(cfg.trade_local_key).unwrap_or_default().max(0);
                    let received = value(cfg.trade_partner_key).unwrap_or_default().max(0);
                    self.trade = Some((id, revision, given, received));
                    return false;
                } else if cfg.trade_cancel_events.contains(code) {
                    if self
                        .trade
                        .is_some_and(|(id, ..)| Some(id) == value(cfg.trade_id_key))
                    {
                        self.trade = None;
                    }
                    return false;
                } else if cfg.trade_events.contains(code) {
                    let Some(id) = value(cfg.trade_id_key) else {
                        return false;
                    };
                    if self.last_trade.replace(id) == Some(id) {
                        return false;
                    }
                    if let Some((offer, _, given, received)) = self.trade {
                        if offer != id {
                            return false;
                        }
                        self.trade = None;
                        self.received += i128::from(received);
                        self.spent[Category::Trades as usize] += i128::from(given);
                        self.expire(now);
                        // The server can transfer both legs separately, in either order.
                        let net = given - received;
                        if let Some(i) = self
                            .unmatched
                            .iter()
                            .rposition(|&(_, v)| v == given || v == net)
                        {
                            let (_, amount) = self.unmatched.remove(i).unwrap();
                            self.spent[Category::Other as usize] -= i128::from(amount);
                        } else if given > 0 {
                            self.reconciled.push_back((now, given, net));
                        }
                        return given > 0 || received > 0;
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

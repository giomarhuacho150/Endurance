use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::core::guild_profile::{ActivityProfile, FineDestination};

pub const BPS_DENOMINATOR: i128 = 10_000;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum SplitError {
    #[error("No hay participantes para calcular el split")]
    NoParticipants,
    #[error("Monto de plata negativo no permitido en {field}: {value}")]
    NegativeSilver { field: &'static str, value: i64 },
    #[error("Porcentaje en puntos básicos inválido en {field}: {value} (debe ser 0..=10000)")]
    InvalidBasisPoints { field: &'static str, value: u32 },
    #[error(
        "El fondo neto tras gastos e impuesto ({available}) no alcanza para cubrir los pagos fijos ({required})"
    )]
    InsufficientPoolForFixedPay { available: i64, required: i64 },
    #[error(
        "Hay plata en el fondo ponderado ({remaining_pool}) pero ningún participante ponderado tiene peso y minutos > 0"
    )]
    NoWeightedParticipants { remaining_pool: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ValuationMode {
    /// Tab estimated value with discount in basis points (default 2000 = -20%).
    TabDiscount {
        estimated_tab_silver: i64,
        discount_bps: u32,
    },
    /// Exact closed sale price with no automatic discount.
    ManualClosedPrice { closed_silver: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RepairsOrder {
    #[default]
    #[serde(alias = "after_expenses")]
    BeforeTax,
    #[serde(alias = "effective_gross")]
    AfterTax,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RoleBonus {
    #[default]
    None,
    Percent {
        bps: u32,
    },
    Fixed {
        amount_silver: i64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitExpense {
    pub label: String,
    pub amount_silver: i64,
    pub reimburse_to: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ParticipantPayMode {
    /// Proportional share weighted by role (`weight_bps`, where 10_000 = 1.00x) and `minutes_played`.
    WeightedShare {
        weight_bps: u32,
        minutes_played: u32,
    },
    /// Fixed payout (e.g. WB / Ava Scout) reserved before dividing the weighted pool.
    FixedPay { amount_silver: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParticipantFine {
    #[serde(default)]
    pub percent_bps: u32,
    pub reason: String,
    pub amount_silver: i64,
}

/// Older saved splits used combat classes for their weighted members.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticipantRole {
    #[serde(
        alias = "Tank",
        alias = "Healer",
        alias = "Support",
        alias = "DPS",
        alias = "Member"
    )]
    Member,
    #[serde(alias = "Caller", alias = "Shotcaller")]
    Caller,
    #[serde(alias = "Scout")]
    Scout,
    Excluded,
}

impl ParticipantRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Member => "member",
            Self::Caller => "caller",
            Self::Scout => "scout",
            Self::Excluded => "excluded",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitParticipantInput {
    pub player_name: String,
    pub role: ParticipantRole,
    pub pay_mode: ParticipantPayMode,
    #[serde(default)]
    pub fines: Vec<ParticipantFine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitInput {
    pub session_title: String,
    pub activity: ActivityProfile,
    pub valuation: ValuationMode,
    #[serde(default)]
    pub expenses: Vec<SplitExpense>,
    pub guild_tax_bps: u32,
    #[serde(default, alias = "tax_base")]
    pub repairs_order: RepairsOrder,
    #[serde(default)]
    pub caller_bonus: RoleBonus,
    #[serde(default)]
    pub scout_bonus: RoleBonus,
    #[serde(default)]
    pub fine_destination: FineDestination,
    pub participants: Vec<SplitParticipantInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParticipantPayout {
    pub player_name: String,
    pub role: ParticipantRole,
    pub is_fixed_pay: bool,
    pub weight_bps: u32,
    pub minutes_played: u32,
    pub share_ratio_bps: u32,
    pub base_payout_silver: i64,
    pub role_bonus_silver: i64,
    pub fine_bonus_silver: i64,
    pub fines_applied_silver: i64,
    pub unpaid_fine_debt_silver: i64,
    pub net_payout_silver: i64,
    pub fine_reasons: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitResult {
    pub session_title: String,
    pub activity: ActivityProfile,
    pub raw_estimated_silver: i64,
    pub tab_discount_silver: i64,
    pub tab_discount_bps: u32,
    pub effective_gross_silver: i64,
    pub expenses_total_silver: i64,
    pub guild_tax_bps: u32,
    pub guild_tax_silver: i64,
    pub uncovered_expenses_silver: i64,
    pub caller_bonus_silver: i64,
    pub scout_bonus_silver: i64,
    pub net_after_expenses_silver: i64,
    pub total_deductions_silver: i64,
    pub scout_count: i64,
    pub per_scout_bonus_silver: i64,
    pub base_per_person_silver: i64,
    pub fixed_pay_total_silver: i64,
    pub weighted_pool_silver: i64,
    pub fines_collected_silver: i64,
    pub fines_to_guild_silver: i64,
    pub fines_redistributed_silver: i64,
    pub rounding_remainder_silver: i64,
    pub total_guild_silver: i64,
    pub total_players_payout_silver: i64,
    pub fine_destination: FineDestination,
    pub payouts: Vec<ParticipantPayout>,
    pub warnings: Vec<String>,
}

fn percentage(pool: i64, bps: u32) -> i64 {
    (i128::from(pool) * i128::from(bps) / BPS_DENOMINATOR) as i64
}

/// Largest fractional shares receive one silver first. Stable ties follow roster order.
fn allocate(pool: i64, units: &[i128]) -> Vec<i64> {
    let total: i128 = units.iter().sum();
    let mut shares = vec![0; units.len()];
    if pool == 0 || total == 0 {
        return shares;
    }
    let mut remainder = pool;
    let mut fractions = Vec::new();
    for (i, &weight) in units.iter().enumerate() {
        let product = i128::from(pool) * weight;
        shares[i] = (product / total) as i64;
        remainder -= shares[i];
        if product % total != 0 {
            fractions.push((i, product % total));
        }
    }
    fractions.sort_by_key(|&(_, fraction)| std::cmp::Reverse(fraction));
    for (i, _) in fractions.into_iter().take(remainder as usize) {
        shares[i] += 1;
    }
    shares
}

fn role_pool(bonus: RoleBonus, count: i64, pool: i64) -> Result<i64, SplitError> {
    if count == 0 {
        return Ok(0);
    }
    match bonus {
        RoleBonus::None => Ok(0),
        RoleBonus::Percent { bps } if bps <= 10_000 => Ok(percentage(pool, bps)),
        RoleBonus::Percent { bps } => Err(SplitError::InvalidBasisPoints {
            field: "role_bonus.bps",
            value: bps,
        }),
        RoleBonus::Fixed { amount_silver } if amount_silver < 0 => {
            Err(SplitError::NegativeSilver {
                field: "role_bonus.amount_silver",
                value: amount_silver,
            })
        }
        RoleBonus::Fixed { amount_silver } => {
            amount_silver
                .checked_mul(count)
                .ok_or(SplitError::InsufficientPoolForFixedPay {
                    available: pool,
                    required: i64::MAX,
                })
        }
    }
}

/// Deterministic integer (`i64` / `i128`) Albion guild loot split calculator.
///
/// Guarantees the exact conservation-of-silver invariant for every successful split:
/// `effective_gross_silver == expenses_total_silver + total_guild_silver + total_players_payout_silver`.
pub fn calculate_split(input: &SplitInput) -> Result<SplitResult, SplitError> {
    if input
        .participants
        .iter()
        .all(|p| p.role == ParticipantRole::Excluded)
    {
        return Err(SplitError::NoParticipants);
    }
    if input.guild_tax_bps > 10_000 {
        return Err(SplitError::InvalidBasisPoints {
            field: "guild_tax_bps",
            value: input.guild_tax_bps,
        });
    }

    // 1. Valuation: TabDiscount (-20% etc.) or ManualClosedPrice.
    let (raw_estimated_silver, tab_discount_bps, tab_discount_silver, effective_gross_silver) =
        match input.valuation {
            ValuationMode::TabDiscount {
                estimated_tab_silver,
                discount_bps,
            } => {
                if estimated_tab_silver < 0 {
                    return Err(SplitError::NegativeSilver {
                        field: "estimated_tab_silver",
                        value: estimated_tab_silver,
                    });
                }
                if discount_bps > 10_000 {
                    return Err(SplitError::InvalidBasisPoints {
                        field: "discount_bps",
                        value: discount_bps,
                    });
                }
                let effective = ((estimated_tab_silver as i128)
                    * (BPS_DENOMINATOR - discount_bps as i128)
                    / BPS_DENOMINATOR) as i64;
                let discount_amount = estimated_tab_silver - effective;
                (
                    estimated_tab_silver,
                    discount_bps,
                    discount_amount,
                    effective,
                )
            }
            ValuationMode::ManualClosedPrice { closed_silver } => {
                if closed_silver < 0 {
                    return Err(SplitError::NegativeSilver {
                        field: "closed_silver",
                        value: closed_silver,
                    });
                }
                (closed_silver, 0, 0, closed_silver)
            }
        };

    // 2. Prior expenses (repairs, maps, food, transport).
    let mut expenses_total_silver: i64 = 0;
    for expense in &input.expenses {
        if expense.amount_silver < 0 {
            return Err(SplitError::NegativeSilver {
                field: "expense.amount_silver",
                value: expense.amount_silver,
            });
        }
        expenses_total_silver = expenses_total_silver.saturating_add(expense.amount_silver);
    }

    let mut warnings = Vec::new();
    // A gross-based tax is paid first. Only covered costs enter the ledger.
    let requested = expenses_total_silver;
    let tax_subject = match input.repairs_order {
        RepairsOrder::BeforeTax => (effective_gross_silver - requested).max(0),
        RepairsOrder::AfterTax => effective_gross_silver,
    };
    let guild_tax_silver = percentage(tax_subject, input.guild_tax_bps);
    expenses_total_silver = requested.min(effective_gross_silver - guild_tax_silver);
    let uncovered_expenses_silver = requested - expenses_total_silver;
    if uncovered_expenses_silver > 0 {
        warnings.push(format!(
            "Gastos sin cubrir: {uncovered_expenses_silver} de plata."
        ));
    }
    let distributable_after_tax = effective_gross_silver - guild_tax_silver - expenses_total_silver;

    // Validate participants, compute fixed pay total and weighted units.
    let mut fixed_pay_total_silver: i64 = 0;
    let mut share_units: Vec<i128> = Vec::with_capacity(input.participants.len());
    let mut total_units: i128 = 0;

    for p in &input.participants {
        if p.role == ParticipantRole::Excluded {
            share_units.push(0);
            continue;
        }
        for fine in &p.fines {
            if fine.percent_bps > 10_000 {
                return Err(SplitError::InvalidBasisPoints {
                    field: "fine.percent_bps",
                    value: fine.percent_bps,
                });
            }
            if fine.amount_silver < 0 {
                return Err(SplitError::NegativeSilver {
                    field: "fine.amount_silver",
                    value: fine.amount_silver,
                });
            }
        }
        match p.pay_mode {
            ParticipantPayMode::FixedPay { amount_silver } => {
                if amount_silver < 0 {
                    return Err(SplitError::NegativeSilver {
                        field: "fixed_pay.amount_silver",
                        value: amount_silver,
                    });
                }
                fixed_pay_total_silver = fixed_pay_total_silver.checked_add(amount_silver).ok_or(
                    SplitError::InsufficientPoolForFixedPay {
                        available: distributable_after_tax,
                        required: i64::MAX,
                    },
                )?;
                share_units.push(0);
            }
            ParticipantPayMode::WeightedShare {
                weight_bps,
                minutes_played,
            } => {
                let units = (weight_bps as i128) * (minutes_played as i128);
                total_units += units;
                share_units.push(units);
            }
        }
    }

    // Percentages are independent pools on the same post-cost, post-tax amount.
    let role_units = |role| {
        input
            .participants
            .iter()
            .map(|p| i128::from(p.role == role))
            .collect::<Vec<_>>()
    };
    let callers = role_units(ParticipantRole::Caller);
    let scouts = role_units(ParticipantRole::Scout);
    let caller_bonus_silver = role_pool(
        input.caller_bonus,
        callers.iter().sum::<i128>() as i64,
        distributable_after_tax,
    )?;
    let scout_count = scouts.iter().sum::<i128>() as i64;
    let scout_bonus_silver = role_pool(input.scout_bonus, scout_count, distributable_after_tax)?;
    let reserved = i128::from(fixed_pay_total_silver)
        + i128::from(caller_bonus_silver)
        + i128::from(scout_bonus_silver);
    if reserved > i128::from(distributable_after_tax) {
        return Err(SplitError::InsufficientPoolForFixedPay {
            available: distributable_after_tax,
            required: reserved.min(i128::from(i64::MAX)) as i64,
        });
    }
    let weighted_pool_silver = distributable_after_tax - reserved as i64;
    if weighted_pool_silver > 0 && total_units == 0 {
        return Err(SplitError::NoWeightedParticipants {
            remaining_pool: weighted_pool_silver,
        });
    }

    let caller_shares = allocate(caller_bonus_silver, &callers);
    let scout_shares = allocate(scout_bonus_silver, &scouts);
    let mut pre_fine_payouts = allocate(weighted_pool_silver, &share_units);
    let base_per_person_silver =
        weighted_pool_silver / (share_units.iter().filter(|&&u| u > 0).count() as i64).max(1);
    for (idx, p) in input.participants.iter().enumerate() {
        if p.role == ParticipantRole::Excluded {
            continue;
        }
        if let ParticipantPayMode::FixedPay { amount_silver } = p.pay_mode {
            pre_fine_payouts[idx] = amount_silver;
        }
        pre_fine_payouts[idx] += caller_shares[idx] + scout_shares[idx];
    }

    // Individual fines and configurable destination (GuildFund vs RedistributeToParty).
    let mut fines_applied: Vec<i64> = Vec::with_capacity(input.participants.len());
    let mut unpaid_debts: Vec<i64> = Vec::with_capacity(input.participants.len());
    let mut fine_reasons_list: Vec<Vec<String>> = Vec::with_capacity(input.participants.len());
    let mut fines_collected_silver: i64 = 0;

    for (idx, p) in input.participants.iter().enumerate() {
        let requested_fine: i64 = p
            .fines
            .iter()
            .filter(|_| p.role != ParticipantRole::Excluded)
            .map(|f| {
                f.amount_silver
                    .saturating_add(percentage(pre_fine_payouts[idx], f.percent_bps))
            })
            .fold(0i64, i64::saturating_add);
        let applied = requested_fine.min(pre_fine_payouts[idx]);
        let debt = requested_fine - applied;
        if debt > 0 {
            warnings.push(format!(
                "{}: la multa ({requested_fine}) excede su pago base ({}); queda deuda pendiente de {debt}.",
                p.player_name, pre_fine_payouts[idx]
            ));
        }
        fines_applied.push(applied);
        unpaid_debts.push(debt);
        fine_reasons_list.push(
            p.fines
                .iter()
                .filter(|f| {
                    p.role != ParticipantRole::Excluded
                        && (f.amount_silver > 0 || f.percent_bps > 0)
                })
                .map(|f| {
                    if f.percent_bps > 0 {
                        format!("{} ({}%)", f.reason.trim(), f.percent_bps as f64 / 100.0)
                    } else if f.reason.trim().is_empty() {
                        format!("{}", f.amount_silver)
                    } else {
                        format!("{} ({})", f.reason.trim(), f.amount_silver)
                    }
                })
                .collect(),
        );
        fines_collected_silver = fines_collected_silver.saturating_add(applied);
    }

    let mut fine_bonuses: Vec<i64> = vec![0; input.participants.len()];
    let mut fines_to_guild_silver: i64 = 0;
    let mut fines_redistributed_silver: i64 = 0;

    match input.fine_destination {
        FineDestination::GuildFund => {
            fines_to_guild_silver = fines_collected_silver;
        }
        FineDestination::RedistributeToParty => {
            if fines_collected_silver > 0 {
                // Eligible recipients: weighted participants with zero fines requested.
                let eligible: Vec<_> = share_units
                    .iter()
                    .enumerate()
                    .map(|(i, &units)| {
                        if fines_applied[i] == 0 && unpaid_debts[i] == 0 {
                            units
                        } else {
                            0
                        }
                    })
                    .collect();
                if eligible.iter().any(|&u| u > 0) {
                    fine_bonuses = allocate(fines_collected_silver, &eligible);
                    fines_redistributed_silver = fines_collected_silver;
                } else {
                    // Fallback: if all weighted participants were fined, route to guild fund cleanly.
                    fines_to_guild_silver = fines_collected_silver;
                    warnings.push(
                        "Todos los participantes ponderados tienen multa; las multas recaudadas pasan al fondo del gremio."
                            .to_string(),
                    );
                }
            }
        }
    }

    // Assemble final deterministic payouts.
    let mut payouts = Vec::with_capacity(input.participants.len());
    let mut total_players_payout_silver: i64 = 0;

    for (idx, p) in input.participants.iter().enumerate() {
        let (is_fixed_pay, weight_bps, minutes_played) = match p.pay_mode {
            ParticipantPayMode::FixedPay { .. } => (true, 0, 0),
            ParticipantPayMode::WeightedShare {
                weight_bps,
                minutes_played,
            } => (false, weight_bps, minutes_played),
        };
        let share_ratio_bps = if !is_fixed_pay && total_units > 0 {
            ((share_units[idx] * BPS_DENOMINATOR) / total_units) as u32
        } else {
            0
        };
        let role_bonus_silver = caller_shares[idx] + scout_shares[idx];
        let net_payout = pre_fine_payouts[idx] - fines_applied[idx] + fine_bonuses[idx];
        total_players_payout_silver = total_players_payout_silver.saturating_add(net_payout);

        payouts.push(ParticipantPayout {
            player_name: p.player_name.clone(),
            role: p.role,
            is_fixed_pay,
            weight_bps,
            minutes_played,
            share_ratio_bps,
            base_payout_silver: pre_fine_payouts[idx] - role_bonus_silver,
            role_bonus_silver,
            fine_bonus_silver: fine_bonuses[idx],
            fines_applied_silver: fines_applied[idx],
            unpaid_fine_debt_silver: unpaid_debts[idx],
            net_payout_silver: net_payout,
            fine_reasons: fine_reasons_list[idx].clone(),
        });
    }

    let total_guild_silver = guild_tax_silver + fines_to_guild_silver;
    debug_assert_eq!(
        effective_gross_silver,
        expenses_total_silver + total_guild_silver + total_players_payout_silver
    );

    Ok(SplitResult {
        session_title: input.session_title.clone(),
        activity: input.activity,
        raw_estimated_silver,
        tab_discount_silver,
        tab_discount_bps,
        effective_gross_silver,
        expenses_total_silver,
        guild_tax_bps: input.guild_tax_bps,
        guild_tax_silver,
        fixed_pay_total_silver,
        weighted_pool_silver,
        fines_collected_silver,
        fines_to_guild_silver,
        fines_redistributed_silver,
        rounding_remainder_silver: 0,
        uncovered_expenses_silver,
        caller_bonus_silver,
        scout_bonus_silver,
        net_after_expenses_silver: effective_gross_silver - expenses_total_silver,
        total_deductions_silver: expenses_total_silver + total_guild_silver,
        scout_count,
        per_scout_bonus_silver: scout_bonus_silver / scout_count.max(1),
        base_per_person_silver,
        total_guild_silver,
        total_players_payout_silver,
        fine_destination: if fines_to_guild_silver > 0 {
            FineDestination::GuildFund
        } else {
            input.fine_destination
        },
        payouts,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wb_base_participants() -> Vec<SplitParticipantInput> {
        vec![
            // Scout with fixed pay 1.5M
            SplitParticipantInput {
                player_name: "ScoutEye".to_string(),
                role: ParticipantRole::Scout,
                pay_mode: ParticipantPayMode::FixedPay {
                    amount_silver: 1_500_000,
                },
                fines: vec![],
            },
            // Caller with 1.2x weight, full 60 minutes
            SplitParticipantInput {
                player_name: "CallerRex".to_string(),
                role: ParticipantRole::Caller,
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 12_000,
                    minutes_played: 60,
                },
                fines: vec![],
            },
            // Tank full 60 minutes, 1.0x weight
            SplitParticipantInput {
                player_name: "TankIron".to_string(),
                role: ParticipantRole::Member,
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 60,
                },
                fines: vec![],
            },
            // Healer rotated in halfway: 30 minutes, 1.0x weight
            SplitParticipantInput {
                player_name: "HealLuna".to_string(),
                role: ParticipantRole::Member,
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 30,
                },
                fines: vec![],
            },
            // DPS full 60 minutes, fined 500k for pulling boss early
            SplitParticipantInput {
                player_name: "DpsZed".to_string(),
                role: ParticipantRole::Member,
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 60,
                },
                fines: vec![ParticipantFine {
                    percent_bps: 0,
                    reason: "Pull temprano en WB".to_string(),
                    amount_silver: 500_000,
                }],
            },
        ]
    }

    #[test]
    fn world_boss_split_with_tab_discount_20_scouts_minutes_and_guild_fines() {
        // Tab estimated 50M with -20% tab discount -> 40M effective gross
        // Prior expenses: 2M (repairs + consumables) -> 38M after expenses
        // Guild tax 10% -> 3.8M tax -> 34.2M distributable
        // Scout fixed pay: 1.5M -> 32.7M weighted pool
        // Weighted units:
        //   CallerRex: 12_000 * 60 = 720_000
        //   TankIron:  10_000 * 60 = 600_000
        //   HealLuna:  10_000 * 30 = 300_000
        //   DpsZed:    10_000 * 60 = 600_000
        //   Total units = 2_220_000
        let input = SplitInput {
            session_title: "WB Lymhurst 20:00 UTC".to_string(),
            activity: ActivityProfile::WorldBoss,
            valuation: ValuationMode::TabDiscount {
                estimated_tab_silver: 50_000_000,
                discount_bps: 2000,
            },
            expenses: vec![
                SplitExpense {
                    label: "Reparación Tanques".to_string(),
                    amount_silver: 1_200_000,
                    reimburse_to: Some("TankIron".to_string()),
                },
                SplitExpense {
                    label: "Comida y pociones".to_string(),
                    amount_silver: 800_000,
                    reimburse_to: Some("CallerRex".to_string()),
                },
            ],
            guild_tax_bps: 1000,
            repairs_order: RepairsOrder::BeforeTax,
            caller_bonus: Default::default(),
            scout_bonus: Default::default(),
            fine_destination: FineDestination::GuildFund,
            participants: wb_base_participants(),
        };

        let res = calculate_split(&input).expect("WB split should succeed");

        assert_eq!(res.raw_estimated_silver, 50_000_000);
        assert_eq!(res.tab_discount_silver, 10_000_000);
        assert_eq!(res.effective_gross_silver, 40_000_000);
        assert_eq!(res.expenses_total_silver, 2_000_000);
        assert_eq!(res.guild_tax_silver, 3_800_000);
        assert_eq!(res.fixed_pay_total_silver, 1_500_000);
        assert_eq!(res.weighted_pool_silver, 32_700_000);
        assert_eq!(res.fines_collected_silver, 500_000);
        assert_eq!(res.fines_to_guild_silver, 500_000);
        assert_eq!(res.fines_redistributed_silver, 0);

        // Verify Scout got exact fixed pay
        let scout = res
            .payouts
            .iter()
            .find(|p| p.player_name == "ScoutEye")
            .unwrap();
        assert!(scout.is_fixed_pay);
        assert_eq!(scout.net_payout_silver, 1_500_000);

        // Tank (60m) must receive exactly 2x Healer (30m) up to 1 silver rounding
        let tank = res
            .payouts
            .iter()
            .find(|p| p.player_name == "TankIron")
            .unwrap();
        let heal = res
            .payouts
            .iter()
            .find(|p| p.player_name == "HealLuna")
            .unwrap();
        assert_eq!(tank.base_payout_silver, 8_837_838);
        assert_eq!(heal.base_payout_silver, 4_418_919);
        assert!((tank.base_payout_silver - 2 * heal.base_payout_silver).abs() <= 1);

        // DpsZed has same base payout as TankIron minus 500k fine
        let dps = res
            .payouts
            .iter()
            .find(|p| p.player_name == "DpsZed")
            .unwrap();
        assert_eq!(dps.base_payout_silver, tank.base_payout_silver);
        assert_eq!(dps.fines_applied_silver, 500_000);
        assert_eq!(dps.net_payout_silver, tank.base_payout_silver - 500_000);

        // Exact conservation of silver invariant (zero leakage!)
        assert_eq!(
            res.effective_gross_silver,
            res.expenses_total_silver + res.total_guild_silver + res.total_players_payout_silver
        );
    }

    #[test]
    fn world_boss_split_redistributes_fines_proportionally_to_party() {
        let input = SplitInput {
            session_title: "WB Redistribucion Multas".to_string(),
            activity: ActivityProfile::WorldBoss,
            valuation: ValuationMode::TabDiscount {
                estimated_tab_silver: 50_000_000,
                discount_bps: 2000,
            },
            expenses: vec![],
            guild_tax_bps: 1000,
            repairs_order: RepairsOrder::BeforeTax,
            caller_bonus: Default::default(),
            scout_bonus: Default::default(),
            fine_destination: FineDestination::RedistributeToParty,
            participants: wb_base_participants(),
        };

        let res = calculate_split(&input).expect("redistributed split should succeed");
        assert_eq!(res.fines_collected_silver, 500_000);
        assert_eq!(res.fines_to_guild_silver, 0);
        assert!(res.fines_redistributed_silver > 499_990);

        let dps = res
            .payouts
            .iter()
            .find(|p| p.player_name == "DpsZed")
            .unwrap();
        assert_eq!(dps.fine_bonus_silver, 0);

        let tank = res
            .payouts
            .iter()
            .find(|p| p.player_name == "TankIron")
            .unwrap();
        let heal = res
            .payouts
            .iter()
            .find(|p| p.player_name == "HealLuna")
            .unwrap();
        assert!(tank.fine_bonus_silver > heal.fine_bonus_silver);

        // Exact conservation of silver invariant holds!
        assert_eq!(
            res.effective_gross_silver,
            res.expenses_total_silver + res.total_guild_silver + res.total_players_payout_silver
        );
    }

    #[test]
    fn manual_closed_price_and_fine_exceeding_payout_preserves_invariant() {
        let input = SplitInput {
            session_title: "Gankeo Nocturno".to_string(),
            activity: ActivityProfile::Ganking,
            valuation: ValuationMode::ManualClosedPrice {
                closed_silver: 2_000_000,
            },
            expenses: vec![],
            guild_tax_bps: 500, // 100_000
            repairs_order: RepairsOrder::BeforeTax,
            caller_bonus: Default::default(),
            scout_bonus: Default::default(),
            fine_destination: FineDestination::GuildFund,
            participants: vec![
                SplitParticipantInput {
                    player_name: "GankerA".to_string(),
                    role: ParticipantRole::Member,
                    pay_mode: ParticipantPayMode::WeightedShare {
                        weight_bps: 10_000,
                        minutes_played: 60,
                    },
                    fines: vec![ParticipantFine {
                        percent_bps: 0,
                        reason: "Combate sin loot-split".to_string(),
                        amount_silver: 1_200_000, // exceeds 950k base payout
                    }],
                },
                SplitParticipantInput {
                    player_name: "GankerB".to_string(),
                    role: ParticipantRole::Member,
                    pay_mode: ParticipantPayMode::WeightedShare {
                        weight_bps: 10_000,
                        minutes_played: 60,
                    },
                    fines: vec![],
                },
            ],
        };

        let res = calculate_split(&input).expect("split should succeed");
        assert_eq!(res.tab_discount_silver, 0);
        assert_eq!(res.effective_gross_silver, 2_000_000);
        assert_eq!(res.payouts[0].base_payout_silver, 950_000);
        assert_eq!(res.payouts[0].net_payout_silver, 0);
        assert_eq!(res.payouts[0].fines_applied_silver, 950_000);
        assert_eq!(res.payouts[0].unpaid_fine_debt_silver, 250_000);
        assert_eq!(res.payouts[1].net_payout_silver, 950_000);
        assert_eq!(res.warnings.len(), 1);
        assert_eq!(
            res.effective_gross_silver,
            res.expenses_total_silver + res.total_guild_silver + res.total_players_payout_silver
        );
    }

    #[test]
    fn rejects_insufficient_pool_for_scouts_fixed_pay() {
        let input = SplitInput {
            session_title: "Ava Fallida".to_string(),
            activity: ActivityProfile::Avalonian,
            valuation: ValuationMode::ManualClosedPrice {
                closed_silver: 1_000_000,
            },
            expenses: vec![],
            guild_tax_bps: 1000, // leaves 900k
            repairs_order: RepairsOrder::BeforeTax,
            caller_bonus: Default::default(),
            scout_bonus: Default::default(),
            fine_destination: FineDestination::GuildFund,
            participants: vec![SplitParticipantInput {
                player_name: "ScoutOne".to_string(),
                role: ParticipantRole::Scout,
                pay_mode: ParticipantPayMode::FixedPay {
                    amount_silver: 1_500_000,
                },
                fines: vec![],
            }],
        };

        let err = calculate_split(&input).unwrap_err();
        assert_eq!(
            err,
            SplitError::InsufficientPoolForFixedPay {
                available: 900_000,
                required: 1_500_000,
            }
        );
    }
    fn equal_split(count: usize) -> SplitInput {
        SplitInput {
            session_title: "Repartir Loot".into(),
            activity: ActivityProfile::WorldBoss,
            valuation: ValuationMode::ManualClosedPrice {
                closed_silver: 86_422,
            },
            expenses: vec![SplitExpense {
                label: "Repairs".into(),
                amount_silver: 30_000,
                reimburse_to: None,
            }],
            repairs_order: RepairsOrder::BeforeTax,
            guild_tax_bps: 0,
            caller_bonus: RoleBonus::None,
            scout_bonus: RoleBonus::None,
            fine_destination: FineDestination::RedistributeToParty,
            participants: (0..count)
                .map(|i| SplitParticipantInput {
                    player_name: format!("Player{i}"),
                    role: ParticipantRole::Member,
                    pay_mode: ParticipantPayMode::WeightedShare {
                        weight_bps: 10_000,
                        minutes_played: 1,
                    },
                    fines: vec![],
                })
                .collect(),
        }
    }

    fn assert_balanced(result: &SplitResult) {
        let paid: i64 = result.payouts.iter().map(|p| p.net_payout_silver).sum();
        assert_eq!(paid, result.total_players_payout_silver);
        for p in &result.payouts {
            assert_eq!(
                p.base_payout_silver + p.role_bonus_silver + p.fine_bonus_silver
                    - p.fines_applied_silver,
                p.net_payout_silver
            );
        }
        assert!(result.payouts.iter().all(|p| p.net_payout_silver >= 0));
        assert_eq!(result.rounding_remainder_silver, 0);
        assert_eq!(
            paid + result.guild_tax_silver
                + result.expenses_total_silver
                + result.fines_to_guild_silver,
            result.effective_gross_silver
        );
    }

    #[test]
    fn exact_equal_remainders_for_12_13_14_players_and_no_phantom_role_costs() {
        for count in 12..=14 {
            let mut input = equal_split(count);
            input.caller_bonus = RoleBonus::Percent { bps: 1500 };
            input.scout_bonus = RoleBonus::Fixed {
                amount_silver: 5000,
            };
            let result = calculate_split(&input).unwrap();
            assert_balanced(&result);
            assert_eq!(result.total_players_payout_silver, 56_422);
            assert_eq!(result.weighted_pool_silver, 56_422);
            for (i, payout) in result.payouts.iter().enumerate() {
                assert_eq!(
                    payout.net_payout_silver as usize,
                    56_422 / count + usize::from(i < 56_422 % count)
                );
            }
        }
    }

    #[test]
    fn independent_role_percentages_and_fixed_bonuses_credit_only_marked_rows() {
        let mut input = equal_split(14);
        use ParticipantRole::*;
        for (i, role) in [Caller, Scout, Scout, Excluded].into_iter().enumerate() {
            input.participants[i].role = role;
        }
        input.participants[3].pay_mode = ParticipantPayMode::FixedPay {
            amount_silver: 50_000,
        };
        input.caller_bonus = RoleBonus::Percent { bps: 1000 };
        input.scout_bonus = RoleBonus::Percent { bps: 500 };
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(r.payouts[0].role_bonus_silver, 5_642);
        assert_eq!(r.scout_bonus_silver, 2_821);
        assert_eq!(r.payouts[1].role_bonus_silver, 1_411);
        assert_eq!(r.payouts[2].role_bonus_silver, 1_410);
        assert_eq!(r.payouts[3].net_payout_silver, 0);
        input.caller_bonus = RoleBonus::Fixed { amount_silver: 321 };
        input.scout_bonus = RoleBonus::Fixed {
            amount_silver: 1_000,
        };
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(r.caller_bonus_silver, 321);
        assert_eq!(r.scout_bonus_silver, 2_000);
        assert_eq!(r.payouts[1].role_bonus_silver, 1_000);
        assert_eq!(r.payouts[2].role_bonus_silver, 1_000);
    }

    #[test]
    fn tax_order_caps_covered_repairs_and_reports_deficits() {
        let mut input = equal_split(12);
        input.guild_tax_bps = 1000;
        for (order, tax) in [
            (RepairsOrder::BeforeTax, 5642),
            (RepairsOrder::AfterTax, 8642),
        ] {
            input.repairs_order = order;
            let r = calculate_split(&input).unwrap();
            assert_balanced(&r);
            assert_eq!(r.guild_tax_silver, tax);
            assert_eq!(r.total_players_payout_silver, 56_422 - tax);
        }
        input.expenses[0].amount_silver = 80_000;
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(r.uncovered_expenses_silver, 2_220);
        assert_eq!(r.total_players_payout_silver, 0);
        input.repairs_order = RepairsOrder::BeforeTax;
        input.expenses[0].amount_silver = 90_000;
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(r.uncovered_expenses_silver, 3_578);
    }

    #[test]
    fn redistribute_percentage_fines_including_the_last_silver() {
        let mut input = equal_split(13);
        input.participants[0].fines.push(ParticipantFine {
            reason: "Late".into(),
            amount_silver: 0,
            percent_bps: 2500,
        });
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(
            r.fines_collected_silver,
            r.payouts[0].base_payout_silver / 4
        );
        assert_eq!(r.fines_redistributed_silver, r.fines_collected_silver);
        assert_eq!(r.total_guild_silver, 0);
        input.fine_destination = FineDestination::GuildFund;
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(r.fines_collected_silver, r.total_guild_silver);
    }

    #[test]
    fn wizard_payload_defaults_to_zero_and_conserves_tiny_role_pools() {
        let mut payload = serde_json::json!({
            "session_title": "Loot",
            "activity": "zvz",
            "valuation": { "mode": "manual_closed_price", "closed_silver": 5 },
            "guild_tax_bps": 0,
            "repairs_order": "after_tax",
            "participants": (["caller", "caller", "scout", "excluded"]).map(|role| serde_json::json!({
                "player_name": role, "role": role,
                "pay_mode": {"kind": "weighted_share", "weight_bps": 10000, "minutes_played": 1}
            })),
        });
        let input: SplitInput = serde_json::from_value(payload.clone()).unwrap();
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(
            (r.caller_bonus_silver, r.scout_bonus_silver, r.scout_count),
            (0, 0, 1)
        );
        payload["caller_bonus"] = serde_json::json!({"kind": "percent", "bps": 2000});
        payload["scout_bonus"] = serde_json::json!({"kind": "fixed", "amount_silver": 1});
        let input: SplitInput = serde_json::from_value(payload).unwrap();
        let r = calculate_split(&input).unwrap();
        assert_balanced(&r);
        assert_eq!(
            r.payouts
                .iter()
                .map(|p| p.net_payout_silver)
                .collect::<Vec<_>>(),
            [2, 1, 2, 0]
        );
    }
}

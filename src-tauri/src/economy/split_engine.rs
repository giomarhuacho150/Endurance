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
pub enum TaxBase {
    #[default]
    AfterExpenses,
    EffectiveGross,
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
    WeightedShare { weight_bps: u32, minutes_played: u32 },
    /// Fixed payout (e.g. WB / Ava Scout) reserved before dividing the weighted pool.
    FixedPay { amount_silver: i64 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParticipantFine {
    pub reason: String,
    pub amount_silver: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SplitParticipantInput {
    pub player_name: String,
    pub role: String,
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
    #[serde(default)]
    pub tax_base: TaxBase,
    #[serde(default)]
    pub fine_destination: FineDestination,
    pub participants: Vec<SplitParticipantInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParticipantPayout {
    pub player_name: String,
    pub role: String,
    pub is_fixed_pay: bool,
    pub weight_bps: u32,
    pub minutes_played: u32,
    pub share_ratio_bps: u32,
    pub base_payout_silver: i64,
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

/// Deterministic integer (`i64` / `i128`) Albion guild loot split calculator.
///
/// Guarantees the exact conservation-of-silver invariant whenever expenses <= effective_gross:
/// `effective_gross_silver == expenses_total_silver + total_guild_silver + total_players_payout_silver`.
pub fn calculate_split(input: &SplitInput) -> Result<SplitResult, SplitError> {
    if input.participants.is_empty() {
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
                (estimated_tab_silver, discount_bps, discount_amount, effective)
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
    let after_expenses_silver = if expenses_total_silver > effective_gross_silver {
        warnings.push(
            "Los gastos previos superan el valor bruto efectivo; el fondo repartible queda en 0."
                .to_string(),
        );
        0
    } else {
        effective_gross_silver - expenses_total_silver
    };

    // 3. Guild tax in basis points.
    let tax_subject = match input.tax_base {
        TaxBase::AfterExpenses => after_expenses_silver,
        TaxBase::EffectiveGross => effective_gross_silver,
    };
    let raw_tax =
        ((tax_subject as i128) * (input.guild_tax_bps as i128) / BPS_DENOMINATOR) as i64;
    let guild_tax_silver = raw_tax.min(after_expenses_silver);
    let distributable_after_tax = after_expenses_silver - guild_tax_silver;

    // 4. Validate participants, compute fixed pay total and weighted units.
    let mut fixed_pay_total_silver: i64 = 0;
    let mut share_units: Vec<i128> = Vec::with_capacity(input.participants.len());
    let mut total_units: i128 = 0;

    for p in &input.participants {
        for fine in &p.fines {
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
                fixed_pay_total_silver = fixed_pay_total_silver.saturating_add(amount_silver);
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

    if fixed_pay_total_silver > distributable_after_tax {
        return Err(SplitError::InsufficientPoolForFixedPay {
            available: distributable_after_tax,
            required: fixed_pay_total_silver,
        });
    }

    let weighted_pool_silver = distributable_after_tax - fixed_pay_total_silver;
    if weighted_pool_silver > 0 && total_units == 0 {
        return Err(SplitError::NoWeightedParticipants {
            remaining_pool: weighted_pool_silver,
        });
    }

    // 5. Base payouts (fixed pay + proportional by weight * minutes).
    let mut base_payouts: Vec<i64> = Vec::with_capacity(input.participants.len());
    let mut weighted_allocated: i64 = 0;

    for (idx, p) in input.participants.iter().enumerate() {
        let base = match p.pay_mode {
            ParticipantPayMode::FixedPay { amount_silver } => amount_silver,
            ParticipantPayMode::WeightedShare { .. } => {
                if total_units == 0 {
                    0
                } else {
                    let share =
                        ((weighted_pool_silver as i128) * share_units[idx] / total_units) as i64;
                    weighted_allocated += share;
                    share
                }
            }
        };
        base_payouts.push(base);
    }

    let mut rounding_remainder_silver = weighted_pool_silver - weighted_allocated;

    // 6. Individual fines and configurable destination (GuildFund vs RedistributeToParty).
    let mut fines_applied: Vec<i64> = Vec::with_capacity(input.participants.len());
    let mut unpaid_debts: Vec<i64> = Vec::with_capacity(input.participants.len());
    let mut fine_reasons_list: Vec<Vec<String>> = Vec::with_capacity(input.participants.len());
    let mut fines_collected_silver: i64 = 0;

    for (idx, p) in input.participants.iter().enumerate() {
        let requested_fine: i64 = p
            .fines
            .iter()
            .map(|f| f.amount_silver)
            .fold(0i64, i64::saturating_add);
        let applied = requested_fine.min(base_payouts[idx]);
        let debt = requested_fine - applied;
        if debt > 0 {
            warnings.push(format!(
                "{}: la multa ({requested_fine}) excede su pago base ({}); queda deuda pendiente de {debt}.",
                p.player_name, base_payouts[idx]
            ));
        }
        fines_applied.push(applied);
        unpaid_debts.push(debt);
        fine_reasons_list.push(
            p.fines
                .iter()
                .filter(|f| f.amount_silver > 0)
                .map(|f| {
                    if f.reason.trim().is_empty() {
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
                let eligible_units: i128 = input
                    .participants
                    .iter()
                    .enumerate()
                    .filter(|(idx, p)| {
                        fines_applied[*idx] == 0
                            && unpaid_debts[*idx] == 0
                            && matches!(p.pay_mode, ParticipantPayMode::WeightedShare { .. })
                            && share_units[*idx] > 0
                    })
                    .map(|(idx, _)| share_units[idx])
                    .sum();

                if eligible_units > 0 {
                    for (idx, p) in input.participants.iter().enumerate() {
                        if fines_applied[idx] == 0
                            && unpaid_debts[idx] == 0
                            && matches!(p.pay_mode, ParticipantPayMode::WeightedShare { .. })
                            && share_units[idx] > 0
                        {
                            let bonus = ((fines_collected_silver as i128) * share_units[idx]
                                / eligible_units) as i64;
                            fine_bonuses[idx] = bonus;
                            fines_redistributed_silver += bonus;
                        }
                    }
                    let fine_dust = fines_collected_silver - fines_redistributed_silver;
                    rounding_remainder_silver += fine_dust;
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

    // 7. Assemble final deterministic payouts.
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
        let net_payout = base_payouts[idx] - fines_applied[idx] + fine_bonuses[idx];
        total_players_payout_silver = total_players_payout_silver.saturating_add(net_payout);

        payouts.push(ParticipantPayout {
            player_name: p.player_name.clone(),
            role: p.role.clone(),
            is_fixed_pay,
            weight_bps,
            minutes_played,
            share_ratio_bps,
            base_payout_silver: base_payouts[idx],
            fine_bonus_silver: fine_bonuses[idx],
            fines_applied_silver: fines_applied[idx],
            unpaid_fine_debt_silver: unpaid_debts[idx],
            net_payout_silver: net_payout,
            fine_reasons: fine_reasons_list[idx].clone(),
        });
    }

    let total_guild_silver = guild_tax_silver
        .saturating_add(fines_to_guild_silver)
        .saturating_add(rounding_remainder_silver);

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
        rounding_remainder_silver,
        total_guild_silver,
        total_players_payout_silver,
        fine_destination: input.fine_destination,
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
                role: "Scout".to_string(),
                pay_mode: ParticipantPayMode::FixedPay {
                    amount_silver: 1_500_000,
                },
                fines: vec![],
            },
            // Caller with 1.2x weight, full 60 minutes
            SplitParticipantInput {
                player_name: "CallerRex".to_string(),
                role: "Caller".to_string(),
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 12_000,
                    minutes_played: 60,
                },
                fines: vec![],
            },
            // Tank full 60 minutes, 1.0x weight
            SplitParticipantInput {
                player_name: "TankIron".to_string(),
                role: "Tank".to_string(),
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 60,
                },
                fines: vec![],
            },
            // Healer rotated in halfway: 30 minutes, 1.0x weight
            SplitParticipantInput {
                player_name: "HealLuna".to_string(),
                role: "Healer".to_string(),
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 30,
                },
                fines: vec![],
            },
            // DPS full 60 minutes, fined 500k for pulling boss early
            SplitParticipantInput {
                player_name: "DpsZed".to_string(),
                role: "DPS".to_string(),
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 60,
                },
                fines: vec![ParticipantFine {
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
            tax_base: TaxBase::AfterExpenses,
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
        let scout = res.payouts.iter().find(|p| p.player_name == "ScoutEye").unwrap();
        assert!(scout.is_fixed_pay);
        assert_eq!(scout.net_payout_silver, 1_500_000);

        // Tank (60m) must receive exactly 2x Healer (30m) up to 1 silver floor rounding
        let tank = res.payouts.iter().find(|p| p.player_name == "TankIron").unwrap();
        let heal = res.payouts.iter().find(|p| p.player_name == "HealLuna").unwrap();
        assert_eq!(tank.base_payout_silver, 8_837_837);
        assert_eq!(heal.base_payout_silver, 4_418_918);
        assert!((tank.base_payout_silver - 2 * heal.base_payout_silver).abs() <= 1);

        // DpsZed has same base payout as TankIron minus 500k fine
        let dps = res.payouts.iter().find(|p| p.player_name == "DpsZed").unwrap();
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
            tax_base: TaxBase::AfterExpenses,
            fine_destination: FineDestination::RedistributeToParty,
            participants: wb_base_participants(),
        };

        let res = calculate_split(&input).expect("redistributed split should succeed");
        assert_eq!(res.fines_collected_silver, 500_000);
        assert_eq!(res.fines_to_guild_silver, 0);
        assert!(res.fines_redistributed_silver > 499_990);

        let dps = res.payouts.iter().find(|p| p.player_name == "DpsZed").unwrap();
        assert_eq!(dps.fine_bonus_silver, 0);

        let tank = res.payouts.iter().find(|p| p.player_name == "TankIron").unwrap();
        let heal = res.payouts.iter().find(|p| p.player_name == "HealLuna").unwrap();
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
            tax_base: TaxBase::AfterExpenses,
            fine_destination: FineDestination::GuildFund,
            participants: vec![
                SplitParticipantInput {
                    player_name: "GankerA".to_string(),
                    role: "DPS".to_string(),
                    pay_mode: ParticipantPayMode::WeightedShare {
                        weight_bps: 10_000,
                        minutes_played: 60,
                    },
                    fines: vec![ParticipantFine {
                        reason: "Combate sin loot-split".to_string(),
                        amount_silver: 1_200_000, // exceeds 950k base payout
                    }],
                },
                SplitParticipantInput {
                    player_name: "GankerB".to_string(),
                    role: "DPS".to_string(),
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
            tax_base: TaxBase::AfterExpenses,
            fine_destination: FineDestination::GuildFund,
            participants: vec![SplitParticipantInput {
                player_name: "ScoutOne".to_string(),
                role: "Scout".to_string(),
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
}

use thiserror::Error;

use crate::core::guild_profile::FineDestination;
use crate::core::i18n::{format_silver, status_label, Language};
use crate::economy::audit_engine::{AuditItemStatus, AuditReport};
use crate::economy::split_engine::SplitResult;

#[derive(Debug, Error)]
pub enum ExportError {
    #[error("Error generando CSV: {0}")]
    Csv(#[from] csv::Error),
    #[error("Error de I/O al exportar: {0}")]
    Io(#[from] std::io::Error),
    #[error("Error generando JSON: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Error UTF-8 en exportación: {0}")]
    Utf8(#[from] std::string::FromUtf8Error),
}

pub fn format_split_discord(result: &SplitResult, lang: Language) -> String {
    let mut lines = Vec::new();
    let activity = result.activity.display_name(lang);
    let title = if result.session_title.trim().is_empty() {
        activity.to_string()
    } else {
        result.session_title.clone()
    };

    match lang {
        Language::Es => {
            lines.push(format!("## Endurance — Split: **{title}**"));
            lines.push(format!("> Actividad: `{activity}`"));
            lines.push(String::new());
            lines.push("```text".to_string());
            lines.push(format!(
                "Valor estimado     : {:>14} silver",
                format_silver(result.raw_estimated_silver, lang)
            ));
            if result.tab_discount_silver > 0 {
                lines.push(format!(
                    "Descuento tab (-{}%): {:>14} silver",
                    result.tab_discount_bps / 100,
                    format_silver(result.tab_discount_silver.saturating_neg(), lang)
                ));
            }
            lines.push(format!(
                "Bruto efectivo     : {:>14} silver",
                format_silver(result.effective_gross_silver, lang)
            ));
            if result.expenses_total_silver > 0 {
                lines.push(format!(
                    "Gastos previos     : {:>14} silver",
                    format_silver(result.expenses_total_silver.saturating_neg(), lang)
                ));
            }
            lines.push(format!(
                "Impuesto ({:.1}%)    : {:>14} silver",
                f64::from(result.guild_tax_bps) / 100.0,
                format_silver(result.guild_tax_silver.saturating_neg(), lang)
            ));
            if result.fixed_pay_total_silver > 0 {
                lines.push(format!(
                    "Pagos fijos (Scout): {:>14} silver",
                    format_silver(result.fixed_pay_total_silver, lang)
                ));
            }
            if result.fines_collected_silver > 0 {
                let dest = match result.fine_destination {
                    FineDestination::GuildFund => "Fondo Gremio",
                    FineDestination::RedistributeToParty => "Redistribuido",
                };
                lines.push(format!(
                    "Multas ({dest}): {:>14} silver",
                    format_silver(result.fines_collected_silver, lang)
                ));
            }
            lines.push(format!(
                "Total Gremio       : {:>14} silver",
                format_silver(result.total_guild_silver, lang)
            ));
            lines.push(format!(
                "Total Jugadores    : {:>14} silver",
                format_silver(result.total_players_payout_silver, lang)
            ));
            lines.push("---------------------------------------------".to_string());
            for p in &result.payouts {
                let tag = if p.is_fixed_pay {
                    format!("[{} | FIJO]", p.role.as_str())
                } else {
                    format!(
                        "[{} | {:.2}x | {}m]",
                        p.role.as_str(),
                        f64::from(p.weight_bps) / 10_000.0,
                        p.minutes_played
                    )
                };
                let mut line = format!(
                    "{:<18} {:<20} {:>12}",
                    p.player_name,
                    tag,
                    format_silver(p.net_payout_silver, lang)
                );
                if p.role_bonus_silver > 0 {
                    line.push_str(&format!(
                        "  ({} +{})",
                        p.role.as_str(),
                        format_silver(p.role_bonus_silver, lang)
                    ));
                }
                if p.fines_applied_silver > 0 {
                    line.push_str(&format!(
                        "  (multa -{})",
                        format_silver(p.fines_applied_silver, lang)
                    ));
                }
                if p.fine_bonus_silver > 0 {
                    line.push_str(&format!(
                        "  (+{} bono)",
                        format_silver(p.fine_bonus_silver, lang)
                    ));
                }
                if p.nontradable_deducted_silver > 0 {
                    line.push_str(&format!("  (bolsas −{})", format_silver(p.nontradable_deducted_silver, lang)));
                }
                lines.push(line);
            }
            lines.push("```".to_string());
        }
        Language::En => {
            lines.push(format!("## Endurance — Split: **{title}**"));
            lines.push(format!("> Activity: `{activity}`"));
            lines.push(String::new());
            lines.push("```text".to_string());
            lines.push(format!(
                "Estimated value    : {:>14} silver",
                format_silver(result.raw_estimated_silver, lang)
            ));
            if result.tab_discount_silver > 0 {
                lines.push(format!(
                    "Tab discount (-{}%): {:>14} silver",
                    result.tab_discount_bps / 100,
                    format_silver(result.tab_discount_silver.saturating_neg(), lang)
                ));
            }
            lines.push(format!(
                "Effective gross    : {:>14} silver",
                format_silver(result.effective_gross_silver, lang)
            ));
            if result.expenses_total_silver > 0 {
                lines.push(format!(
                    "Prior expenses     : {:>14} silver",
                    format_silver(result.expenses_total_silver.saturating_neg(), lang)
                ));
            }
            lines.push(format!(
                "Guild tax ({:.1}%)   : {:>14} silver",
                f64::from(result.guild_tax_bps) / 100.0,
                format_silver(result.guild_tax_silver.saturating_neg(), lang)
            ));
            if result.fixed_pay_total_silver > 0 {
                lines.push(format!(
                    "Fixed pay (Scout)  : {:>14} silver",
                    format_silver(result.fixed_pay_total_silver, lang)
                ));
            }
            if result.fines_collected_silver > 0 {
                let dest = match result.fine_destination {
                    FineDestination::GuildFund => "Guild Fund",
                    FineDestination::RedistributeToParty => "Redistributed",
                };
                lines.push(format!(
                    "Fines ({dest}) : {:>14} silver",
                    format_silver(result.fines_collected_silver, lang)
                ));
            }
            lines.push(format!(
                "Guild total        : {:>14} silver",
                format_silver(result.total_guild_silver, lang)
            ));
            lines.push(format!(
                "Players total      : {:>14} silver",
                format_silver(result.total_players_payout_silver, lang)
            ));
            lines.push("---------------------------------------------".to_string());
            for p in &result.payouts {
                let tag = if p.is_fixed_pay {
                    format!("[{} | FIXED]", p.role.as_str())
                } else {
                    format!(
                        "[{} | {:.2}x | {}m]",
                        p.role.as_str(),
                        f64::from(p.weight_bps) / 10_000.0,
                        p.minutes_played
                    )
                };
                let mut line = format!(
                    "{:<18} {:<20} {:>12}",
                    p.player_name,
                    tag,
                    format_silver(p.net_payout_silver, lang)
                );
                if p.role_bonus_silver > 0 {
                    line.push_str(&format!(
                        "  ({} +{})",
                        p.role.as_str(),
                        format_silver(p.role_bonus_silver, lang)
                    ));
                }
                if p.fines_applied_silver > 0 {
                    line.push_str(&format!(
                        "  (fine -{})",
                        format_silver(p.fines_applied_silver, lang)
                    ));
                }
                if p.fine_bonus_silver > 0 {
                    line.push_str(&format!(
                        "  (+{} bonus)",
                        format_silver(p.fine_bonus_silver, lang)
                    ));
                }
                if p.nontradable_deducted_silver > 0 {
                    line.push_str(&format!("  (silver bags −{})", format_silver(p.nontradable_deducted_silver, lang)));
                }
                lines.push(line);
            }
            lines.push("```".to_string());
        }
    }

    if result.nontradable_to_guild_silver > 0 {
        let held = format_silver(result.nontradable_to_guild_silver, lang);
        lines.push(match lang {
            Language::Es => format!("Bolsas compensadas · {held} de plata para el gremio"),
            Language::En => format!("Silver bag deductions · {held} silver for the guild"),
        });
    }
    if result.rounding_distributed_silver > 0 {
        let amount = format_silver(result.rounding_distributed_silver, lang);
        lines.push(match lang {
            Language::Es => format!("Resto ya asignado · {amount} de plata. Se priorizan las fracciones mayores y después el orden de la lista."),
            Language::En => format!("Remainder allocated · {amount} silver. Larger fractions first, then roster order."),
        });
    }
    lines.join("\n")
}

pub fn format_audit_discord(report: &AuditReport, title: &str, lang: Language) -> String {
    let mut lines = Vec::new();
    let header_title = if title.trim().is_empty() {
        match lang {
            Language::Es => "Auditoría de Cofre",
            Language::En => "Chest Audit",
        }
    } else {
        title.trim()
    };

    match lang {
        Language::Es => {
            lines.push(format!("## Endurance — Anti-Ratas: **{header_title}**"));
            lines.push(format!(
                "- Depositados: **{}** | Perdidos al morir: **{}** | Resueltos: **{}** | Faltantes: **{}**",
                report.counts_by_status.deposited,
                report.counts_by_status.lost_on_death,
                report.counts_by_status.resolved,
                report.counts_by_status.missing
            ));
            if report.merge_summary.callers.len() > 1 {
                lines.push(format!(
                    "- Fusión multi-caller ({}): {} eventos brutos → {} únicos ({} duplicados eliminados)",
                    report.merge_summary.callers.join(", "),
                    report.merge_summary.total_raw_events,
                    report.merge_summary.merged_events_count,
                    report.merge_summary.deduplicated_events
                ));
            }
            if report.total_estimated_missing_silver > 0 {
                lines.push(format!(
                    "- Valor faltante estimado: **{} silver**",
                    format_silver(report.total_estimated_missing_silver, lang)
                ));
            }
        }
        Language::En => {
            lines.push(format!("## Endurance — Anti-Rats: **{header_title}**"));
            lines.push(format!(
                "- Deposited: **{}** | Lost on death: **{}** | Resolved: **{}** | Missing: **{}**",
                report.counts_by_status.deposited,
                report.counts_by_status.lost_on_death,
                report.counts_by_status.resolved,
                report.counts_by_status.missing
            ));
            if report.merge_summary.callers.len() > 1 {
                lines.push(format!(
                    "- Multi-caller merge ({}): {} raw events → {} unique ({} duplicates removed)",
                    report.merge_summary.callers.join(", "),
                    report.merge_summary.total_raw_events,
                    report.merge_summary.merged_events_count,
                    report.merge_summary.deduplicated_events
                ));
            }
            if report.total_estimated_missing_silver > 0 {
                lines.push(format!(
                    "- Estimated missing value: **{} silver**",
                    format_silver(report.total_estimated_missing_silver, lang)
                ));
            }
        }
    }

    for row in &report.nontradable_by_player {
        let silver = format_silver(row.silver, lang);
        lines.push(match lang {
            Language::Es => format!("- {} · No comerciable · {} bolsas · {silver} de plata · {} tomos", row.player_name, row.bags, row.tomes),
            Language::En => format!("- {} · Non-tradable · {} bags · {silver} silver · {} tomes", row.player_name, row.bags, row.tomes),
        });
    }
    let missing_items: Vec<_> = report
        .items
        .iter()
        .filter(|i| i.status == AuditItemStatus::Missing)
        .collect();

    if !missing_items.is_empty() {
        lines.push(String::new());
        lines.push("```text".to_string());
        for item in missing_items {
            lines.push(format!(
                "{:<16} {:<30} .{}  x{}  ({})",
                item.player_name,
                item.item_name,
                item.enchantment,
                item.quantity_missing,
                status_label(item.status.as_str(), lang)
            ));
        }
        lines.push("```".to_string());
    }

    lines.join("\n")
}

pub fn export_split_csv(result: &SplitResult) -> Result<String, ExportError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "player_name",
        "role",
        "pay_type",
        "weight_bps",
        "minutes_played",
        "base_payout_silver",
        "role_bonus_silver",
        "fine_bonus_silver",
        "fines_applied_silver",
        "unpaid_fine_debt_silver",
        "nontradable_deducted_silver",
        "net_payout_silver",
        "fine_reasons",
    ])?;

    for p in &result.payouts {
        wtr.write_record([
            p.player_name.as_str(),
            p.role.as_str(),
            if p.is_fixed_pay { "fixed" } else { "weighted" },
            &p.weight_bps.to_string(),
            &p.minutes_played.to_string(),
            &p.base_payout_silver.to_string(),
            &p.role_bonus_silver.to_string(),
            &p.fine_bonus_silver.to_string(),
            &p.fines_applied_silver.to_string(),
            &p.unpaid_fine_debt_silver.to_string(),
            &p.nontradable_deducted_silver.to_string(),
            &p.net_payout_silver.to_string(),
            &p.fine_reasons.join(" | "),
        ])?;
    }

    let bytes = wtr.into_inner().map_err(|e| e.into_error())?;
    Ok(String::from_utf8(bytes)?)
}

pub fn export_split_json(result: &SplitResult) -> Result<String, ExportError> {
    Ok(serde_json::to_string_pretty(result)?)
}

pub fn export_audit_csv(report: &AuditReport) -> Result<String, ExportError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "player_name",
        "item_name",
        "item_id",
        "enchantment",
        "quantity_looted",
        "quantity_deposited",
        "quantity_withdrawn",
        "quantity_lost_on_death",
        "quantity_resolved",
        "quantity_missing",
        "estimated_unit_value",
        "estimated_missing_value",
        "status",
        "caller_sources",
        "notes",
    ])?;

    for item in &report.items {
        wtr.write_record([
            item.player_name.as_str(),
            item.item_name.as_str(),
            item.item_id.as_deref().unwrap_or(""),
            &item.enchantment.to_string(),
            &item.quantity_looted.to_string(),
            &item.quantity_deposited.to_string(),
            &item.quantity_withdrawn.to_string(),
            &item.quantity_lost_on_death.to_string(),
            &item.quantity_resolved.to_string(),
            &item.quantity_missing.to_string(),
            &item.estimated_unit_value.to_string(),
            &item.estimated_missing_value.to_string(),
            item.status.as_str(),
            &item.caller_sources.join("|"),
            item.notes.as_deref().unwrap_or(""),
        ])?;
    }

    let bytes = wtr.into_inner().map_err(|e| e.into_error())?;
    Ok(String::from_utf8(bytes)?)
}

pub fn export_audit_json(report: &AuditReport) -> Result<String, ExportError> {
    Ok(serde_json::to_string_pretty(report)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::guild_profile::ActivityProfile;
    use crate::economy::split_engine::{
        calculate_split, ParticipantPayMode, ParticipantRole, RepairsOrder, SplitInput,
        SplitParticipantInput, ValuationMode,
    };

    #[test]
    fn generates_bilingual_discord_and_csv_exports() {
        let input = SplitInput {
            session_title: "WB Test".to_string(),
            activity: ActivityProfile::WorldBoss,
            valuation: ValuationMode::TabDiscount {
                estimated_tab_silver: 10_000_000,
                discount_bps: 2000,
            },
            expenses: vec![],
            guild_tax_bps: 1000,
            repairs_order: RepairsOrder::BeforeTax,
            caller_bonus: Default::default(),
            scout_bonus: Default::default(),
            fine_destination: FineDestination::GuildFund,
            nontradable_silver_by_player: Default::default(),
            deduct_nontradable_silver: false,
            participants: vec![SplitParticipantInput {
                player_name: "Alice".to_string(),
                role: ParticipantRole::Member,
                pay_mode: ParticipantPayMode::WeightedShare {
                    weight_bps: 10_000,
                    minutes_played: 60,
                },
                fines: vec![],
            }],
        };

        let result = calculate_split(&input).expect("split");
        let md_es = format_split_discord(&result, Language::Es);
        let md_en = format_split_discord(&result, Language::En);
        assert!(md_es.contains("Descuento tab (-20%)"));
        assert!(md_en.contains("Tab discount (-20%)"));

        let csv = export_split_csv(&result).expect("csv");
        assert!(csv.contains("player_name,role,pay_type"));
        assert!(csv.contains("Alice,member,weighted"));

        let json = export_split_json(&result).expect("json");
        assert!(json.contains("\"effective_gross_silver\": 8000000"));
    }
}

use std::sync::{Arc, LazyLock};

use resvg::{
    tiny_skia::{FillRule, Mask, PathBuilder, Pixmap, Transform},
    usvg::{self, fontdb},
};
use serde::Serialize;

use super::Receipt;
use crate::core::i18n::{format_silver, Language};

const WIDTH: u32 = 1000;
const EDGE: u32 = 52;
const GAP: u32 = 44;
const LEDGER_Y: u32 = 276;
const AUDIT_KPI_Y: u32 = 132;
const AUDIT_KPI_HEIGHT: u32 = 100;
const AUDIT_SUMMARY_HEIGHT: u32 = 50;
const DETAIL_ROW: u32 = 34;
// Guard raster allocations in bytes, independent of the number of participants.
const MAX_RASTER_BYTES: u64 = 256 * 1024 * 1024;
const PEARL: &str = "#F4F6FB";
const SAPPHIRE: &str = "#60A5FA";
const SUBHEAD: &str = "#E8E8EC";
const SOFT: &str = "#DADADF";
const MUTED: &str = "#BDBDC6";
const CRIMSON: &str = "#E05D6F";

// No system-fonts feature, fontconfig, filesystem lookup or WebView text surface.
#[derive(Clone, Copy)]
struct Font(&'static str, u16, &'static [u8]);
const REGULAR: Font = Font(
    "Plus Jakarta Sans",
    400,
    include_bytes!("../../../assets/fonts/PlusJakartaSans-Regular.ttf"),
);
const MEDIUM: Font = Font(
    "Plus Jakarta Sans",
    500,
    include_bytes!("../../../assets/fonts/PlusJakartaSans-Medium.ttf"),
);
const BOLD: Font = Font(
    "Plus Jakarta Sans",
    700,
    include_bytes!("../../../assets/fonts/PlusJakartaSans-Bold.ttf"),
);
const DISPLAY: Font = Font(
    "Space Grotesk",
    600,
    include_bytes!("../../../assets/fonts/SpaceGrotesk-SemiBold.ttf"),
);
const MONEY: Font = Font(
    "Space Grotesk",
    700,
    include_bytes!("../../../assets/fonts/SpaceGrotesk-Bold.ttf"),
);

static FONTS: LazyLock<Arc<fontdb::Database>> = LazyLock::new(|| {
    let mut db = fontdb::Database::new();
    for font in [REGULAR, MEDIUM, BOLD, DISPLAY, MONEY] {
        db.load_font_data(font.2.to_vec());
    }
    db.set_sans_serif_family(REGULAR.0);
    Arc::new(db)
});

// The input length is capped before shaping, including for corrupted history rows.
// Escape XML only after fitting. Never accept caller-supplied SVG, styles or paths.
fn clean(value: &str) -> String {
    value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(160)
        .collect()
}

fn width(font: Font, value: &str, size: f32) -> f32 {
    let Some(face) = rustybuzz::Face::from_slice(font.2, 0) else {
        return 0.;
    };
    let mut buffer = rustybuzz::UnicodeBuffer::new();
    buffer.push_str(value);
    buffer.guess_segment_properties();
    let run = rustybuzz::shape(&face, &[], buffer);
    let advance: f32 = run
        .glyph_positions()
        .iter()
        .map(|pos| pos.x_advance as f32)
        .sum();
    advance * size / face.units_per_em() as f32
}

// Position digits in equal-width cells even when the SVG renderer ignores
// OpenType numeric variants. Punctuation keeps its natural advance.
fn number_cells(font: Font, line: &str, size: f32) -> (Vec<f32>, f32) {
    let face = rustybuzz::Face::from_slice(font.2, 0).expect("bundled receipt font");
    let advance = |c| {
        let units = face.glyph_index(c).and_then(|id| face.glyph_hor_advance(id)).unwrap_or(0);
        f32::from(units) * size / face.units_per_em() as f32
    };
    let digit = ('0'..='9').map(advance).fold(0., f32::max);
    let mut span = 0.;
    let offsets = line.chars().map(|ch| {
        let natural = advance(ch);
        let cell = if ch.is_ascii_digit() { digit } else { natural };
        let left = span + (cell - natural) * 0.5;
        span += cell;
        left
    }).collect();
    (offsets, span)
}

struct Svg(String);

impl Svg {
    fn rule(&mut self, x: u32, y: u32, w: u32, h: u32, opacity: f32) {
        self.0.push_str(&format!(
            r##"<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#ffffff" opacity="{opacity}"/>"##
        ));
    }

    fn text(
        &mut self,
        value: &str,
        at: (u32, u32),
        font: Font,
        size: f32,
        color: &str,
        max: u32,
    ) -> u32 {
        self.write(value, at, (font, size, color), max, "start", false)
    }

    fn write(
        &mut self,
        value: &str,
        (x, y): (u32, u32),
        (font, mut size, color): (Font, f32, &str),
        max: u32,
        anchor: &str,
        numeric: bool,
    ) -> u32 {
        let mut line = clean(value);
        let mut span;
        let mut anchor = anchor;
        let x = if numeric {
            let (offsets, natural) = number_cells(font, &line, size);
            let scale = (max as f32 / natural.max(1.)).min(1.);
            size *= scale;
            span = natural * scale;
            let left = x as f32 - if anchor == "end" { span } else { 0. };
            anchor = "start";
            offsets.iter().map(|offset| (left + offset * scale).to_string()).collect::<Vec<_>>().join(" ")
        } else {
            span = width(font, &line, size);
            x.to_string()
        };
        if !numeric && span > max as f32 {
            if span * 0.8 <= max as f32 {
                size *= max as f32 / span;
                span = max as f32;
            } else {
                let boundaries: Vec<usize> = line.char_indices().map(|(index, _)| index).collect();
                let fits = boundaries.partition_point(|end| {
                    let prefix = line.get(..*end).unwrap_or_default();
                    width(font, &format!("{prefix}…"), size) <= max as f32
                });
                line = line
                    .chars()
                    .take(fits.saturating_sub(1))
                    .chain(['…'])
                    .collect();
                span = width(font, &line, size);
            }
        }
        let line = line
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let (family, weight) = (font.0, font.1);
        let y = y as f32 + size * 0.35;
        let sy = y + (size * 0.042).clamp(1.0, 2.2);
        self.0.push_str(&format!(
            r##"<text x="{x}" y="{sy}" font-family="{family}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" fill="#08080B" fill-opacity="0.58">{line}</text><text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" fill="{color}">{line}</text>"##
        ));
        (span.ceil() as u32).min(max)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Layout {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) columns: u32,
    pub(super) rows: u32,
    pub(super) row_height: u32,
    pub(super) body_y: u32,
    pub(super) edge: u32,
    pub(super) gap: u32,
    pub(super) column_width: u32,
}

fn ledger_card_height(summary: usize) -> u32 {
    let summary_rows = (summary as u32).div_ceil(2);
    if summary_rows == 0 {
        66
    } else {
        98 + summary_rows * 38
    }
}

impl Layout {
    fn detail_columns(&self) -> u32 {
        if self.width >= 2000 { 2 } else { 1 }
    }

    fn detail_top(&self) -> u32 {
        self.body_y + self.rows * self.row_height + 30
    }

    fn compact_audit(&mut self, summary: usize, missing: u32) {
        let summary_height = if summary == 0 { 0 } else { AUDIT_SUMMARY_HEIGHT };
        let ledger_end = AUDIT_KPI_Y + AUDIT_KPI_HEIGHT + summary_height;
        self.body_y = ledger_end + 16 + 52;
        self.row_height = if self.columns == 1 { 54 } else { 44 };
        self.height = if self.rows == 0 {
            ledger_end + 28
        } else {
            let details = if missing == 0 { 0 } else {
                68 + missing.div_ceil(self.detail_columns()).saturating_mul(DETAIL_ROW)
            };
            self.body_y.saturating_add(self.rows.saturating_mul(self.row_height))
                .saturating_add(38).saturating_add(details)
        };
    }

    pub(super) fn column_span(&self, count: usize, column: u32) -> (usize, usize) {
        let cols = self.columns as usize;
        let index = column as usize;
        let (base, extra) = (count / cols, count % cols);
        (index * base + index.min(extra), base + usize::from(index < extra))
    }

    pub(super) fn new(count: u32, summary: usize, pending: bool) -> Self {
        // One frame for a small party. Wider sheets keep both the name and
        // the full transfer amount legible instead of shrinking the type.
        let (columns, width) = match count {
            0..=20 => (1, WIDTH),
            21..=50 => (2, 1400),
            51..=105 => (3, 2000),
            _ => (4, 2560),
        };
        let rows = count.div_ceil(columns);
        let column_width = (width - 2 * EDGE - (columns - 1) * GAP) / columns;
        let card_h = ledger_card_height(summary);
        let body_y = LEDGER_Y + card_h + 78;
        let row_height = if columns == 1 {
            match count {
                0..=4 => 76,
                5..=8 => 72,
                9..=16 => 64,
                _ => 58,
            }
        } else {
            match rows {
                0..=30 => 52,
                31..=65 => 48,
                _ => 44,
            }
        };
        let height = if rows == 0 {
            LEDGER_Y + card_h + if pending { 88 } else { 44 }
        } else {
            let footer = if pending { 84 } else { 46 };
            body_y.saturating_add(rows.saturating_mul(row_height)).saturating_add(footer)
        };
        Self {
            width,
            height,
            columns,
            rows,
            row_height,
            body_y,
            edge: EDGE,
            gap: GAP,
            column_width,
        }
    }
}

fn audit_ledger(svg: &mut Svg, receipt: &Receipt, labels: &super::AuditHeadings, entries: &[&super::Entry], frame: u32) {
    let w = frame - 2 * EDGE;
    let h = AUDIT_KPI_HEIGHT + if entries.is_empty() { 0 } else { AUDIT_SUMMARY_HEIGHT };
    svg.0.push_str(&format!(
        r##"<rect x="{EDGE}" y="{AUDIT_KPI_Y}" width="{w}" height="{h}" rx="16" fill="#101015" fill-opacity="0.56" stroke="#ffffff" stroke-opacity="0.15"/>"##
    ));
    let left = EDGE + 24;
    let right = frame - left;
    let unit = (right - left) / 3;
    for (x, label, amount, color, anchor, max) in [
        (left, &labels.pending, receipt.base, CRIMSON, "start", unit - 20),
        (left + unit, &labels.players, i64::from(receipt.players), PEARL, "start", unit - 20),
        (right, &labels.silver, receipt.total, PEARL, "end", unit),
    ] {
        svg.write(label, (x, AUDIT_KPI_Y + 24), (MEDIUM, 19., SOFT), max, anchor, false);
        svg.write(&format_silver(amount, receipt.language), (x, AUDIT_KPI_Y + 64),
            (MONEY, 41., color), max, anchor, true);
    }
    if !entries.is_empty() {
        let y = AUDIT_KPI_Y + AUDIT_KPI_HEIGHT;
        svg.rule(left, y, right - left, 1, 0.16);
        let step = (right - left + 24) / entries.len() as u32;
        for (index, entry) in entries.iter().enumerate() {
            let x = left + index as u32 * step;
            let label = svg.text(&entry.label, (x, y + 24), MEDIUM, 16., SOFT, step - 88);
            svg.write(&format_silver(entry.amount, receipt.language), (x + label + 12, y + 24),
                (DISPLAY, 19., PEARL), step - label - 36, "start", true);
        }
    }
}

fn heading_and_ledger(svg: &mut Svg, receipt: &Receipt, entries: &[&super::Entry], frame: u32) {
    let lang = receipt.language;
    let es = lang == Language::Es;
    let end = frame - EDGE;

    let (raw_guild, raw_region) = match receipt.context.rsplit_once(" · ") {
        Some((g, r)) if !g.trim().is_empty() => (g.trim(), r.trim()),
        _ => (receipt.context.trim(), ""),
    };
    let guild_headline = if raw_guild.is_empty() {
        "Endurance"
    } else {
        raw_guild
    };

    // Top identity bar: Guild centerpiece + slightly larger Activity line on the left;
    // subtle neutral folio ID + region + UTC stamp on the right.
    svg.text(guild_headline, (134, 52), MONEY, 45., PEARL, frame - 440);
    if receipt.subtitle.trim().is_empty() {
        svg.text(&receipt.title, (134, 96), DISPLAY, 33.5, SUBHEAD, frame - 440);
    } else if frame == WIDTH {
        // A long activity name must not push the officer's count off the sheet.
        let subtitle = svg.write(&receipt.subtitle, (684, 96), (MEDIUM, 19., PEARL), 232, "end", false);
        svg.text(&receipt.title, (134, 96), DISPLAY, 29., SUBHEAD, 530 - subtitle);
    } else {
        svg.text(&receipt.title, (134, 96), DISPLAY, 33.5, SUBHEAD, frame - 800);
        svg.write(&receipt.subtitle, (end - 286, 96), (MEDIUM, 23., PEARL), 320, "end", false);
    }

    svg.write(&receipt.folio, (end, 46), (MEDIUM, 16.5, MUTED), 220, "end", false);
    if !raw_region.is_empty() {
        svg.write(raw_region, (end, 73), (MEDIUM, 17.5, SOFT), 240, "end", false);
        svg.write(&receipt.stamp, (end, 98), (REGULAR, 17., MUTED), 250, "end", false);
    } else {
        svg.write(&receipt.stamp, (end, 84), (REGULAR, 17.5, SOFT), 250, "end", false);
    }
    if let Some(labels) = &receipt.headings {
        audit_ledger(svg, receipt, labels, entries, frame);
        return;
    }
    svg.rule(EDGE, 134, frame - 2 * EDGE, 1, 0.22);

    if receipt.deposit {
        svg.text(if es { "Depósito en el banco del gremio" } else { "Guild bank deposit" },
            (EDGE, 174), MEDIUM, 22., SOFT, frame - 2 * EDGE);
        svg.write(&format_silver(receipt.total, lang), (EDGE, 230), (MONEY, 64., PEARL),
            frame - 2 * EDGE, "start", true);
        svg.rule(EDGE, 276, frame - 2 * EDGE, 1, 0.18);
        for (x, label, amount) in [
            (EDGE, if es { "Participantes" } else { "Participants" }, i64::from(receipt.players)),
            (frame / 2, if es { "Cofres abiertos" } else { "Chests opened" }, receipt.base),
        ] {
            svg.text(label, (x, 318), MEDIUM, 21., SOFT, 280);
            svg.write(&format_silver(amount, lang), (x + 340, 318), (DISPLAY, 29., PEARL), 120, "end", true);
        }
        for (i, entry) in entries.iter().enumerate() {
            let x = if i == 0 { EDGE } else { frame / 2 };
            svg.text(&entry.label, (x, 366), MEDIUM, 21., SOFT, 280);
            svg.write(&format_silver(entry.amount, lang), (x + 340, 366), (DISPLAY, 29., PEARL), 150, "end", true);
        }
        return;
    }

    // Tier 1 Hero KPI: Refined Base pay per player scale + Participants on the right,
    // backed by a subtle translucent obsidian glass strip for snow/sky readability.
    let hero_w = frame - 2 * EDGE;
    svg.0.push_str(&format!(
        r##"<rect x="{EDGE}" y="150" width="{hero_w}" height="108" rx="16" fill="#101015" fill-opacity="0.34" stroke="#ffffff" stroke-opacity="0.12"/>"##
    ));
    svg.text(
        if es { "Pago base por persona" } else { "Base pay per player" },
        (EDGE + 24, 176),
        MEDIUM,
        20.,
        SOFT,
        590,
    );
    svg.write(
        &format_silver(receipt.base, lang),
        (EDGE + 24, 222),
        (MONEY, 50., PEARL),
        600,
        "start",
        true,
    );

    svg.write(
        if es { "Participantes" } else { "Participants" },
        (end - 24, 176),
        (MEDIUM, 20., SOFT),
        210,
        "end",
        false,
    );
    svg.write(
        &format_silver(i64::from(receipt.players), lang),
        (end - 24, 222),
        (DISPLAY, 44., PEARL),
        200,
        "end",
        true,
    );

    // Tier 2 Ledger Card: Total payouts + clean 2-column non-zero breakdown.
    let card_w = frame - 2 * EDGE;
    let card_h = ledger_card_height(entries.len());
    svg.0.push_str(&format!(
        r##"<rect x="{EDGE}" y="{LEDGER_Y}" width="{card_w}" height="{card_h}" rx="16" fill="#101015" fill-opacity="0.48" stroke="#ffffff" stroke-opacity="0.15"/>"##
    ));
    svg.text(
        if es { "Total de pagos" } else { "Total payouts" },
        (EDGE + 24, LEDGER_Y + 33),
        MEDIUM,
        22.5,
        SOFT,
        300,
    );
    svg.write(
        &format_silver(receipt.total, lang),
        (end - 24, LEDGER_Y + 33),
        (MONEY, 35., PEARL),
        530,
        "end",
        true,
    );

    if !entries.is_empty() {
        let summary_rows = (entries.len() as u32).div_ceil(2);
        svg.rule(EDGE + 24, LEDGER_Y + 66, card_w - 48, 1, 0.14);
        if entries.len() >= 2 {
            svg.rule(frame / 2, LEDGER_Y + 80, 1, summary_rows * 38 - 6, 0.11);
        }
        for (index, entry) in entries.iter().enumerate() {
            let col = (index % 2) as u32;
            let row = (index / 2) as u32;
            let lx = if col == 0 { EDGE + 24 } else { frame / 2 + 24 };
            let rx = if col == 0 { frame / 2 - 24 } else { end - 24 };
            let y = LEDGER_Y + 100 + row * 38;
            let label = svg.text(&entry.label, (lx, y), MEDIUM, 19., SOFT, (rx - lx) / 2 + 16);
            svg.write(
                &format_silver(entry.amount, lang),
                (rx, y),
                (DISPLAY, 22., if entry.amount < 0 { CRIMSON } else { PEARL }),
                rx - lx - label - 14,
                "end",
                true,
            );
        }
    }
}

fn audit_row(svg: &mut Svg, player: &super::Payout, lang: Language, layout: &Layout, x: u32, mid: u32) {
    let wide = layout.columns == 1;
    let right = x + layout.column_width;
    let qty_x = right - layout.column_width / 3;
    let status_x = x + layout.column_width / 3;
    let status_w = (qty_x - status_x - 74).min(178);
    let tint = if player.attention { CRIMSON } else { SOFT };
    svg.text(&player.name, (x, mid), BOLD, if wide { 24. } else { 20. }, PEARL, status_x - x - 12);
    svg.text(&player.badge, (status_x, mid), BOLD, if wide { 16. } else { 14. }, tint, status_w);
    let qty = format_silver(player.amount, lang);
    svg.write(&qty, (qty_x, mid), (DISPLAY, 21., tint), qty_x - status_x - status_w - 12, "end", true);
    if player.amount > 0 && player.silver == 0 {
        svg.write("—", (right, mid), (DISPLAY, 20., MUTED), 48, "end", false);
    } else {
        let amount = format_silver(player.silver, lang);
        let color = if player.attention { CRIMSON } else { MUTED };
        svg.write(&amount, (right, mid), (MONEY, if wide { 27. } else { 22. }, color),
            right - qty_x - 16, "end", true);
    }
}

fn table(svg: &mut Svg, receipt: &Receipt, layout: &Layout) {
    let lang = receipt.language;
    let es = lang == Language::Es;
    let top = layout.body_y - 52;
    let table_h = layout.rows * layout.row_height;
    let panel_x = EDGE - 20;
    let panel_w = layout.width - 2 * panel_x;
    let panel_h = 52 + table_h + 14;

    // Targeted translucent dark-glass backing behind the payout table so the outer
    // Albion painting stays luminous while player names and silver remain crystal clear.
    svg.0.push_str(&format!(
        r##"<rect x="{panel_x}" y="{top}" width="{panel_w}" height="{panel_h}" rx="18" fill="#101015" fill-opacity="0.48" stroke="#ffffff" stroke-opacity="0.14"/>"##
    ));

    for column in 0..layout.columns {
        let x = EDGE + column * (layout.column_width + GAP);
        let right = x + layout.column_width;
        if column != 0 {
            svg.rule(x - GAP / 2, top + 14, 1, table_h + 38, 0.16);
        }
        let label_size = if layout.columns == 1 { 22. } else { 20. };
        svg.text(
            if es { "Jugador" } else { "Player" },
            (x, top + 26),
            MEDIUM,
            label_size,
            SOFT,
            190,
        );
        let heading = if let Some(labels) = &receipt.headings {
            svg.write(&labels.items, (right - layout.column_width / 3, top + 26),
                (MEDIUM, label_size, SOFT), 96, "end", false);
            labels.silver.as_str()
        } else if es {
            "Pago final"
        } else {
            "Final payout"
        };
        svg.write(heading, (right, top + 26), (MEDIUM, label_size, SOFT), 178, "end", false);
        svg.rule(x, layout.body_y, layout.column_width, 1, 0.22);

        let (name_size, amount_size, badge_size, max_amount) = if layout.columns == 1 {
            (27., 32., 18., 380)
        } else {
            (22., 25., 15., 256)
        };

        // Earlier columns receive the remainder, so row counts differ by at most one.
        let (start, length) = layout.column_span(receipt.payouts.len(), column);
        for (row, player) in receipt
            .payouts
            .iter()
            .skip(start)
            .take(length)
            .enumerate()
        {
            let y = layout.body_y + row as u32 * layout.row_height;
            let mid = y + layout.row_height / 2;
            if row % 2 == 1 {
                let stripe_w = layout.column_width + 20;
                let stripe_x = x.saturating_sub(10);
                svg.0.push_str(&format!(
                    r##"<rect x="{stripe_x}" y="{y}" width="{stripe_w}" height="{}" rx="10" fill="#08080B" fill-opacity="0.22"/>"##,
                    layout.row_height
                ));
            } else if row > 0 {
                svg.rule(x, y, layout.column_width, 1, 0.09);
            }

            if receipt.audit {
                audit_row(svg, player, lang, layout, x, mid);
                continue;
            }

            let amount = svg.write(
                &format_silver(player.amount, lang),
                (right, mid),
                (MONEY, amount_size, PEARL),
                max_amount,
                "end",
                true,
            );
            // Reserve the entire pending label before fitting names and optional adjustments.
            let pending = if player.pending.is_empty() {
                0
            } else {
                (width(BOLD, &clean(&player.pending), badge_size).ceil() as u32).min(132)
            };
            let pending_space = if pending > 0 { pending + 10 } else { 0 };
            let room = layout.column_width.saturating_sub(amount + 16 + pending_space);
            let badge = if player.badge.is_empty() {
                0
            } else {
                (width(MEDIUM, &clean(&player.badge), badge_size).ceil() as u32)
                    .min(room.saturating_sub(130).min(room * 2 / 3))
            };
            let name = svg.text(
                &player.name,
                (x, mid),
                BOLD,
                name_size,
                PEARL,
                room.saturating_sub(if badge > 0 { badge + 10 } else { 0 }),
            );
            if pending > 0 {
                let left = x + name + 10;
                svg.text(&player.pending, (left, mid), BOLD, badge_size, CRIMSON, pending);
            }
            if badge > 0 {
                let left = x + name + 10 + pending_space;
                let tint = if player.attention { CRIMSON } else { SAPPHIRE };
                svg.text(
                    &player.badge,
                    (left, mid),
                    MEDIUM,
                    badge_size,
                    tint,
                    badge,
                );
            }
        }
    }
}

// Keep whole item descriptions together. Leave room for an explicit overflow
// count, even if the first catalog name alone is too long for the line.
fn detail_text(items: &[String], max: u32) -> String {
    let mut list = String::new();
    for (index, item) in items.iter().enumerate() {
        let part = clean(item);
        let next = if index == 0 { part.clone() } else { format!("{list}, {part}") };
        let left = items.len() - index - 1;
        let suffix = if left == 0 { String::new() } else { format!("  +{left}") };
        let line = format!("{next}{suffix}");
        if line.chars().count() > 160 || width(MEDIUM, &line, 18.) > max as f32 {
            if index != 0 {
                return format!("{list}  +{}", left + 1);
            }
            let mut short = String::new();
            for ch in part.chars() {
                let candidate = format!("{short}{ch}…{suffix}");
                if candidate.chars().count() > 160 || width(MEDIUM, &candidate, 18.) > max as f32 {
                    break;
                }
                short.push(ch);
            }
            return format!("{short}…{suffix}");
        }
        list = next;
    }
    list
}

fn missing_items(svg: &mut Svg, receipt: &Receipt, layout: &Layout, title: &str) {
    let top = layout.detail_top();
    let w = layout.width - 2 * (EDGE - 20);
    let h = layout.height - top - 18;
    let x = EDGE - 20;
    svg.0.push_str(&format!(
        r##"<rect x="{x}" y="{top}" width="{w}" height="{h}" rx="16" fill="#101015" fill-opacity="0.72" stroke="{CRIMSON}" stroke-opacity="0.28"/>"##
    ));
    svg.text(title, (EDGE, top + 25), DISPLAY, 22., CRIMSON, w - 40);
    let columns = layout.detail_columns();
    let step = (layout.width - 2 * EDGE + GAP) / columns;
    for (index, player) in receipt.payouts.iter().filter(|p| !p.missing.is_empty()).enumerate() {
        let x = EDGE + index as u32 % columns * step;
        let y = top + 62 + index as u32 / columns * DETAIL_ROW;
        let name = svg.text(&player.name, (x, y), BOLD, 18., PEARL, 220);
        let room = step - GAP - name - 36;
        svg.text("—", (x + name + 8, y), MEDIUM, 18., MUTED, 22);
        svg.text(&detail_text(&player.missing, room), (x + name + 36, y), MEDIUM, 18., SOFT, room);
    }
}

pub(super) fn foreground_svg(receipt: &Receipt) -> Result<(String, Layout), String> {
    if receipt.summary.len() > 32 || FONTS.faces().count() != 5
        || (receipt.deposit && (receipt.audit || !receipt.payouts.is_empty() || receipt.summary.len() > 2))
        || receipt.audit != receipt.headings.is_some()
        || (receipt.audit && receipt.summary.len() > 3)
    {
        return Err("Comprobante no válido".into());
    }
    let entries: Vec<_> = receipt.summary.iter().filter(|e| e.amount != 0 || e.show_zero).collect();
    // Legacy receipts can have a summary without per-player markers.
    let show_pending_footer = !receipt.deposit && !receipt.pending.is_empty()
        && !receipt.payouts.iter().any(|player| !player.pending.is_empty());
    let mut layout = Layout::new(
        u32::try_from(receipt.payouts.len()).map_err(|_| "PNG")?,
        entries.len(),
        show_pending_footer,
    );
    let missing = receipt.payouts.iter().filter(|p| !p.missing.is_empty()).count();
    if receipt.audit {
        layout.compact_audit(entries.len(), missing as u32);
    }
    let height = layout.height;
    let frame = layout.width;
    if u64::from(frame) * u64::from(height) * 4 > MAX_RASTER_BYTES {
        return Err("Comprobante demasiado alto".into());
    }

    let upper_window = (145. / height as f32).min(0.22);
    let table_transition = ((layout.body_y - 24) as f32 / height as f32).clamp(upper_window + 0.08, 0.72);
    let border_w = frame - 1;
    let border_h = height - 1;

    let mut svg = Svg(format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{frame}" height="{height}">
      <defs><linearGradient id="veil" x2="0" y2="1">
        <stop offset="0" stop-color="#111116" stop-opacity=".56"/>
        <stop offset="{upper_window}" stop-color="#15151B" stop-opacity=".28"/>
        <stop offset="{table_transition}" stop-color="#14141A" stop-opacity=".44"/>
        <stop offset="1" stop-color="#0E0E13" stop-opacity=".60"/>
      </linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#veil)"/>
      <rect x="0.5" y="0.5" width="{border_w}" height="{border_h}" fill="none" stroke="#ffffff" stroke-opacity="0.14"/>"##,
    ));

    heading_and_ledger(&mut svg, receipt, &entries, frame);

    if layout.rows > 0 {
        table(&mut svg, receipt, &layout);
    }
    if let Some(labels) = &receipt.headings {
        if missing > 0 {
            missing_items(&mut svg, receipt, &layout, &labels.detail);
        }
    } else if show_pending_footer {
        svg.text(
            &receipt.pending,
            (EDGE, height - 36),
            MEDIUM,
            20.,
            CRIMSON,
            frame - 2 * EDGE,
        );
    }

    svg.0.push_str("</svg>");
    Ok((svg.0, layout))
}

pub(super) fn foreground(receipt: &Receipt) -> Result<(Pixmap, Layout), String> {
    let (svg, layout) = foreground_svg(receipt)?;
    let opts = usvg::Options {
        fontdb: Arc::clone(&FONTS),
        font_family: REGULAR.0.to_owned(),
        ..Default::default()
    };
    let tree = usvg::Tree::from_str(&svg, &opts).map_err(|e| e.to_string())?;
    let mut layer = Pixmap::new(layout.width, layout.height).ok_or("PNG")?;
    resvg::render(&tree, Transform::identity(), &mut layer.as_mut());

    let mut icon = Pixmap::decode_png(include_bytes!("../../../icons/64x64.png"))
        .map_err(|e| e.to_string())?;
    let mut mask = Mask::new(64, 64).ok_or("PNG")?;
    let circle = PathBuilder::from_circle(32., 32., 32.).ok_or("PNG")?;
    mask.fill_path(&circle, FillRule::Winding, true, Transform::identity());
    icon.apply_mask(&mask);
    layer.draw_pixmap(
        EDGE as i32,
        42,
        icon.as_ref(),
        &Default::default(),
        Transform::identity(),
        None,
    );
    Ok((layer, layout))
}

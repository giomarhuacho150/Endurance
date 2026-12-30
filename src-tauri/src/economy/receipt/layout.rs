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
// Guard raster allocations in bytes, independent of the number of participants.
const MAX_RASTER_BYTES: u64 = 256 * 1024 * 1024;
const PEARL: &str = "#F4F4F7";
const GOLD: &str = "#DFC184";
const SUBHEAD: &str = "#E8E8EC";
const SOFT: &str = "#DADADF";
const MUTED: &str = "#BDBDC6";
const ROSE: &str = "#DC6B75";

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
        let mut span = width(font, &line, size);
        if span > max as f32 {
            if numeric || span * 0.8 <= max as f32 {
                // A transfer amount must never be abbreviated or ellipsized.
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
            r##"<text x="{x}" y="{sy}" font-family="{family}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" fill="#040914" fill-opacity="0.58">{line}</text><text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}" fill="{color}">{line}</text>"##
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

fn heading_and_ledger(svg: &mut Svg, receipt: &Receipt, entries: &[&super::Entry], frame: u32) {
    let lang = receipt.language;
    let es = lang == Language::Es;
    let end = frame - EDGE;

    let (raw_guild, raw_region) = match receipt.context.rsplit_once(" · ") {
        Some((g, r)) if !g.trim().is_empty() => (g.trim(), r.trim()),
        _ => (receipt.context.trim(), ""),
    };
    let guild_headline = if raw_guild.is_empty() {
        "Pandora"
    } else {
        raw_guild
    };

    // Top identity bar: Guild centerpiece + slightly larger Activity line on the left;
    // subtle neutral folio ID + region + UTC stamp on the right.
    svg.text(guild_headline, (134, 54), MONEY, 46., PEARL, 560);
    if receipt.subtitle.trim().is_empty() {
        svg.text(&receipt.title, (134, 98), DISPLAY, 33.5, SUBHEAD, frame - 440);
    } else if frame == WIDTH {
        // A long activity name must not push the officer's count off the sheet.
        let subtitle = svg.write(&receipt.subtitle, (694, 98), (MEDIUM, 19., PEARL), 232, "end", false);
        svg.text(&receipt.title, (134, 98), DISPLAY, 29., SUBHEAD, 540 - subtitle);
    } else {
        svg.text(&receipt.title, (134, 98), DISPLAY, 33.5, SUBHEAD, frame - 800);
        svg.write(&receipt.subtitle, (end - 286, 98), (MEDIUM, 23., PEARL), 320, "end", false);
    }

    svg.write(&receipt.folio, (end, 46), (MEDIUM, 16.5, MUTED), 220, "end", false);
    if !raw_region.is_empty() {
        svg.write(raw_region, (end, 73), (MEDIUM, 17.5, SOFT), 240, "end", false);
        svg.write(&receipt.stamp, (end, 98), (REGULAR, 17., MUTED), 250, "end", false);
    } else {
        svg.write(&receipt.stamp, (end, 84), (REGULAR, 17.5, SOFT), 250, "end", false);
    }
    svg.rule(EDGE, 134, frame - 2 * EDGE, 1, 0.22);

    // Tier 1 Hero KPI: Refined Base pay per player scale + Participants on the right,
    // backed by a subtle translucent obsidian glass strip for snow/sky readability.
    let hero_w = frame - 2 * EDGE;
    svg.0.push_str(&format!(
        r##"<rect x="{EDGE}" y="150" width="{hero_w}" height="108" rx="16" fill="#101015" fill-opacity="0.34" stroke="#ffffff" stroke-opacity="0.12"/>"##
    ));
    svg.text(
        match (receipt.audit, es) {
            (true, true) => "Ítems pendientes",
            (true, false) => "Pending items",
            (false, true) => "Pago base por persona",
            (false, false) => "Base pay per player",
        },
        (EDGE + 24, 176),
        MEDIUM,
        20.,
        SOFT,
        590,
    );
    svg.write(
        &format_silver(receipt.base, lang),
        (EDGE + 24, 222),
        (MONEY, 50., GOLD),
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
        match (receipt.audit, es) {
            (true, true) => "Valor pendiente",
            (true, false) => "Pending value",
            (false, true) => "Total de pagos",
            (false, false) => "Total payouts",
        },
        (EDGE + 24, LEDGER_Y + 33),
        MEDIUM,
        22.5,
        SOFT,
        300,
    );
    svg.write(
        &format_silver(receipt.total, lang),
        (end - 24, LEDGER_Y + 33),
        (MONEY, 35., GOLD),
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
            svg.text(&entry.label, (lx, y), MEDIUM, 20., SOFT, 182 + (frame - WIDTH) / 4);
            svg.write(
                &format_silver(entry.amount, lang),
                (rx, y),
                (DISPLAY, 22., if entry.amount < 0 { ROSE } else { GOLD }),
                206 + (frame - WIDTH) / 4,
                "end",
                true,
            );
        }
    }
}

fn table(svg: &mut Svg, receipt: &Receipt, layout: &Layout) {
    let lang = receipt.language;
    let es = lang == Language::Es;
    let end = layout.width - EDGE;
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
        svg.write(
            match (receipt.audit, es) {
                (true, true) => "Pendiente",
                (true, false) => "Pending",
                (false, true) => "Pago final",
                (false, false) => "Final payout",
            },
            (right, top + 26),
            (MEDIUM, label_size, SOFT),
            190,
            "end",
            false,
        );
        svg.rule(x, layout.body_y, layout.column_width, 1, 0.22);

        let (name_size, amount_size, badge_size, max_amount) = if layout.columns == 1 {
            (29., 33., 19.5, 380)
        } else {
            (23., 25., 16., 256)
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
                    r##"<rect x="{stripe_x}" y="{y}" width="{stripe_w}" height="{}" rx="10" fill="#040914" fill-opacity="0.22"/>"##,
                    layout.row_height
                ));
            } else if row > 0 {
                svg.rule(x, y, layout.column_width, 1, 0.09);
            }

            let amount = svg.write(
                &format_silver(player.amount, lang),
                (right, mid),
                (MONEY, amount_size, if player.attention { ROSE } else { GOLD }),
                max_amount,
                "end",
                true,
            );
            let room = layout.column_width.saturating_sub(amount + 16);
            let badge = if player.badge.is_empty() {
                0
            } else {
                (width(MEDIUM, &clean(&player.badge), badge_size).ceil() as u32 + 22)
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
            if badge > 0 {
                let left = x + name + 10;
                let tint = if player.attention { ROSE } else if player.badge.contains('+') { GOLD } else { PEARL };
                let h = badge_size as u32 + 12;
                let by = mid - h / 2;
                svg.0.push_str(&format!(
                    r##"<rect x="{left}" y="{by}" width="{badge}" height="{h}" rx="8" fill="#0E0E13" fill-opacity="0.42" stroke="{tint}" stroke-opacity="0.28"/>"##
                ));
                svg.text(
                    &player.badge,
                    (left + 11, mid),
                    MEDIUM,
                    badge_size,
                    tint,
                    badge.saturating_sub(22),
                );
            }
        }
    }

    if !receipt.pending.is_empty() {
        let py = layout.height - 56;
        let pw = layout.width - 2 * (EDGE - 12);
        let px = EDGE - 12;
        svg.0.push_str(&format!(
            r##"<rect x="{px}" y="{py}" width="{pw}" height="40" rx="10" fill="#101015" fill-opacity="0.54" stroke="{ROSE}" stroke-opacity="0.22"/>"##
        ));
        svg.text(
            &receipt.pending,
            (EDGE, layout.height - 36),
            MEDIUM,
            20.,
            ROSE,
            end - EDGE,
        );
    }
}

pub(super) fn foreground(receipt: &Receipt) -> Result<(Pixmap, Layout), String> {
    if receipt.summary.len() > 32 || FONTS.faces().count() != 5 {
        return Err("Comprobante no válido".into());
    }
    let entries: Vec<_> = receipt.summary.iter().filter(|e| e.amount != 0).collect();
    let layout = Layout::new(
        u32::try_from(receipt.payouts.len()).map_err(|_| "PNG")?,
        entries.len(),
        !receipt.pending.is_empty(),
    );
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
    } else if !receipt.pending.is_empty() {
        let py = height - 56;
        let pw = layout.width - 2 * (EDGE - 12);
        let px = EDGE - 12;
        svg.0.push_str(&format!(
            r##"<rect x="{px}" y="{py}" width="{pw}" height="40" rx="10" fill="#101015" fill-opacity="0.54" stroke="{ROSE}" stroke-opacity="0.22"/>"##
        ));
        svg.text(
            &receipt.pending,
            (EDGE, height - 36),
            MEDIUM,
            20.,
            ROSE,
            WIDTH - 2 * EDGE,
        );
    }

    svg.0.push_str("</svg>");
    let opts = usvg::Options {
        fontdb: Arc::clone(&FONTS),
        font_family: REGULAR.0.to_owned(),
        ..Default::default()
    };
    let tree = usvg::Tree::from_str(&svg.0, &opts).map_err(|e| e.to_string())?;
    let mut layer = Pixmap::new(frame, height).ok_or("PNG")?;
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

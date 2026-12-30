use super::*;
use crate::storage::exports::save_png;

fn example(count: usize) -> Receipt {
    let names = [
        "FrostVanguard",
        "Míriel",
        "TorreNegra",
        "Zafiro",
        "Sombra",
        "Valquíria",
        "Yuuki",
        "Noctis",
        "Castaño",
        "Kepler",
        "VientoNorte",
        "Lysandra",
        "Corvus",
        "Nox",
        "Ragnar",
        "Eldrin",
        "Zeke",
        "Luna",
        "Nébula",
        "Björn",
    ];
    let payouts: Vec<_> = names
        .into_iter()
        .cycle()
        .take(count)
        .enumerate()
        .map(|(i, name)| {
            let (badge, extra) = match i {
                0 => ("Caller", 600_000),
                4 | 9 => ("Scout", 150_000),
                7 => ("−50.000", -50_000),
                _ => ("", 0),
            };
            Payout {
                name: name.into(),
                badge: badge.into(),
                attention: i == 7,
                amount: 1_245_800 + extra,
            }
        })
        .collect();
    let total = payouts.iter().map(|p| p.amount).sum::<i64>();
    Receipt {
        language: Language::Es,
        context: "Boreal · Europa".into(),
        title: "Mazmorra avaloniana".into(),
        stamp: "2026-12-29 · 21:38 UTC".into(),
        folio: "#PND-8042".into(),
        base: 1_245_800,
        players: count as u32,
        subtitle: String::new(),
        audit: false,
        total,
        summary: [
            ("Cofre", total + 570_000),
            ("Reparaciones", -320_000),
            ("Impuesto", -200_000),
            ("Caller", 600_000),
            ("Scouts", 300_000),
            ("Multas", -50_000),
            ("Resto", 0),
        ]
        .into_iter()
        .map(|(label, amount)| Entry {
            label: label.to_string(),
            amount,
        })
        .collect(),
        payouts,
        pending: String::new(),
    }
}

fn export_with_safe(receipt: &Receipt, src: &str, bytes: &[u8], safe_height: f32) -> Vec<u8> {
    let art = Artwork {
        src: src.into(),
        frame: Frame {
            x: 50.,
            y: 50.,
            zoom: 1.,
        },
        safe: SafeArea {
            top: 0.,
            height: safe_height,
        },
    };
    let (layer, _) = layout::foreground(receipt).unwrap();
    composite(layer, &art, bytes).unwrap()
}

fn export_with(receipt: &Receipt, src: &str, bytes: &[u8]) -> Vec<u8> {
    export_with_safe(receipt, src, bytes, 1120. / 1530.)
}

fn export(receipt: &Receipt) -> Vec<u8> {
    export_with(
        receipt,
        "/assets/banners/banner-17.jpg",
        include_bytes!("../../../../public/assets/banners/banner-17.jpg"),
    )
}

#[test]
fn real_png_has_text_in_each_region_and_repeatable_bytes() {
    let data = example(12);
    let (_, meta) = layout::foreground(&data).unwrap();
    assert_eq!(meta.columns, 1);
    assert_eq!(meta.rows, 12);
    assert!(meta.height > meta.width, "receipt must be a vertical poster");

    let png = export(&data);
    let second = export(&data);
    assert!(png == second, "consecutive exports differ");

    let image = Pixmap::decode_png(&png).unwrap();
    assert_eq!((image.width(), image.height()), (1000, meta.height));

    // Verify glyphs are crisp across guild centerpiece, activity title, folio/meta,
    // hero base pay, participants, total payouts, summary breakdown, first and last rows.
    for (x, y, w, h) in [
        (130, 32, 360, 88),
        (730, 34, 220, 78),
        (74, 188, 380, 62),
        (780, 190, 148, 58),
        (680, 286, 250, 48),
        (74, 356, 390, 40),
        (52, meta.body_y + 8, 320, 48),
        (640, meta.body_y + 11 * meta.row_height + 8, 310, 48),
    ] {
        let pixels = (y..y + h)
            .flat_map(|j| (x..x + w).map(move |i| (i, j)))
            .filter(|&(i, j)| {
                image
                    .pixel(i, j)
                    .is_some_and(|p| {
                        let pearl = p.red() > 185 && p.green() > 185 && p.blue() > 190;
                        let gold = p.red() > 180 && p.green() > 150 && p.blue() > 95 && p.blue() < 150;
                        pearl || gold
                    })
            })
            .count();
        assert!(pixels > 90, "missing receipt glyphs at {x},{y}: {pixels}");
    }

    for rgb in [[244, 244, 247], [223, 193, 132], [220, 107, 117]] {
        assert!(image.pixels().iter().any(|p| [p.red(), p.green(), p.blue()] == rgb),
            "missing receipt palette color {rgb:?}");
    }

    if let Some(output) = std::env::var_os("PANDORA_RECEIPT_PROOFS") {
        let dir = Path::new(&output);
        std::fs::create_dir_all(dir).unwrap();
        save_png(dir, Some(&data.folio), &png).unwrap();
        let mut mandatory = example(12);
        mandatory.context = "MANDATORY · América".into();
        mandatory.title = "World Boss · 06:00 UTC".into();
        std::fs::write(
            dir.join("receipt-snow-bright.png"),
            export_with(
                &mandatory,
                "/assets/banners/wallpaper-fort-sterling-winter.jpg",
                include_bytes!("../../../../public/assets/banners/wallpaper-fort-sterling-winter.jpg"),
            ),
        )
        .unwrap();
        std::fs::write(
            dir.join("receipt-hellgate-dark.png"),
            export_with(
                &mandatory,
                "/assets/banners/wallpaper-hellgate-lava.jpg",
                include_bytes!("../../../../public/assets/banners/wallpaper-hellgate-lava.jpg"),
            ),
        )
        .unwrap();
        let mut billions = example(12);
        billions.base = 2_230_920_810;
        billions.total = 26_771_049_720;
        for p in &mut billions.payouts {
            p.amount = 2_230_920_810;
        }
        std::fs::write(dir.join("receipt-billions.png"), export(&billions)).unwrap();
        let mut rastreo = example(4);
        rastreo.context = "Boreal · Europa".into();
        rastreo.title = "Rastreo · 09:00 UTC".into();
        rastreo.summary.clear();
        std::fs::write(
            dir.join("receipt-4-rastreo.png"),
            export_with_safe(
                &rastreo,
                "/assets/banners/banner-01.jpg",
                include_bytes!("../../../../public/assets/banners/banner-01.jpg"),
                0.7,
            ),
        )
        .unwrap();
        for n in [4, 5, 12, 24, 25, 60, 200] {
            std::fs::write(dir.join(format!("receipt-{n}.png")), export(&example(n))).unwrap();
        }
    }

    let dir = std::env::temp_dir().join(format!("pandora-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let first = save_png(&dir, Some(&data.folio), &png).unwrap();
    let next = save_png(&dir, Some(&data.folio), &second).unwrap();
    assert_ne!(first, next);
    assert!(std::fs::read(first).unwrap() == std::fs::read(next).unwrap());
    std::fs::remove_dir_all(dir).unwrap();

    // Lock the same encoded bytes on the Windows and Linux CI runners.
    #[cfg(target_arch = "x86_64")]
    assert_eq!(crc32fast::hash(&png), 0x43e2_cade, "receipt rendering drift: 0x{:08x}", crc32fast::hash(&png));
}

#[test]
fn roster_boundaries_balance_every_column_and_sanitize_inputs() {
    for (count, columns) in [(0, 1), (1, 1), (4, 1), (5, 1), (8, 1), (12, 1), (20, 1), (21, 2), (50, 2), (51, 3), (105, 3), (106, 4), (200, 4), (301, 4)] {
        let layout = layout::Layout::new(count, 7, true);
        assert_eq!(layout.width == 1000, count <= 20);
        let mut next = 0;
        for column in 0..columns {
            let (start, length) = layout.column_span(count as usize, column);
            assert_eq!(next, start);
            assert!(layout.rows.abs_diff(length as u32) <= 1);
            next += length;
            assert!(layout.edge * 2 + column * (layout.gap + layout.column_width)
                + layout.column_width <= layout.width);
        }
        assert_eq!(next, count as usize);
        assert_eq!(layout.columns, columns);
        assert!(layout.height <= 6400);
        if layout.rows > 0 {
            let tail = layout.height - (layout.body_y + layout.rows * layout.row_height);
            assert_eq!(tail, 84, "unexpected bottom void for count={count}: tail={tail}");
        }
    }

    // 4-player Rastreo without extra deductions stays tightly cropped (no wasted bottom void).
    let rastreo_layout = layout::Layout::new(4, 0, false);
    assert_eq!(rastreo_layout.columns, 1);
    assert_eq!(rastreo_layout.rows, 4);
    assert_eq!(rastreo_layout.row_height, 76);
    assert_eq!(rastreo_layout.height, 770);

    // 200-player full raster + composite allocation guard & determinism check
    let mut big = example(200);
    big.base = 22_309_208_100;
    big.total = 4_461_841_620_000;
    big.pending = "Por devolver · FrostVanguard (×2), TorreNegra (×1)".into();
    let (big_fg_a, big_layout) = layout::foreground(&big).unwrap();
    let (big_fg_b, _) = layout::foreground(&big).unwrap();
    assert_eq!(big_fg_a.data(), big_fg_b.data());
    assert_eq!(big_layout.columns, 4);
    assert_eq!(big_layout.rows, 50);
    let big_png = composite(
        big_fg_a,
        &Artwork {
            src: "/assets/banners/banner-17.jpg".into(),
            frame: Frame {
                x: 50.,
                y: 50.,
                zoom: 1.,
            },
            safe: SafeArea {
                top: 0.,
                height: 1120. / 1530.,
            },
        },
        include_bytes!("../../../../public/assets/banners/banner-17.jpg"),
    )
    .unwrap();
    let decoded_big = Pixmap::decode_png(&big_png).unwrap();
    assert_eq!(decoded_big.width(), big_layout.width);
    assert!(decoded_big.height() <= 6400);

    let mut data = example(7);
    data.language = Language::En;
    data.title = "<image href=\"file:///\" /> &".repeat(1000);
    data.payouts[0].name = "Ángel & <Ana>".repeat(100);
    data.payouts[0].amount = i64::MAX;
    let (image, _) = layout::foreground(&data).unwrap();
    data.summary.retain(|line| line.amount != 0);
    let (same, _) = layout::foreground(&data).unwrap();
    assert!(image.data() == same.data());
    assert!(catalog_path("/assets/banners/banner-../../file.jpg").is_err());
    assert!(catalog_path("/assets/banners/banner-40.jpg").is_ok());
}

#[test]
fn wide_cta_png_preserves_first_and_last_transfers_in_every_column() {
    for (count, columns) in [(30, 2), (80, 3), (250, 4)] {
        let mut receipt = example(count);
        receipt.subtitle = "3 cofres de castillo".into();
        receipt.audit = count == 80;
        receipt.payouts[count - 1].name = "Ángel & <Ana>".repeat(100);
        receipt.payouts[count - 1].badge = "Guardaespaldas".into();
        receipt.payouts[count - 1].amount = i64::MAX;
        let (layer, layout) = layout::foreground(&receipt).unwrap();
        assert_eq!(layout.columns, columns);
        assert!(layout.width > 1000);
        let png = layer.encode_png().unwrap();
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        let image = Pixmap::decode_png(&png).unwrap();
        assert_eq!((image.width(), image.height()), (layout.width, layout.height));
        for col in 0..columns {
            let x = layout.edge + col * (layout.column_width + layout.gap);
            let right = x + layout.column_width;
            let (_, length) = layout.column_span(count, col);
            for row in [0, length as u32 - 1] {
                let top = layout.body_y + row * layout.row_height;
                let bottom = top + layout.row_height;
                assert!(bottom < image.height());
                let glyphs = |left, end| (top..bottom).flat_map(|y| (left..end).map(move |x| (x,y)))
                    .filter(|&(x,y)| image.pixel(x,y).is_some_and(|p| p.red() > 180)).count();
                assert!(glyphs(x, x + 150) > 40, "missing name in column {col} row {row}");
                assert!(glyphs(right - 150, right) > 40, "missing amount in column {col} row {row}");
                assert_eq!(glyphs(right + 4, right + layout.gap / 2), 0, "overflow");
            }
        }
    }
}

#[test]
fn alliance_receipt_over_three_hundred_composites_the_officer_banner() {
    let mut receipt = example(321);
    receipt.subtitle = "3 cofres de castillo".into();
    let png = export_with_safe(
        &receipt,
        "/assets/banners/banner-39.jpg",
        include_bytes!("../../../../public/assets/banners/banner-39.jpg"),
        0.7,
    );
    let decoded = Pixmap::decode_png(&png).unwrap();
    assert_eq!(decoded.width(), 2560);
    let summary = receipt.summary.iter().filter(|e| e.amount != 0).count();
    let layout = layout::Layout::new(321, summary, !receipt.pending.is_empty());
    assert_eq!(layout.rows, 81);
    assert_eq!(decoded.height(), layout.height);
}

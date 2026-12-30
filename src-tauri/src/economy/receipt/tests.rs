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
        players: count as u16,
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
                    .is_some_and(|p| p.red() > 166 && p.green() > 180 && p.blue() > 198)
            })
            .count();
        assert!(pixels > 90, "missing receipt glyphs at {x},{y}: {pixels}");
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
    assert_eq!(crc32fast::hash(&png), 0xeda8_10be, "receipt rendering drift: 0x{:08x}", crc32fast::hash(&png));
}

#[test]
fn roster_boundaries_are_vertical_safe_up_to_200_players_and_sanitize_inputs() {
    for (count, columns) in [(0, 1), (1, 1), (4, 1), (5, 1), (8, 1), (12, 1), (24, 1), (25, 2), (60, 2), (200, 2)] {
        let layout = layout::Layout::new(count, 7, true);
        assert_eq!(layout.width, 1000);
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
    assert_eq!(big_layout.columns, 2);
    assert_eq!(big_layout.rows, 100);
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
    assert_eq!(decoded_big.width(), 1000);
    assert!(decoded_big.height() <= 6400);

    // >200 players rejected cleanly
    assert!(layout::foreground(&example(201)).is_err());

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

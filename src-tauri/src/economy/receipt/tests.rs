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
                pending: String::new(),
                attention: i == 7,
                silver: 0,
                missing: Vec::new(),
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
        folio: "#END-8042".into(),
        base: 1_245_800,
        players: count as u32,
        subtitle: String::new(),
        audit: false,
        deposit: false,
        headings: None,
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
            show_zero: false,
            label: label.to_string(),
            amount,
        })
        .collect(),
        payouts,
        pending: String::new(),
    }
}

fn audit_example(count: usize) -> Receipt {
    let mut data = example(count);
    data.audit = true;
    data.title = "Castillos / Roaming".into();
    data.subtitle = "3 cofres de castillo".into();
    data.headings = Some(AuditHeadings {
        pending: "Ítems pendientes".into(),
        players: "Participantes".into(),
        silver: "Plata pendiente".into(),
        items: "Ítems".into(),
        detail: "Objetos pendientes por jugador".into(),
    });
    data.summary = [("Depositado", 45), ("Jugadores con pendientes", 2), ("Vaciado de cofre", 1)]
        .into_iter().map(|(label, amount)| Entry { show_zero: false, label: label.into(), amount }).collect();
    data.base = 5;
    data.total = 345_678;
    for player in &mut data.payouts {
        player.badge = "Entregado".into();
        player.amount = 0;
        player.attention = false;
    }
    let first = &mut data.payouts[0];
    first.name = "Ashvale".into();
    first.amount = 2;
    first.silver = data.total;
    first.attention = true;
    first.badge = "Pendiente".into();
    first.missing = vec!["1× Alabarda del gran maestro .2".into(), "1× Túnica de pureza .1".into()];
    let last = data.payouts.last_mut().unwrap();
    last.amount = 3;
    last.attention = true;
    last.badge = "Retiró".into();
    last.missing = vec!["3× Capa del maestro".into()];
    data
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
                        p.red() > 185 && p.green() > 185 && p.blue() > 190
                    })
            })
            .count();
        assert!(pixels > 90, "missing receipt glyphs at {x},{y}: {pixels}");
    }

    for rgb in [[244, 246, 251], [96, 165, 250], [224, 93, 111]] {
        assert!(image.pixels().iter().any(|p| [p.red(), p.green(), p.blue()] == rgb),
            "missing receipt palette color {rgb:?}");
    }

    if let Some(output) = std::env::var_os("ENDURANCE_RECEIPT_PROOFS") {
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

    let dir = std::env::temp_dir().join(format!("endurance-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let first = save_png(&dir, Some(&data.folio), &png).unwrap();
    let next = save_png(&dir, Some(&data.folio), &second).unwrap();
    assert_ne!(first, next);
    assert!(std::fs::read(first).unwrap() == std::fs::read(next).unwrap());
    std::fs::remove_dir_all(dir).unwrap();

    // Lock the borderless role and adjustment labels on Windows and Linux.
    #[cfg(target_arch = "x86_64")]
    assert_eq!(crc32fast::hash(&png), 0x3f71_b294, "receipt rendering drift: 0x{:08x}", crc32fast::hash(&png));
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
    big.pending = "Pendiente de cofre: FrostVanguard (×2), TorreNegra (×1)".into();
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
        let mut receipt = if count == 80 { audit_example(count) } else { example(count) };
        receipt.subtitle = "3 cofres de castillo".into();
        receipt.payouts[count - 1].name = "Ángel & <Ana>".repeat(100);
        receipt.payouts[count - 1].badge = "Scout".into();
        receipt.payouts[count - 1].amount = i64::MAX;
        receipt.payouts[count - 1].silver = i64::MAX;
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

#[test]
fn pending_text_is_borderless_between_name_and_transfer_without_a_duplicate_footer() {
    for (count, language, label) in [(5, Language::Es, "Falta loot"), (106, Language::En, "Missing loot")] {
        let mut receipt = example(count);
        receipt.language = language;
        let player = &mut receipt.payouts[0];
        player.name = "VanguardiaDelNorte".repeat(4);
        player.pending = label.into();
        player.amount = i64::MAX;
        let (_, inline) = layout::foreground_svg(&receipt).unwrap();
        receipt.pending = "Pendiente de cofre: VanguardiaDelNorte (×1)".into();
        let (svg, with_summary) = layout::foreground_svg(&receipt).unwrap();
        assert_eq!(inline.height, with_summary.height);
        assert!(!svg.contains("Pendiente de cofre"));
        assert_eq!(svg.matches(&format!(r##"fill="#E05D6F">{label}</text>"##)).count(), 1);
        assert!(!svg.split("<rect ").skip(1).any(|rect| {
            rect.split_once("/>").is_some_and(|(attrs, _)| attrs.contains("#E05D6F"))
        }));
        let (layer, layout) = layout::foreground(&receipt).unwrap();
        let image = Pixmap::decode_png(&layer.encode_png().unwrap()).unwrap();
        let left = layout.edge;
        let right = left + layout.column_width;
        let row = layout.body_y..layout.body_y + layout.row_height;
        let columns = |rgb| {
            (left..right).filter(|&x| row.clone().any(|y| {
                image.pixel(x, y).is_some_and(|p| [p.red(), p.green(), p.blue()] == rgb)
            })).collect::<Vec<_>>()
        };
        let crimson = columns([224, 93, 111]);
        let pearl = columns([244, 246, 251]);
        assert!(crimson.len() > 15 && pearl.len() > 60);
        let start = crimson[0];
        let end = *crimson.last().unwrap();
        assert!(pearl[0] + 60 < start && end + 80 < right);
        assert!(pearl.iter().all(|&x| x + 10 < start || x > end + 10));
        assert!(*pearl.last().unwrap() > right - 10);
    }
}

#[test]
fn castle_split_keeps_the_activity_roles_and_footer_in_full() {
    let mut receipt = example(5);
    receipt.title = "Castillos / Roaming".into();
    receipt.subtitle = "3 cofres de castillo".into();
    receipt.pending = "Pendiente de cofre: Ashvale (×2)".into();
    let (svg, layout) = layout::foreground_svg(&receipt).unwrap();
    for label in ["Castillos / Roaming", "3 cofres de castillo", "Scout", "Caller", &receipt.pending] {
        assert!(svg.contains(&format!(">{label}</text>")), "{label}");
    }
    assert!(!svg.contains('…'));
    let png = Pixmap::decode_png(&export(&receipt)).unwrap();
    assert_eq!((png.width(), png.height()), (layout.width, layout.height));
    let footer = (layout.height - 50..layout.height - 20)
        .flat_map(|y| (layout.edge..layout.edge + 310).map(move |x| (x, y)));
    assert!(footer.filter_map(|(x, y)| png.pixel(x, y))
        .any(|p| [p.red(), p.green(), p.blue()] == [224, 93, 111]));
}

#[test]
fn audit_png_has_readable_item_lines_and_a_clear_bottom_margin() {
    let mut data = audit_example(5);
    let (svg, layout) = layout::foreground_svg(&data).unwrap();
    assert!(layout.body_y < 360);
    assert!(!svg.contains('…'));
    for label in ["Entregado", "Pendiente", "Retiró", "Plata pendiente",
        "Objetos pendientes por jugador", "1× Alabarda del gran maestro .2, 1× Túnica de pureza .1",
        "3× Capa del maestro"] {
        assert!(svg.contains(&format!(">{label}</text>")), "{label}");
    }
    let png = export_with_safe(&data, "/assets/banners/banner-39.jpg",
        include_bytes!("../../../../public/assets/banners/banner-39.jpg"), 0.7);
    let decoded = Pixmap::decode_png(&png).unwrap();
    assert_eq!((decoded.width(), decoded.height()), (layout.width, layout.height));
    // Check the foreground in isolation so bright areas of the painting cannot mask clipping.
    let (layer, _) = layout::foreground(&data).unwrap();
    let sheet = Pixmap::decode_png(&layer.encode_png().unwrap()).unwrap();
    let top = layout.body_y + layout.rows * layout.row_height + 30;
    for y in [top + 62, top + 96] {
        assert!(y + 22 < sheet.height());
        let glyphs = |left, end| (y - 12..y + 12)
            .flat_map(|j| (left..end).map(move |i| (i, j)))
            .filter(|&(i, j)| sheet.pixel(i, j).is_some_and(|p| p.red() > 165)).count();
        assert!(glyphs(52, 126) > 40);
        assert!(glyphs(190, 400) > 100);
        assert_eq!(glyphs(sheet.width() - 48, sheet.width()), 0);
    }
    let mut plain = audit_example(5);
    for player in &mut plain.payouts {
        player.missing.clear();
        player.amount = 0;
        player.attention = false;
    }
    plain.base = 0;
    let (empty, smaller) = layout::foreground_svg(&plain).unwrap();
    assert!(!empty.contains("Objetos pendientes por jugador"));
    assert!(smaller.height < layout.height);

    data.payouts[0].missing = vec!["1× <Túnica> & Capa".repeat(90); 40];
    let (long, same) = layout::foreground_svg(&data).unwrap();
    assert!(long.contains("&lt;Túnica&gt; &amp; Capa"));
    assert!(long.contains("…  +39"));
    assert_eq!(same.height, layout.height);
}

#[test]
fn guild_deposit_renders_without_payout_headings_or_zero_rows() {
    let mut receipt = example(0);
    receipt.deposit = true;
    receipt.summary.clear();
    receipt.title = "ZvZ / CTA".into();
    receipt.subtitle = "Avalanche Ravine".into();
    receipt.total = 4_490_000;
    receipt.players = 88;
    receipt.base = 4;
    receipt.pending = "Faltantes · 2".into();
    let (svg, layout) = layout::foreground_svg(&receipt).unwrap();
    assert_eq!(layout.rows, 0);
    for text in ["Depósito", "4.490.000", "Cofres abiertos", "Avalanche Ravine"] {
        assert!(svg.contains(text), "{text}");
    }
    assert!(!svg.contains("Faltantes"));
    assert!(!svg.contains("Pago base") && !svg.contains("Total de pagos"));
    assert!(layout::foreground(&receipt).is_ok());
}

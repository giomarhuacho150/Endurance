use super::*;
use Protocol16Value::{Bool, Byte, Int, Long, StringArray};

const LOCAL: i64 = 37439;
fn request(code: i32, params: impl IntoIterator<Item = (u8, Protocol16Value)>) -> PhotonMessage {
    PhotonMessage::OperationRequest {
        op_code: 1,
        albion_code: code,
        parameters: params.into_iter().collect(),
    }
}
fn response(code: i32, params: impl IntoIterator<Item = (u8, Protocol16Value)>) -> PhotonMessage {
    PhotonMessage::OperationResponse {
        op_code: 1,
        albion_code: code,
        return_code: 0,
        debug_message: None,
        parameters: params.into_iter().collect(),
    }
}
fn quotes(code: i32, price: i64) -> PhotonMessage {
    response(
        code,
        [(
            0,
            StringArray(vec![format!(
                r#"{{"Id":77,"UnitPriceSilver":{}}}"#,
                price * 10000
            )]),
        )],
    )
}
fn money(amount: i64) -> PhotonMessage {
    event(81, [(0, Long(LOCAL)), (1, Long(amount * 10000))])
}
fn replay(
    messages: impl IntoIterator<Item = PhotonMessage>,
) -> super::super::tracker::LiveSessionPayload {
    let (catalog, db) = build_test_catalog_and_db();
    let mut t = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    for (i, msg) in [
        local_join(),
        event(232, [(2, Protocol16Value::String("Partner".into()))]),
    ]
    .into_iter()
    .chain(messages)
    .enumerate()
    {
        t.process_message(&msg, i as i64 * 100, &catalog, &db);
    }
    assert_eq!(t.build_combat_loot_update(5000).party_total_loot_silver, 0);
    t.build_live_session_payload(5000)
}

#[test]
fn quoted_direct_buys_survive_missing_initial_balance_and_either_packet_order() {
    for (qty, price, total) in [(1, 3182, 3182), (160, 232, 37120), (150, 129, 19350)] {
        for before in [true, false] {
            let buy = request(
                83,
                [(0, Long(7)), (1, Int(qty)), (2, Long(77)), (3, Bool(true))],
            );
            let ok = response(83, [(0, Bool(true))]);
            let debit = money(100000 - total);
            let mut messages = vec![money(100000), quotes(81, price), buy.clone()];
            messages.extend(if before {
                [debit, ok.clone()]
            } else {
                [ok.clone(), debit]
            });
            assert_eq!(replay(messages).silver_spent.purchases, total);
            let s = replay([quotes(81, price), buy, money(100000 - total), ok]).silver_spent;
            assert_eq!((s.purchases, s.other, s.taxes), (total, 0, 0));
        }
    }
}

#[test]
fn buy_orders_separate_reservation_fee_and_price_improvement() {
    for (qty, price, fee, refund, paid) in [
        (3, 4999, 375, 0, 15372),
        (1, 7019, 175, 0, 7194),
        (4, 3233, 323, 2945, 10310),
    ] {
        let after = 50000 - price * qty - fee;
        let s = replay([
            money(50000),
            request(
                80,
                [
                    (0, Long(7)),
                    (1, Int(12)),
                    (2, Int(qty as i32)),
                    (3, Int(1)),
                    (4, Int(720)),
                    (5, Long(price * 10000)),
                ],
            ),
            money(after),
            money(after + refund),
            response(
                80,
                if qty > 1 {
                    vec![(0, Bool(true))]
                } else {
                    vec![]
                },
            ),
        ])
        .silver_spent;
        assert_eq!(
            (s.purchases + s.taxes, s.setup_fees, s.other),
            (paid, fee, 0)
        );
    }
}

#[test]
fn instant_sale_reports_net_and_deducts_tax_once() {
    let s = replay([
        money(10000),
        quotes(82, 2950),
        request(315, [(1, Long(77)), (4, Int(1))]),
        money(12832),
        response(315, []),
    ]);
    assert_eq!(
        (s.silver_spent.sale_net, s.silver_spent.sale_tax),
        (2832, 118)
    );
    assert_eq!(s.estimated_silver - s.silver_spent.taxes, 2832);
}

#[test]
fn trade_tracks_both_legs_and_ignores_offer_edits_and_cancellation() {
    for (sent, received, split) in [
        (100, 0, false),
        (0, 100, false),
        (100, 100, false),
        (100, 100, true),
        (200, 100, false),
    ] {
        let offer = |id, rev, g: i64, r: i64| {
            event(
                178,
                [
                    (0, Int(id)),
                    (1, Int(rev)),
                    (2, Long(g * 10000)),
                    (4, Long(r * 10000)),
                ],
            )
        };
        let s = replay([
            money(1000),
            offer(1, 2, 500, 0),
            event(177, [(0, Int(1))]),
            offer(2, 4, sent, received),
            offer(2, 3, 300, 0),
            money(if split { 1000 - sent } else { 1000 }),
            money(1000 + received - sent),
            event(179, [(0, Int(2))]),
            event(179, [(0, Int(2))]),
        ]);
        let w = s.silver_spent;
        assert_eq!(
            (w.trades, w.trade_received, w.purchases, w.other),
            (sent, received, 0, 0)
        );
        assert_eq!(s.estimated_silver - w.trades, received - sent);
    }
}

#[test]
fn station_fee_and_local_fame_ignore_retransmits_and_remote_players() {
    for (kind, qty, fee, base, bonus) in [(1, 5, 1980, 1152, 115), (2, 75, 2115, 216, 108)] {
        let fame = |actor, amount: i64| {
            event(
                82,
                [
                    (0, Long(actor)),
                    (1, Long(990000000)),
                    (2, Long(amount * 10000)),
                    (5, Bool(kind == 2)),
                ],
            )
        };
        // Synthetic extra award for the chat bonus. No inferred percentage.
        let extra = if kind == 1 {
            fame(LOCAL, bonus)
        } else {
            event(82, [])
        };
        let done = event(71, [(0, Long(LOCAL)), (1, Long(7))]);
        let building = event(
            66,
            [(0, Long(LOCAL)), (1, Long(55)), (2, Long(7)), (4, Byte(1))],
        );
        let s = replay([
            money(10000),
            request(
                55,
                [
                    (1, Long(7)),
                    (2, Byte(1)),
                    (3, Byte(kind)),
                    (4, Long(fee * 10000)),
                    (7, Int(123)),
                    (9, Int(qty)),
                ],
            ),
            event(81, [(0, Long(999)), (1, Long(0))]),
            money(10000 - fee),
            fame(999, base),
            event(82, [(2, Long(500000))]),
            fame(LOCAL, base),
            extra.clone(),
            done.clone(),
            building.clone(),
            fame(LOCAL, base),
            extra,
            done,
            building,
        ]);
        assert_eq!((s.total_fame, s.satchel_fame), (base + bonus, 0));
        let w = s.silver_spent;
        assert_eq!(
            (w.station_fees, w.taxes, w.purchases, w.other),
            (fee, fee, 0, 0)
        );
    }
}

#[test]
fn station_batch_preserves_equal_awards_before_completion() {
    let fame = event(
        82,
        [(0, Long(LOCAL)), (1, Long(100000000)), (2, Long(7200000))],
    );
    let done = event(71, [(0, Long(LOCAL)), (1, Long(7))]);
    let s = replay([
        fame.clone(),
        fame.clone(),
        done.clone(),
        fame.clone(),
        fame,
        done,
    ]);
    assert_eq!(s.total_fame, 1440);
}

#[test]
fn reservations_use_actual_fractional_debits_and_ignore_unrelated_drops() {
    let balance = |raw| event(81, [(0, Long(LOCAL)), (1, Long(raw))]);
    let order = |qty, price| request(80, [(2, Int(qty)), (5, Long(price))]);
    let s = replay([
        balance(600_000_000),
        order(4, 32_330_000),
        balance(400_000_000),
        balance(267_447_000),
        balance(274_827_000),
        balance(289_547_000),
        balance(296_897_000),
        response(80, [(0, Bool(true))]),
        order(1, 70_150_000),
        balance(224_993_250),
        response(80, []),
    ])
    .silver_spent;
    assert_eq!((s.purchases, s.setup_fees, s.other), (17002, 498, 20000));
}

#[test]
fn later_net_trade_debit_is_not_a_second_charge() {
    let s = replay([
        money(1000),
        event(
            178,
            [(0, Int(1)), (2, Long(2_000_000)), (4, Long(1_000_000))],
        ),
        event(179, [(0, Int(1))]),
        money(900),
        money(850),
    ])
    .silver_spent;
    assert_eq!((s.trades, s.trade_received, s.other), (200, 100, 50));
}

#[test]
fn market_mail_counts_each_id_once_and_dates_profit_by_the_mail() {
    use Protocol16Value::{Array, ByteArray, IntArray, String as Text};

    let (catalog, db) = build_test_catalog_and_db();
    let server = AlbionServer::Europe;
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), server);
    let at = chrono::DateTime::parse_from_rfc3339("2027-01-02T00:00:00Z")
        .unwrap().timestamp_millis();
    let old_mail_ticks = (at - 3 * 86_400_000) * 10_000 + 621_355_968_000_000_000;
    let types = [
        "MARKETPLACE_BUYORDER_FINISHED_SUMMARY",
        "MARKETPLACE_SELLORDER_FINISHED_SUMMARY",
        "MARKETPLACE_SELLORDER_EXPIRED_SUMMARY",
        "BLACKMARKET_SELLORDER_EXPIRED_SUMMARY",
        "MARKETPLACE_BUYORDER_EXPIRED_SUMMARY",
        "MARKETPLACE_BUYORDER_EXPIRED_SUMMARY",
        "MARKETPLACE_SELLORDER_EXPIRED_SUMMARY",
    ];
    let ids = [31, 32, 33, 34, 35, 36, 37];
    let infos = response(174, [
        (0, ByteArray(vec![1; 16])),
        (3, IntArray(ids.to_vec())),
        (7, StringArray(vec!["4314".into(); ids.len()])),
        (11, StringArray(types.map(str::to_owned).to_vec())),
        (12, Array(vec![Long(old_mail_ticks); ids.len()])),
    ]);
    let mails = [
        (31, "2|T4_BAG|10000000|5000000|50000", 0, 1030),
        (32, "1|T4_BAG|10000000|10000000", 935, 0),
        (33, "1|4|20000000|T4_BAG", 1870, 0),
        (34, "1|4|30000000|T4_BAG", 2805, 0),
        (35, "2|4|20000000|T4_BAG|50000", 0, 2055),
        (36, "4|4|20000000|T4_BAG", 0, 0),
        (37, "0|2|0|T4_BAG", 0, 0),
    ];
    tracker.process_message(&local_join(), at, &catalog, &db);
    tracker.process_message(&infos, at, &catalog, &db);
    let read = |id, body: &str| response(176, [(0, Long(id)), (1, Text(body.into()))]);
    let (mut income, mut spent) = (0, 0);
    for (id, body, expected_income, expected_spent) in mails {
        for _ in 0..2 {
            tracker.process_message(&read(id, body), at, &catalog, &db);
        }
        income += expected_income;
        spent += expected_spent;
        let session = tracker.build_live_session_payload(at);
        assert_eq!((session.market_mail_income, session.market_mail_spent), (income, spent));
        assert_eq!(session.estimated_silver, 0);
    }
    assert_eq!(tracker.build_live_session_payload(at).market_mail_count, 5);
    assert_eq!(tracker.build_combat_loot_update(at).party_total_loot_silver, 0);

    // Reopening the mailbox after a process restart must also preserve the original entry.
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), server);
    for message in [local_join(), infos, read(35, mails[4].1)] {
        tracker.process_message(&message, at, &catalog, &db);
    }
    assert_eq!(tracker.build_live_session_payload(at).market_mail_spent, 0);
    for (month, expected) in [("2026-12", income - spent), ("2027-01", 0)] {
        let profit = serde_json::to_value(db.farming_month(server, "EldrinSilver", month).unwrap()).unwrap();
        assert_eq!(profit["market_mail_net"], expected);
        assert_eq!(profit["market_mail_net_total"], income - spent);
        assert_eq!(profit["estimated_silver"], 0);
    }
}

#[test]
fn respec_and_repair_reconcile_the_actual_balance_in_either_order() {
    use Protocol16Value::{Array, IntArray};
    for before in [true, false] {
        let respec = event(84, [
            (0, if before { IntArray(vec![0, 10_000_000]) } else { Array(vec![Long(0), Long(10_000_000)]) }),
            (2, Int(300_000)),
            (3, Long(400_000)),
        ]);
        let repair = request(55, [(0, Long(1000)), (1, Int(7)), (2, Byte(2)), (4, Long(600_000))]);
        let finished = event(66, [(0, Long(LOCAL)), (1, Long(1010)), (2, Int(7)), (4, Byte(2))]);
        let mut messages = vec![money(1000)];
        messages.extend(if before { [money(960), respec] } else { [respec, money(960)] });
        messages.extend(if before { [money(900), repair.clone()] } else { [repair.clone(), money(900)] });
        messages.extend([repair, finished.clone(), finished]);
        let session = replay(messages);
        assert_eq!(session.respec.balance_fp, Some(10_000_000));
        assert_eq!(session.respec.gained_fp, 300_000);
        assert_eq!(session.respec.paid_silver_fp, 400_000);
        let wallet = session.silver_spent;
        assert_eq!((wallet.auto_respec, wallet.repairs, wallet.other, wallet.purchases, wallet.taxes), (40, 60, 0, 0, 0));
    }
}

#[test]
fn take_silver_retains_fixed_point_breakdown_without_crediting_ground_loot_twice() {
    use Protocol16Value::String as Text;
    let take = event(62, [
        (0, Long(LOCAL)), (1, Long(123)), (2, Int(7)), (3, Long(1_000_001)),
        (4, Int(15_001)), (5, Int(30_000)), (6, Int(5_000)), (7, Bool(true)),
    ]);
    let ground = event(278, [(2, Text("eldrinsilver".into())), (3, Bool(true)), (5, Long(950_000))]);
    for take_first in [true, false] {
        let (catalog, db) = build_test_catalog_and_db();
        let server = AlbionServer::Europe;
        let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), server);
        let (first, second) = if take_first { (&take, &ground) } else { (&ground, &take) };
        let party = event(232, [(2, Text("Partner".into()))]);
        for (i, message) in [&local_join(), &party, first, second, &take].into_iter().enumerate() {
            tracker.process_message(message, i as i64, &catalog, &db);
        }
        let session = tracker.build_live_session_payload(10);
        let totals = session.silver_pickups;
        assert_eq!((totals.pre_tax_fp, totals.net_fp, totals.premium), (1_000_001, 950_000, Some(true)));
        assert_eq!((totals.cluster_tax_fp, totals.guild_tax_fp, totals.alliance_penalty_fp), (15_001, 30_000, 5_000));
        assert_eq!((session.estimated_silver, session.silver_spent.withheld), (95, 5));
        assert_eq!(tracker.build_combat_loot_update(10).party_total_loot_silver, 95);
    }
    let capped = replay([event(62, [(0, Long(LOCAL)), (3, Int(10_000)), (4, Int(20_000))])]);
    assert_eq!((capped.estimated_silver, capped.silver_pickups.net_fp, capped.silver_pickups.cluster_tax_fp), (0, 0, 20_000));
}

#[test]
fn zone_content_resolves_on_join_with_descriptor_catalog_and_parent_modes() {
    use crate::capture::zone::ContentType::*;
    use Protocol16Value::String as Text;

    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    let uuid = "a2389094-d08e-4e7a-b25b-485222ef1364";
    for (i, (destination, next, expected, parent)) in [
        (format!("@mists@{uuid}"), uuid, Mists, "4314"),
        (format!("@mistsdungeon@{uuid}"), uuid, KnightfallAbbey, "4314"),
        ("TNL-050".into(), "TNL-050", AvalonTunnel, "4314"),
        ("TNL-151".into(), "TNL-151", AvalonTunnel, "4314"),
        ("DNG-MOR-01-MAIN-05".into(), "DNG-MOR-01-MAIN-05", StaticDungeon, "5000"),
        ("DNG-MISTS-UND-WIP-01-01".into(), "DNG-MISTS-UND-WIP-01-01", Mists, "4314"),
        (format!("@corrupteddungeon@{uuid}"), uuid, CorruptedDungeon, "4314"),
        (format!("@hellcluster_randomdungeon@{uuid}"), uuid, Hellgate, "4314"),
        ("4314".into(), "4314", OpenWorld, "4314"),
    ].into_iter().enumerate() {
        let at = i as i64 * 10;
        let prior = tracker.build_live_session_payload(at).content_type;
        let change = response(41, [(0, Text(destination.clone()))]);
        tracker.process_message(&change, at, &catalog, &db);
        assert_eq!(tracker.build_live_session_payload(at).content_type, prior);
        let join = response(2, [(8, Text(next.into())), (65, Int(4314)), (66, Text("5000".into()))]);
        tracker.process_message(&join, at + 1, &catalog, &db);
        let session = tracker.build_live_session_payload(at + 1);
        assert_eq!(session.content_type, Some(expected), "{destination}");
        assert_eq!(session.zone_id.as_deref(), Some(destination.as_str()));
        assert_eq!(session.zone_parent_id.as_deref(), Some(parent));
        assert!(session.zone_name.is_some());
    }
}

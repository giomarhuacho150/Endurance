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

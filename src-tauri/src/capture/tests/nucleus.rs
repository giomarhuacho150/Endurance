use super::*;
use Protocol16Value::{
    Array, Bool, ByteArray, Double, Int, IntArray, Long, Short, String as Text, StringArray,
};

fn roster(count: u8) -> PhotonMessage {
    let ids = (1..=count).flat_map(|i| [i; 16]).collect();
    let mut names = vec!["eldrinsilver".to_owned()];
    names.extend((2..=count).map(|i| format!("Player{i}")));
    event(230, [(8, ByteArray(ids)), (9, StringArray(names))])
}

fn character(i: u8, object: i32) -> PhotonMessage {
    event(
        29,
        [
            (0, Int(object)),
            (1, Text(format!("Player{i}"))),
            (7, ByteArray(vec![i; 16])),
            (40, IntArray(vec![9003, 5])),
        ],
    )
}

fn run(messages: impl IntoIterator<Item = PhotonMessage>) -> SessionTracker {
    let (catalog, db) = build_test_catalog_and_db();
    let mut t = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    for (i, msg) in messages.into_iter().enumerate() {
        t.process_message(&msg, i as i64, &catalog, &db);
    }
    t
}

#[test]
fn packed_roster_survives_leave_cluster_and_rebind() {
    let change = encode_albion_op_response(41, 0, &[]);
    let hit = |id| event(6, [(0, Int(444)), (2, Int(-50)), (6, Int(id))]);
    let drop = |id| {
        event(
            278,
            [
                (0, Int(id)),
                (1, Text("Boss".into())),
                (4, Int(366)),
                (5, Int(1)),
            ],
        )
    };
    let t = run([
        local_join(),
        roster(15),
        character(2, 20),
        hit(20),
        drop(20),
        event(1, [(0, Int(20))]),
        hit(20),
        crate::capture::photon::decode_photon_message(&change).unwrap(),
        hit(20),
        character(2, 21),
        hit(21),
        drop(21),
        character(2, 22),
        hit(21),
        hit(22),
    ]);
    let live = t.build_combat_loot_update(50);
    assert_eq!(live.party_member_count, 15);
    assert!(live.party_members.iter().all(|p| !p.departed));
    let p = &live.party_members[1];
    assert_eq!(
        p.player_id,
        Some(uuid::Uuid::from_bytes_le([2; 16]).to_string())
    );
    assert_eq!((p.damage, p.looted_items[0].quantity), (200, 2));
}

#[test]
fn aoe_counts_mobs_and_unknowns_preserving_slots() {
    let mob = |o| {
        event(
            123,
            [
                (0, Int(o)),
                (1, Short(23)),
                (13, Double(800.)),
                (14, Double(1000.)),
            ],
        )
    };
    let t = run([
        local_join(),
        roster(2),
        character(2, 20),
        mob(81),
        mob(82),
        event(
            7,
            [
                (0, IntArray(vec![81, 82, 83, 84])),
                (2, IntArray(vec![-120, 0, -13, -50])),
                (3, Array(vec![Double(680.)])),
                (6, IntArray(vec![20, 20, 20, 20])),
                (7, Array(vec![Short(7)])),
            ],
        ),
        event(
            7,
            [
                (0, Int(82)),
                (2, IntArray(vec![-20, -30])),
                (6, IntArray(vec![20, 20])),
            ],
        ),
        event(6, [(0, Int(20)), (2, Int(-22)), (6, Int(81))]),
    ]);
    let p = &t.build_combat_loot_update(20).party_members[1];
    assert_eq!((p.damage, p.damage_taken), (233, 22));
}

#[test]
fn effective_healing_uses_previous_health_even_for_environment_damage() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut t = run([
        local_join(),
        roster(2),
        character(2, 20),
        event(6, [(0, Int(20)), (2, Int(-50)), (3, Double(950.))]),
        event(
            7,
            [
                (0, Int(20)),
                (2, IntArray(vec![300])),
                (3, IntArray(vec![1000])),
                (6, IntArray(vec![37439])),
            ],
        ),
    ]);
    let partial = t.build_live_session_payload(6);
    assert_eq!((partial.healing_done, partial.overheal), (50, 250));
    let full = event(
        6,
        [
            (0, Int(20)),
            (2, Int(200)),
            (3, Double(1000.)),
            (6, Int(37439)),
        ],
    );
    t.process_message(&full, 7, &catalog, &db);
    let p = &t.build_combat_loot_update(10).party_members[0];
    assert_eq!((p.healing, p.overheal), (50, 450));
    let live = t.build_live_session_payload(10);
    assert_eq!((live.healing_done, live.overheal), (50, 450));
}

#[test]
fn live_weapon_overrides_tank_and_survives_empty_slots() {
    use crate::capture::tracker::PartyRole;
    let mut messages = vec![local_join(), roster(2), character(2, 20)];
    for id in [37439, 20] {
        for slots in [
            StringArray(vec!["T8_MAIN_MACE_HELL".into()]),
            Array(vec![Short(6607)]),
            ByteArray(vec![0, 12]),
            IntArray(vec![-1]),
            Array(vec![]),
        ] {
            messages.push(event(90, [(0, Int(id)), (2, slots)]));
        }
    }
    let live = run(messages).build_combat_loot_update(20);
    assert_eq!(live.party_member_count, 2);
    for p in live.party_members {
        assert_eq!(p.role, PartyRole::Dps);
        assert_eq!(p.weapon_id.as_deref(), Some("T5_2H_CROSSBOWLARGE"));
    }
}

#[test]
fn only_local_harvest_enters_resources_and_never_party_loot() {
    let harvest = |id| {
        event(
            61,
            [
                (0, Int(id)),
                (4, Int(754)),
                (5, Int(3)),
                (6, Int(2)),
                (7, Int(1)),
            ],
        )
    };
    let t = run([
        local_join(),
        roster(2),
        character(2, 20),
        harvest(20),
        harvest(37439),
    ]);
    assert_eq!(t.build_live_session_payload(10).resources[0].quantity, 6);
    let live = t.build_combat_loot_update(10);
    assert!(
        live.party_loot_feed.is_empty()
            && live.party_members.iter().all(|m| m.looted_items.is_empty())
    );
}

#[test]
fn personal_fixed_point_fame_separates_satchel() {
    let fame = |id| event(82, [(0, Int(id)), (2, Long(120000)), (10, Long(30000))]);
    let t = run([
        local_join(),
        roster(2),
        character(2, 20),
        fame(20),
        fame(37439),
    ]);
    let live = t.build_live_session_payload(10);
    assert_eq!((live.total_fame, live.satchel_fame), (15, 3));
    let members = t.build_combat_loot_update(10).party_members;
    assert_eq!(members[0].fame, Some(15));
    assert_eq!((members[1].fame, members[1].estimated_fame), (None, 0));
}

#[test]
fn group_world_boss_does_not_open_zvz() {
    let t = run([
        local_join(),
        roster(2),
        character(2, 20),
        event(123, [(0, Int(900)), (1, Int(3))]),
        event(6, [(0, Int(900)), (2, Int(-350)), (6, Int(20))]),
        event(394, [(0, Int(500))]),
        world_drop("Player2", "World Boss", Int(366), 1),
    ]);
    assert_eq!(t.build_combat_loot_update(10).party_loot_feed.len(), 1);
    let z = t.zvz.snapshot();
    assert!(z.guild_loot.is_empty() && z.external_loot.is_empty() && z.chests_opened == 0);
}

#[test]
fn forty_vs_forty_fragment_bursts_and_expiry() {
    let mut decoder = PhotonDecoder::new();
    let mut messages = vec![local_join(), roster(40)];
    messages.extend((2..=80).map(|i| character(i, i.into())));
    for i in 0..800 {
        let target = 41 + i % 40;
        let msg = encode_albion_event(
            7,
            &[
                (0, Int(target)),
                (2, IntArray(vec![-10, -25])),
                (6, IntArray(vec![2, 37439])),
            ],
        );
        for mut packet in wrap_fragmented_udp(1, i, &msg, 11).into_iter().rev() {
            if i % 2 == 0 {
                packet[2] = 0xcc;
                packet.splice(12..12, [0; 4]);
                let crc = !crc32fast::hash(&packet);
                packet[12..16].copy_from_slice(&crc.to_be_bytes());
            }
            messages.extend(decoder.decode_udp_payload(5056, 51001, &packet, i.into()));
        }
    }
    messages.push(event(164, [(0, Int(41)), (17, Bool(true))]));
    messages.push(world_drop("Player2", "Player41", Int(9001), 1));
    let t = run(messages);
    let live = t.build_combat_loot_update(1000);
    assert_eq!(live.party_member_count, 40);
    assert_eq!(live.party_members[1].damage, 8000);
    assert_eq!(live.party_members[0].damage, 20000);
    assert_eq!(live.party_loot_feed.len(), 1);
    assert_eq!(
        t.zvz.snapshot().external_loot.len() + t.zvz.snapshot().guild_loot.len(),
        1
    );
    for seq in 0..300 {
        let mut packet = wrap_fragmented_udp(9, seq, &[1; 8], 4).remove(0);
        packet[36..40].copy_from_slice(&2_097_152i32.to_be_bytes());
        decoder.decode_udp_payload(5056, 51000, &packet, 1000);
        assert!(decoder.pending_fragment_assemblies() <= 8);
    }
    assert!(decoder.pending_fragment_assemblies() > 0);
    decoder.expire(16_000);
    assert_eq!(decoder.pending_fragment_assemblies(), 0);
}

#[test]
fn roster_status_cannot_create_or_resurrect_a_party() {
    let ids = Array(vec![
        ByteArray(vec![1; 16]),
        Array(vec![Protocol16Value::Byte(2); 16]),
    ]);
    let names = StringArray(vec!["eldrinsilver".into(), "Player2".into()]);
    let t = run([
        local_join(),
        event(237, [(1, Int(10000))]),
        event(233, [(1, ids.clone()), (2, names.clone())]),
        event(235, [(2, Text("Player2".into()))]),
        event(238, [(2, Text("Player2".into()))]),
    ]);
    assert!(!t.is_in_party());
    let t = run([
        local_join(),
        roster(3),
        character(2, 20),
        character(3, 30),
        event(6, [(0, Int(100)), (2, Int(-42)), (6, Int(30))]),
        event(230, [(8, ids), (9, names)]),
        event(238, [(2, Text("Player3".into()))]),
        event(164, [(0, Int(20)), (17, Bool(true))]),
        event(90, [(0, Int(20)), (2, IntArray(vec![6607]))]),
        event(6, [(0, Int(100)), (2, Int(-19)), (6, Int(20))]),
    ]);
    let live = t.build_combat_loot_update(10);
    assert_eq!(live.party_member_count, 2);
    assert_eq!(
        live.party_members[1].last_lethal_equipment,
        Some(vec![9003, 5])
    );
    assert_eq!(live.party_members[1].damage, 19);
    assert!(live.party_members[2].departed);
    assert_eq!(live.party_members[2].damage, 42);
}

#[test]
fn region_probes_need_five_seconds_of_continuous_world_traffic() {
    let (_, db) = build_test_catalog_and_db();
    let mut t = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let events = [character(2, 20)];
    let other = Some(AlbionServer::Europe);
    assert!(!t.accept_capture_region(other, &events, 0, &db));
    assert!(t.accept_capture_region(Some(AlbionServer::Americas), &events, 1000, &db));
    assert!(!t.accept_capture_region(other, &events, 2000, &db));
    assert!(!t.accept_capture_region(other, &events, 6999, &db));
    assert!(!t.is_profile_mismatched());
    assert!(t.accept_capture_region(other, &events, 7000, &db));
    assert!(t.is_profile_mismatched());
}

#[test]
fn checked_ordinals_do_not_wrap_to_other_events() {
    use crate::capture::photon::{decode_photon_message, wire::encode_value};
    for (kind, key) in [(4, 252), (2, 253)] {
        for (v, want) in [
            (Protocol16Value::Byte(82), Some(82)),
            (Short(278), Some(278)),
            (Int(459), Some(459)),
            (Int(65536 + 82), None),
        ] {
            let mut raw = vec![0xf3, kind, 1, 0, 1, key];
            encode_value(&mut raw, &v);
            assert_eq!(decode_photon_message(&raw).map(|m| m.albion_code()), want);
        }
    }
}

#[test]
fn watchdog_boundary_and_recovery() {
    use crate::capture::server_timed_out;
    assert!(!server_timed_out(None, 20_000));
    assert!(!server_timed_out(Some(1_000), 15_999));
    assert!(server_timed_out(Some(1_000), 16_000));
    assert!(server_timed_out(Some(i64::MIN), i64::MAX));
    let mut t = run([local_join(), roster(2)]);
    t.set_connected(false, 16_000);
    assert_eq!(t.build_live_session_payload(16_000).status, "waiting");
    assert!(!t.build_combat_loot_update(16_000).connected);
    assert!(t.is_in_party());
    t.set_connected(true, 21_000);
    assert_eq!(t.build_live_session_payload(21_000).status, "active");
}

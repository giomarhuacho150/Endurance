use std::collections::HashMap;

use crate::api::catalog::{bundled_fallback_catalog, CatalogSource, ItemCatalog};
use crate::capture::opcodes::PhotonEventsConfig;
use crate::capture::photon::wire::{
    encode_albion_event, encode_albion_op_response, wrap_fragmented_udp, wrap_reliable_udp,
    wrap_unreliable_udp,
};
use crate::capture::photon::{PhotonDecoder, PhotonMessage, Protocol16Value};
use crate::capture::source::{
    extract_albion_udp_from_frame, MockPacketSource, PacketSource, RawUdpDatagram,
};
use crate::capture::tracker::{
    classify_artifact_relic, classify_chest_rarity, format_debug_log_line, ArtifactRelicKind,
    ChestRarity, LootSource, SessionTracker,
};
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, PriceCacheEntry};

fn build_test_catalog_and_db() -> (ItemCatalog, Database) {
    let mut indices = HashMap::new();
    indices.insert(754, "T1_ROCK".to_string());
    indices.insert(366, "T4_RUNE".to_string());
    indices.insert(372, "T5_SOUL".to_string());
    indices.insert(378, "T6_RELIC".to_string());
    indices.insert(601, "T6_ORE".to_string());
    indices.insert(9001, "T8_2H_CLEAVER_HELL".to_string());
    indices.insert(9002, "T8_MAIN_MACE_HELL".to_string());
    indices.insert(9003, "T8_2H_HOLYSTAFF_HELL".to_string());

    let catalog =
        ItemCatalog::with_item_indices(bundled_fallback_catalog(), indices, CatalogSource::Live);

    let db = Database::open_in_memory().expect("in-memory sqlite");
    let now = 1_750_000_000;
    db.upsert_cached_prices(&[
        PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T1_ROCK".to_string(),
            city: "Lymhurst".to_string(),
            quality: 1,
            sell_price_min: 18,
            sell_price_min_date: "2026-12-26T10:00:00".to_string(),
            buy_price_max: 12,
            buy_price_max_date: "2026-12-26T10:00:00".to_string(),
            fetched_at: now,
        },
        PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T4_RUNE".to_string(),
            city: "Lymhurst".to_string(),
            quality: 1,
            sell_price_min: 120,
            sell_price_min_date: "2026-12-26T10:00:00".to_string(),
            buy_price_max: 100,
            buy_price_max_date: "2026-12-26T10:00:00".to_string(),
            fetched_at: now,
        },
        PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T5_SOUL".to_string(),
            city: "Lymhurst".to_string(),
            quality: 1,
            sell_price_min: 480,
            sell_price_min_date: "2026-12-26T10:00:00".to_string(),
            buy_price_max: 420,
            buy_price_max_date: "2026-12-26T10:00:00".to_string(),
            fetched_at: now,
        },
        PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T6_RELIC".to_string(),
            city: "Lymhurst".to_string(),
            quality: 1,
            sell_price_min: 2_500,
            sell_price_min_date: "2026-12-26T10:00:00".to_string(),
            buy_price_max: 2_100,
            buy_price_max_date: "2026-12-26T10:00:00".to_string(),
            fetched_at: now,
        },
        PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T8_2H_CLEAVER_HELL".to_string(),
            city: "Caerleon".to_string(),
            quality: 3,
            sell_price_min: 1_250_000,
            sell_price_min_date: "2026-12-26T10:00:00".to_string(),
            buy_price_max: 1_100_000,
            buy_price_max_date: "2026-12-26T10:00:00".to_string(),
            fetched_at: now,
        },
    ])
    .expect("seed price cache");

    (catalog, db)
}

fn build_ipv4_udp_packet(src_port: u16, dst_port: u16, payload: &[u8]) -> Vec<u8> {
    let udp_len = (8 + payload.len()) as u16;
    let total_len = 20 + udp_len;
    let mut ip = vec![0u8; 20];
    ip[0] = 0x45; // IPv4, IHL=5
    ip[2..4].copy_from_slice(&total_len.to_be_bytes());
    ip[9] = 17; // UDP
    let mut udp = Vec::with_capacity(usize::from(udp_len));
    udp.extend_from_slice(&src_port.to_be_bytes());
    udp.extend_from_slice(&dst_port.to_be_bytes());
    udp.extend_from_slice(&udp_len.to_be_bytes());
    udp.extend_from_slice(&0u16.to_be_bytes());
    udp.extend_from_slice(payload);
    ip.extend_from_slice(&udp);
    ip
}

#[test]
fn link_layer_extractor_handles_ethernet_vlan_raw_sll_and_filters_ports() {
    let ip_albion = build_ipv4_udp_packet(5056, 54321, b"photon-ok");
    let ip_https = build_ipv4_udp_packet(443, 54321, b"not-albion");

    // 1. Standard Ethernet (DLT_EN10MB = 1)
    let mut eth = vec![0u8; 14];
    eth[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
    eth.extend_from_slice(&ip_albion);
    let parsed = extract_albion_udp_from_frame(1, &eth).expect("ethernet albion udp");
    assert_eq!(parsed, (5056, 54321, b"photon-ok".to_vec()));

    // 2. Non-Albion port must be strictly rejected
    let mut eth_other = vec![0u8; 14];
    eth_other[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
    eth_other.extend_from_slice(&ip_https);
    assert!(extract_albion_udp_from_frame(1, &eth_other).is_none());

    // 3. 802.1Q VLAN Ethernet frame on port 5055
    let ip_5055 = build_ipv4_udp_packet(51000, 5055, b"vlan-ok");
    let mut vlan = vec![0u8; 18];
    vlan[12..14].copy_from_slice(&0x8100u16.to_be_bytes());
    vlan[16..18].copy_from_slice(&0x0800u16.to_be_bytes());
    vlan.extend_from_slice(&ip_5055);
    assert_eq!(
        extract_albion_udp_from_frame(1, &vlan),
        Some((51000, 5055, b"vlan-ok".to_vec()))
    );

    // 4. Raw TUN/VPN frame (DLT_RAW = 101) on port 5058
    let ip_5058 = build_ipv4_udp_packet(5058, 42000, b"vpn-ok");
    assert_eq!(
        extract_albion_udp_from_frame(101, &ip_5058),
        Some((5058, 42000, b"vpn-ok".to_vec()))
    );

    // 5. Linux `any` SLL2 frame (DLT_LINUX_SLL2 = 276)
    let mut sll2 = vec![0u8; 20];
    sll2[0..2].copy_from_slice(&0x0800u16.to_be_bytes());
    sll2.extend_from_slice(&ip_albion);
    assert_eq!(
        extract_albion_udp_from_frame(276, &sll2),
        Some((5056, 54321, b"photon-ok".to_vec()))
    );
}

#[test]
fn photon_decoder_reassembles_out_of_order_fragments_and_skips_corrupt_frames() {
    let big_event = encode_albion_event(
        217,
        &[
            (
                5,
                Protocol16Value::StringArray(vec![
                    "Giomar".to_string(),
                    "IronWall".to_string(),
                    "HolyLight".to_string(),
                    "ArcaneSupport".to_string(),
                    "FrostDealer".to_string(),
                ]),
            ),
            (6, Protocol16Value::String("Giomar".to_string())),
        ],
    );

    let mut fragments = wrap_fragmented_udp(42, 100, &big_event, 18);
    assert!(fragments.len() >= 3, "should split into multiple fragments");
    // Deliver out of order to verify sequence-independent reassembly.
    fragments.reverse();

    let mut decoder = PhotonDecoder::new();
    let mut decoded = Vec::new();
    for (idx, frag) in fragments.iter().enumerate() {
        let msgs = decoder.decode_udp_payload(5056, 55000, frag, 10_000 + idx as i64);
        decoded.extend(msgs);
    }

    assert_eq!(decoder.pending_fragment_assemblies(), 0);
    assert_eq!(decoded.len(), 1);
    match &decoded[0] {
        PhotonMessage::EventData {
            albion_code,
            parameters,
            ..
        } => {
            assert_eq!(*albion_code, 217);
            assert_eq!(
                parameters.get(&5).and_then(Protocol16Value::as_string_list),
                Some(vec![
                    "Giomar".to_string(),
                    "IronWall".to_string(),
                    "HolyLight".to_string(),
                    "ArcaneSupport".to_string(),
                    "FrostDealer".to_string(),
                ])
            );
        }
        other => panic!("expected EventData, got {other:?}"),
    }

    // Encrypted & malformed frames never panic.
    let encrypted = vec![0x00, 0x01, 0x01, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0];
    assert!(decoder
        .decode_udp_payload(5056, 55000, &encrypted, 12_000)
        .is_empty());
    assert!(decoder
        .decode_udp_payload(5056, 55000, &[0xFF, 0x00, 0x00], 12_001)
        .is_empty());
}

#[test]
fn tracker_registers_rough_stone_pickup_via_mock_source_and_deduplicates() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.set_local_player_hint(Some("Giomar".to_string()));

    // 1. JoinResponse sets local player & zone
    let join_msg = encode_albion_op_response(
        2,
        0,
        &[
            (0, Protocol16Value::Int(101)),
            (2, Protocol16Value::String("Giomar".to_string())),
            (8, Protocol16Value::String("LYMHURST_STEPPE".to_string())),
            (9, Protocol16Value::String("Oakcopse".to_string())),
        ],
    );
    // 2. Picking up Rough Stone (index 754 -> T1_ROCK): NewSimpleItem + InventoryPutItem
    let spawn_stone = encode_albion_event(
        32,
        &[
            (0, Protocol16Value::Int(7001)),
            (1, Protocol16Value::Int(754)),
            (2, Protocol16Value::Int(1)),
        ],
    );
    let put_stone = encode_albion_event(26, &[(2, Protocol16Value::Int(7001))]);
    // 3. Duplicate HarvestFinished within 1.2s for the same stone should deduplicate cleanly
    let dup_harvest = encode_albion_event(
        60,
        &[
            (0, Protocol16Value::Int(101)),
            (3, Protocol16Value::Int(754)),
            (4, Protocol16Value::Int(1)),
        ],
    );

    let mut source = MockPacketSource::new(vec![
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_reliable_udp(1, 1, &join_msg),
            timestamp_ms: 1_000,
        },
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_reliable_udp(1, 2, &spawn_stone),
            timestamp_ms: 2_000,
        },
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_unreliable_udp(1, 3, &put_stone),
            timestamp_ms: 2_050,
        },
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_reliable_udp(1, 4, &dup_harvest),
            timestamp_ms: 2_200,
        },
    ]);

    let mut decoder = PhotonDecoder::new();
    while let Some(dgram) = source.next_datagram().expect("mock read") {
        for msg in decoder.decode_udp_payload(
            dgram.src_port,
            dgram.dst_port,
            &dgram.payload,
            dgram.timestamp_ms,
        ) {
            tracker.process_message(&msg, dgram.timestamp_ms, &catalog, &db);
        }
    }

    let session = tracker.build_live_session_payload(5_000);
    assert_eq!(session.status, "active");
    assert_eq!(session.zone_name.as_deref(), Some("Oakcopse"));
    assert_eq!(session.estimated_silver, 18);
    assert_eq!(session.recent_pickups.len(), 1);
    assert_eq!(session.recent_pickups[0].item_id, "T1_ROCK");
    assert_eq!(session.recent_pickups[0].name_es, "Piedra tosca");
    assert_eq!(session.recent_pickups[0].name_en, "Rough Stone");
    assert_eq!(session.recent_pickups[0].quantity, 1);
    assert_eq!(session.recent_pickups[0].source, LootSource::Pickup);

    let combat = tracker.build_combat_loot_update(5_000);
    assert_eq!(combat.party_members.len(), 1);
    assert_eq!(combat.party_members[0].player_name, "Giomar");
    assert_eq!(combat.party_members[0].looted_items[0].item_id, "T1_ROCK");
}

#[test]
fn tracker_classifies_chest_rarities_and_counts_completed_dungeon() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();

    let frames = vec![
        // Enter solo random dungeon
        encode_albion_op_response(
            35,
            0,
            &[
                (0, Protocol16Value::String("RANDOMDUNGEON_SOLO_MOR_01".to_string())),
                (1, Protocol16Value::String("Solo Dungeon".to_string())),
            ],
        ),
        // Spawn 4 chests of each rarity
        encode_albion_event(
            390,
            &[
                (0, Protocol16Value::Int(501)),
                (3, Protocol16Value::String("SOLO_CHEST_GREEN".to_string())),
            ],
        ),
        encode_albion_event(
            390,
            &[
                (0, Protocol16Value::Int(502)),
                (3, Protocol16Value::String("SOLO_CHEST_UNCOMMON".to_string())),
            ],
        ),
        encode_albion_event(
            390,
            &[
                (0, Protocol16Value::Int(503)),
                (3, Protocol16Value::String("SOLO_CHEST_RARE_PURPLE".to_string())),
            ],
        ),
        encode_albion_event(
            390,
            &[
                (0, Protocol16Value::Int(504)),
                (3, Protocol16Value::String("SOLO_CHEST_LEGENDARY_GOLD".to_string())),
            ],
        ),
        // Open all 4 chests (plus a duplicate UpdateLootChest on 504 that must not double-count)
        encode_albion_event(391, &[(0, Protocol16Value::Int(501)), (1, Protocol16Value::Byte(2))]),
        encode_albion_event(391, &[(0, Protocol16Value::Int(502)), (1, Protocol16Value::Byte(2))]),
        encode_albion_event(391, &[(0, Protocol16Value::Int(503)), (1, Protocol16Value::Byte(2))]),
        encode_albion_event(391, &[(0, Protocol16Value::Int(504)), (1, Protocol16Value::Byte(2))]),
        encode_albion_event(391, &[(0, Protocol16Value::Int(504)), (1, Protocol16Value::Byte(2))]),
        // Exit dungeon back to open world -> increments completed dungeons
        encode_albion_op_response(
            35,
            0,
            &[
                (0, Protocol16Value::String("4000".to_string())),
                (1, Protocol16Value::String("Lymhurst".to_string())),
            ],
        ),
    ];

    for (idx, frame) in frames.iter().enumerate() {
        let udp = wrap_reliable_udp(2, idx as i32 + 1, frame);
        let ts = 10_000 + (idx as i64) * 500;
        for msg in decoder.decode_udp_payload(5056, 51000, &udp, ts) {
            tracker.process_message(&msg, ts, &catalog, &db);
        }
    }

    let session = tracker.build_live_session_payload(20_000);
    assert_eq!(session.chests.green, 1);
    assert_eq!(session.chests.blue, 1);
    assert_eq!(session.chests.purple, 1);
    assert_eq!(session.chests.gold, 1);
    assert_eq!(session.chests.total(), 4);
    assert_eq!(session.dungeons_completed, 1);
    assert_eq!(session.zone_name.as_deref(), Some("Lymhurst"));
}

#[test]
fn tracker_counts_mob_loot_bags_runes_souls_relics_and_top_drops() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.set_local_player_hint(Some("Giomar".to_string()));
    let mut decoder = PhotonDecoder::new();

    let frames = vec![
        // Mob drops a loot bag (container 800) containing runes, souls, relics, Runite ore, and a T8 Carving Sword
        encode_albion_event(
            98,
            &[
                (0, Protocol16Value::Int(800)),
                (3, Protocol16Value::String("Morgana Boss".to_string())),
            ],
        ),
        encode_albion_event(
            32,
            &[
                (0, Protocol16Value::Int(801)),
                (1, Protocol16Value::Int(366)), // T4_RUNE
                (2, Protocol16Value::Int(10)),
            ],
        ),
        encode_albion_event(
            32,
            &[
                (0, Protocol16Value::Int(802)),
                (1, Protocol16Value::Int(372)), // T5_SOUL
                (2, Protocol16Value::Int(4)),
            ],
        ),
        encode_albion_event(
            32,
            &[
                (0, Protocol16Value::Int(803)),
                (1, Protocol16Value::Int(378)), // T6_RELIC
                (2, Protocol16Value::Int(2)),
            ],
        ),
        encode_albion_event(
            32,
            &[
                (0, Protocol16Value::Int(804)),
                (1, Protocol16Value::Int(601)), // T6_ORE (Runite — must NOT count as a Rune)
                (2, Protocol16Value::Int(3)),
            ],
        ),
        encode_albion_event(
            30,
            &[
                (0, Protocol16Value::Int(805)),
                (1, Protocol16Value::Int(9001)), // T8_2H_CLEAVER_HELL
                (2, Protocol16Value::Int(1)),
                (4, Protocol16Value::Byte(3)),
            ],
        ),
        encode_albion_event(
            99,
            &[
                (0, Protocol16Value::Int(800)),
                (3, Protocol16Value::IntArray(vec![801, 802, 803, 804, 805])),
            ],
        ),
        // Player loots all 5 stacks from the bag
        encode_albion_event(26, &[(2, Protocol16Value::Int(801))]),
        encode_albion_event(26, &[(2, Protocol16Value::Int(802))]),
        encode_albion_event(26, &[(2, Protocol16Value::Int(803))]),
        encode_albion_event(26, &[(2, Protocol16Value::Int(804))]),
        encode_albion_event(26, &[(2, Protocol16Value::Int(805))]),
    ];

    for (idx, frame) in frames.iter().enumerate() {
        let udp = wrap_reliable_udp(3, idx as i32 + 1, frame);
        let ts = 30_000 + (idx as i64) * 100;
        for msg in decoder.decode_udp_payload(5056, 51000, &udp, ts) {
            tracker.process_message(&msg, ts, &catalog, &db);
        }
    }

    let session = tracker.build_live_session_payload(35_000);
    assert_eq!(session.loot_bags.bags_opened, 1);
    assert_eq!(session.loot_bags.items_count, 20); // 10 + 4 + 2 + 3 + 1
    assert_eq!(session.loot_bags.runes, 10);
    assert_eq!(session.loot_bags.souls, 4);
    assert_eq!(session.loot_bags.relics, 2);

    // 10*120 + 4*480 + 2*2500 + 1*1_250_000 = 1_258_120
    assert_eq!(session.estimated_silver, 1_258_120);
    assert_eq!(session.highlighted_loot[0].item_id, "T8_2H_CLEAVER_HELL");
    assert_eq!(session.highlighted_loot[0].estimated_silver, 1_250_000);
    assert_eq!(session.highlighted_loot[0].source, LootSource::Bag);

    assert_eq!(classify_artifact_relic("T4_RUNE"), Some(ArtifactRelicKind::Rune));
    assert_eq!(classify_artifact_relic("T6_ORE"), None);
    assert_eq!(classify_chest_rarity(Some("AVA_CHEST_GOLD"), None), Some(ChestRarity::Gold));
}

#[test]
fn tracker_syncs_party_and_tracks_combat_damage_healing_and_loot() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();

    let frames = vec![
        // Local player joins
        encode_albion_op_response(
            2,
            0,
            &[
                (0, Protocol16Value::Int(10)),
                (2, Protocol16Value::String("Giomar".to_string())),
                (40, Protocol16Value::IntArray(vec![9001])),
            ],
        ),
        // Party allies spawn with weapons
        encode_albion_event(
            29,
            &[
                (0, Protocol16Value::Int(11)),
                (1, Protocol16Value::String("IronWall".to_string())),
                (40, Protocol16Value::IntArray(vec![9002])),
            ],
        ),
        encode_albion_event(
            29,
            &[
                (0, Protocol16Value::Int(12)),
                (1, Protocol16Value::String("HolyLight".to_string())),
                (40, Protocol16Value::IntArray(vec![9003])),
            ],
        ),
        // PartyJoined syncs 3 members
        encode_albion_event(
            217,
            &[(
                5,
                Protocol16Value::StringArray(vec![
                    "Giomar".to_string(),
                    "IronWall".to_string(),
                    "HolyLight".to_string(),
                ]),
            )],
        ),
        // Another player joins and then leaves
        encode_albion_event(
            219,
            &[(2, Protocol16Value::String("TempScout".to_string()))],
        ),
        encode_albion_event(
            221,
            &[(2, Protocol16Value::String("TempScout".to_string()))],
        ),
        // Combat HealthUpdate: Giomar deals 1450.4 damage to boss (id 999), IronWall deals 320, HolyLight heals 1800
        encode_albion_event(
            6,
            &[
                (0, Protocol16Value::Int(999)),
                (6, Protocol16Value::Int(10)),
                (2, Protocol16Value::Float(-1450.4)),
            ],
        ),
        encode_albion_event(
            6,
            &[
                (0, Protocol16Value::Int(999)),
                (6, Protocol16Value::Int(11)),
                (2, Protocol16Value::Float(-320.0)),
            ],
        ),
        encode_albion_event(
            6,
            &[
                (0, Protocol16Value::Int(11)),
                (6, Protocol16Value::Int(12)),
                (2, Protocol16Value::Float(1800.0)),
            ],
        ),
        // Self-damage must NOT inflate outgoing DPS
        encode_albion_event(
            6,
            &[
                (0, Protocol16Value::Int(10)),
                (6, Protocol16Value::Int(10)),
                (2, Protocol16Value::Float(-200.0)),
            ],
        ),
        // Party member loots a T8 Carving Sword via OtherGrabbedLoot
        encode_albion_event(
            275,
            &[
                (1, Protocol16Value::String("Morgana Boss".to_string())),
                (2, Protocol16Value::String("IronWall".to_string())),
                (3, Protocol16Value::Bool(false)),
                (4, Protocol16Value::Int(9001)),
                (5, Protocol16Value::Int(1)),
                (6, Protocol16Value::Byte(3)),
            ],
        ),
    ];

    for (idx, frame) in frames.iter().enumerate() {
        let udp = wrap_reliable_udp(4, idx as i32 + 1, frame);
        let ts = 40_000 + (idx as i64) * 200;
        for msg in decoder.decode_udp_payload(5056, 51000, &udp, ts) {
            tracker.process_message(&msg, ts, &catalog, &db);
        }
    }

    let combat = tracker.build_combat_loot_update(45_000);
    assert!(combat.connected);
    assert!(combat.in_party);
    assert_eq!(combat.party_members.len(), 3);

    let giomar = combat
        .party_members
        .iter()
        .find(|p| p.player_name == "Giomar")
        .expect("Giomar in party");
    assert_eq!(giomar.damage, 1450);
    assert_eq!(giomar.healing, 0);
    assert_eq!(giomar.weapon_id.as_deref(), Some("T8_2H_CLEAVER_HELL"));

    let healer = combat
        .party_members
        .iter()
        .find(|p| p.player_name == "HolyLight")
        .expect("HolyLight in party");
    assert_eq!(healer.healing, 1800);
    assert_eq!(healer.weapon_id.as_deref(), Some("T8_2H_HOLYSTAFF_HELL"));

    let tank = combat
        .party_members
        .iter()
        .find(|p| p.player_name == "IronWall")
        .expect("IronWall in party");
    assert_eq!(tank.damage, 320);
    assert_eq!(tank.looted_items.len(), 1);
    assert_eq!(tank.looted_items[0].item_id, "T8_2H_CLEAVER_HELL");

    // PartyDisbanded clears party state
    let disband = encode_albion_event(218, &[]);
    let udp = wrap_reliable_udp(4, 99, &disband);
    for msg in decoder.decode_udp_payload(5056, 51000, &udp, 46_000) {
        tracker.process_message(&msg, 46_000, &catalog, &db);
    }
    let after_disband = tracker.build_combat_loot_update(46_500);
    assert!(!after_disband.in_party);
    assert!(after_disband.party_members.is_empty());
}

#[test]
fn external_photon_events_json_override_and_debug_logger_filtering_work() {
    let tmp_dir = std::env::temp_dir().join(format!(
        "pandora_opcodes_test_{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&tmp_dir).expect("create temp dir");

    let mut custom = PhotonEventsConfig::default();
    custom.harvest_finished.event_codes = vec![777];
    std::fs::write(
        tmp_dir.join("photon_events.json"),
        serde_json::to_string_pretty(&custom).expect("serialize custom opcodes"),
    )
    .expect("write custom photon_events.json");

    let (loaded, path) = PhotonEventsConfig::load_from_dir(&tmp_dir);
    assert!(path.ends_with("photon_events.json"));
    assert_eq!(loaded.harvest_finished.event_codes, vec![777]);

    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(loaded.clone(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();

    let custom_harvest = encode_albion_event(
        777,
        &[
            (3, Protocol16Value::String("T1_ROCK".to_string())),
            (4, Protocol16Value::Int(2)),
        ],
    );
    let udp = wrap_reliable_udp(5, 1, &custom_harvest);
    let msgs = decoder.decode_udp_payload(5056, 50000, &udp, 50_000);
    assert_eq!(msgs.len(), 1);
    tracker.process_message(&msgs[0], 50_000, &catalog, &db);

    let session = tracker.build_live_session_payload(50_500);
    assert_eq!(session.recent_pickups[0].item_id, "T1_ROCK");
    assert_eq!(session.recent_pickups[0].quantity, 2);

    // Debug logger ignores Move (code 3) and formats real events concisely
    let move_msg = PhotonMessage::EventData {
        event_code: 1,
        albion_code: 3,
        parameters: Default::default(),
    };
    assert!(format_debug_log_line(&move_msg, &loaded.ignored_debug_event_codes, 50_000).is_none());
    let log_line =
        format_debug_log_line(&msgs[0], &loaded.ignored_debug_event_codes, 50_000).expect("log");
    assert!(log_line.contains("code=777"));
    assert!(log_line.contains("T1_ROCK"));

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn tracker_drains_live_farming_deltas_and_persists_into_sqlite() {
    use crate::storage::db::FarmingRange;
    use chrono::NaiveDate;

    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();

    // Fixed UTC timestamp: 2026-12-27T12:00:00Z = 1_798_372_800_000 ms
    let base_ms: i64 = 1_798_372_800_000;

    let join = encode_albion_op_response(
        2,
        0,
        &[
            (0, Protocol16Value::Int(101)),
            (2, Protocol16Value::String("Giomar".to_string())),
        ],
    );
    let open_gold = encode_albion_event(
        390,
        &[
            (0, Protocol16Value::Int(504)),
            (3, Protocol16Value::String("SOLO_CHEST_LEGENDARY_GOLD".to_string())),
        ],
    );
    let opened = encode_albion_event(
        391,
        &[
            (0, Protocol16Value::Int(504)),
            (1, Protocol16Value::Byte(2)),
        ],
    );
    let spawn_sword = encode_albion_event(
        30,
        &[
            (0, Protocol16Value::Int(805)),
            (1, Protocol16Value::Int(9001)),
            (2, Protocol16Value::Int(1)),
            (4, Protocol16Value::Byte(3)),
        ],
    );
    let put_sword = encode_albion_event(26, &[(2, Protocol16Value::Int(805))]);

    let events = [
        (base_ms, join),
        (base_ms + 30_000, open_gold),
        (base_ms + 60_000, opened),
        (base_ms + 90_000, spawn_sword),
        (base_ms + 125_000, put_sword),
    ];

    for (idx, (ts, frame)) in events.iter().enumerate() {
        let udp = wrap_reliable_udp(9, idx as i32 + 1, frame);
        for msg in decoder.decode_udp_payload(5056, 51000, &udp, *ts) {
            tracker.process_message(&msg, *ts, &catalog, &db);
        }
    }

    assert_eq!(
        tracker.detected_local_player(),
        Some((AlbionServer::Americas, "Giomar".to_string()))
    );

    let delta = tracker
        .drain_farming_delta(base_ms + 125_000, true)
        .expect("should produce non-empty farming delta");
    assert_eq!(delta.player_name, "Giomar");
    assert_eq!(delta.estimated_silver, 1_250_000);
    assert_eq!(delta.chests_gold, 1);
    assert_eq!(delta.items_looted, 1);
    assert_eq!(delta.active_minutes, 2);
    assert_eq!(
        delta.best_drop_item_id.as_deref(),
        Some("T8_2H_CLEAVER_HELL")
    );

    db.record_farming_delta(&delta)
        .expect("persist drained farming delta");
    // Draining a second time immediately produces None (no double counting).
    assert!(tracker
        .drain_farming_delta(base_ms + 125_000, false)
        .is_none());

    let ref_date = NaiveDate::from_ymd_opt(2026, 12, 27).expect("valid date");
    let summary = db
        .get_farming_summary_at(AlbionServer::Americas, "Giomar", FarmingRange::Today, ref_date)
        .expect("query today summary");
    assert_eq!(summary.estimated_silver, 1_250_000);
    assert_eq!(summary.chests_gold, 1);
    assert_eq!(summary.chests_total, 1);
    assert_eq!(summary.active_minutes, 2);
    assert_eq!(summary.items_looted, 1);
    assert_eq!(
        summary.best_drop.as_ref().map(|d| d.item_id.as_str()),
        Some("T8_2H_CLEAVER_HELL")
    );
}

#[test]
fn permission_diagnostics_handle_linux_appimage_native_and_windows_wpcap_cleanly() {
    use crate::capture::source::build_permission_diagnostic_for_env;

    // 1. Linux read-only AppImage must NEVER suggest setcap on /tmp/.mount_...
    let appimage_diag = build_permission_diagnostic_for_env(
        "linux",
        true,
        "/tmp/.mount_Pandor123/usr/bin/pandora",
        Some("/home/user/Downloads/Pandora_1.0.0_amd64.AppImage"),
        true,
    );
    assert!(appimage_diag.is_appimage);
    assert!(appimage_diag.can_elevate_now);
    let hint = appimage_diag.command_hint.as_deref().unwrap_or("");
    assert!(!hint.contains("/tmp/.mount_"));
    assert!(hint.contains("--appimage-extract"));
    assert!(hint.contains("cap_net_raw"));

    // 2. Native Linux binary suggests setcap on the actual binary path
    let native_diag = build_permission_diagnostic_for_env(
        "linux",
        true,
        "/usr/bin/pandora",
        None,
        true,
    );
    assert!(!native_diag.is_appimage);
    assert!(native_diag.can_elevate_now);
    assert!(native_diag
        .command_hint
        .as_deref()
        .unwrap_or("")
        .contains("setcap cap_net_raw,cap_net_admin=eip \"/usr/bin/pandora\""));

    // 3. Windows provides clean Npcap download guidance & URL
    let win_diag = build_permission_diagnostic_for_env(
        "windows",
        true,
        r"C:\Program Files\Pandora\Pandora.exe",
        None,
        false,
    );
    assert!(!win_diag.is_appimage);
    assert!(!win_diag.can_elevate_now);
    assert_eq!(
        win_diag.action_url.as_deref(),
        Some("https://npcap.com/#download")
    );
    assert!(win_diag.summary_es.contains("Npcap"));
    assert!(win_diag.summary_en.contains("Npcap"));
}

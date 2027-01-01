use std::collections::HashMap;

use crate::api::catalog::{bundled_fallback_catalog, CatalogSource, ItemCatalog};
use crate::capture::opcodes::PhotonEventsConfig;
use crate::capture::photon::wire::{
    encode_albion_event, encode_albion_op_response, wrap_fragmented_udp, wrap_reliable_udp,
    wrap_unreliable_udp,
};
use crate::capture::photon::{PhotonDecoder, PhotonMessage, Protocol16Value};
use crate::capture::source::{
    detect_albion_server_from_ipv4, extract_albion_udp_from_frame,
    extract_albion_udp_with_server_from_frame, MockPacketSource, PacketSource, RawUdpDatagram,
};
use crate::capture::tracker::{
    classify_artifact_relic, classify_chest_rarity, format_debug_log_line, ArtifactRelicKind,
    ChestRarity, LootSource, SessionTracker,
};
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, PriceCacheEntry};

#[test]
fn idle_worker_stops_and_restarts_without_a_packet() {
    use std::sync::{
        atomic::Ordering,
        mpsc, Arc,
    };
    use std::time::Duration;

    for _ in 0..3 {
        let stop_flag = Arc::new(super::WorkerSignal::default());
        let stop = Arc::clone(&stop_flag);
        let (ready, idle) = mpsc::channel();
        let (finished, done) = mpsc::channel();
        let join = std::thread::spawn(move || {
            ready.send(()).unwrap();
            std::thread::park_timeout(Duration::from_secs(5));
            finished.send(stop.stopped.load(Ordering::Acquire)).unwrap();
        });
        idle.recv().unwrap();
        let worker = super::WorkerHandle { stop_flag, join };
        let shutdown = std::thread::spawn(move || worker.stop());
        assert!(done.recv_timeout(Duration::from_secs(1)).unwrap());
        shutdown.join().unwrap();
    }
}

#[test]
fn interrupt_is_once_only_even_when_stopped_while_opening() {
    use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
    for late in [true, false] {
        let signal = super::WorkerSignal::default();
        let calls = Arc::new(AtomicUsize::new(0));
        if late {
            signal.request();
        }
        let count = Arc::clone(&calls);
        signal.install(Some(Box::new(move || { count.fetch_add(1, Ordering::SeqCst); })));
        signal.request();
        signal.request();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}

fn build_test_catalog_and_db() -> (ItemCatalog, Database) {
    let mut indices = HashMap::new();
    indices.insert(754, "T1_ROCK".to_string());
    indices.insert(366, "T4_RUNE".to_string());
    indices.insert(372, "T5_SOUL".to_string());
    indices.insert(378, "T6_RELIC".to_string());
    indices.insert(601, "T6_ORE".to_string());
    indices.insert(3529, "T5_HEAD_PLATE_SET2".to_string());
    indices.insert(6607, "T5_2H_CROSSBOWLARGE".to_string());
    indices.insert(4243, "T6_ARMOR_LEATHER_SET3".to_string());
    indices.insert(796, "T7_MEAL_OMELETTE".to_string());
    indices.insert(9001, "T8_2H_CLEAVER_HELL".to_string());
    indices.insert(9002, "T8_MAIN_MACE_HELL".to_string());
    indices.insert(9003, "T8_2H_HOLYSTAFF_HELL".to_string());
    indices.insert(9004, "UNIQUE_UNLOCK_LORE_KEEPER_02".to_string());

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
        230,
        &[
            (
                5,
                Protocol16Value::StringArray(vec![
                    "Eldrin".to_string(),
                    "IronWall".to_string(),
                    "HolyLight".to_string(),
                    "ArcaneSupport".to_string(),
                    "FrostDealer".to_string(),
                ]),
            ),
            (6, Protocol16Value::String("Eldrin".to_string())),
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
            assert_eq!(*albion_code, 230);
            assert_eq!(
                parameters.get(&5).and_then(Protocol16Value::as_string_list),
                Some(vec![
                    "Eldrin".to_string(),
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
    tracker.set_local_player_hint(Some("Eldrin".to_string()));

    // 1. JoinResponse sets local player & zone
    let join_msg = encode_albion_op_response(
        2,
        0,
        &[
            (0, Protocol16Value::Int(101)),
            (2, Protocol16Value::String("Eldrin".to_string())),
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
        61,
        &[
            (0, Protocol16Value::Int(101)),
            (4, Protocol16Value::Int(754)),
            (5, Protocol16Value::Int(1)),
        ],
    );

    let mut source = MockPacketSource::new(vec![
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_reliable_udp(1, 1, &join_msg),
            timestamp_ms: 1_000,
            server_hint: None,
        },
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_reliable_udp(1, 2, &spawn_stone),
            timestamp_ms: 2_000,
            server_hint: None,
        },
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_unreliable_udp(1, 3, &put_stone),
            timestamp_ms: 2_050,
            server_hint: None,
        },
        RawUdpDatagram {
            src_port: 5056,
            dst_port: 52000,
            payload: wrap_reliable_udp(1, 4, &dup_harvest),
            timestamp_ms: 2_200,
            server_hint: None,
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
    assert!(!combat.in_party);
    assert_eq!(combat.party_member_count, 0);
    assert!(combat.party_members.is_empty());
}

#[test]
fn tracker_classifies_chest_rarities_and_counts_completed_dungeon() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();

    let frames = vec![
        // Enter solo random dungeon
        encode_albion_op_response(
            41,
            0,
            &[
                (0, Protocol16Value::String("RANDOMDUNGEON_SOLO_MOR_01".to_string())),
                (1, Protocol16Value::String("Solo Dungeon".to_string())),
            ],
        ),
        // Spawn 4 chests of each rarity
        encode_albion_event(
            392,
            &[
                (0, Protocol16Value::Int(501)),
                (3, Protocol16Value::String("SOLO_CHEST_GREEN".to_string())),
            ],
        ),
        encode_albion_event(
            392,
            &[
                (0, Protocol16Value::Int(502)),
                (3, Protocol16Value::String("SOLO_CHEST_UNCOMMON".to_string())),
            ],
        ),
        encode_albion_event(
            392,
            &[
                (0, Protocol16Value::Int(503)),
                (3, Protocol16Value::String("SOLO_CHEST_RARE_PURPLE".to_string())),
            ],
        ),
        encode_albion_event(
            392,
            &[
                (0, Protocol16Value::Int(504)),
                (3, Protocol16Value::String("SOLO_CHEST_LEGENDARY_GOLD".to_string())),
            ],
        ),
        // Open all 4 chests (plus a duplicate UpdateLootChest on 504 that must not double-count)
        encode_albion_event(393, &[(0, Protocol16Value::Int(501)), (1, Protocol16Value::Byte(7))]),
        encode_albion_event(393, &[(0, Protocol16Value::Int(502)), (1, Protocol16Value::Byte(7))]),
        encode_albion_event(393, &[(0, Protocol16Value::Int(503)), (1, Protocol16Value::Byte(7))]),
        encode_albion_event(393, &[(0, Protocol16Value::Int(504)), (1, Protocol16Value::Byte(7))]),
        encode_albion_event(393, &[(0, Protocol16Value::Int(504)), (1, Protocol16Value::Byte(7))]),
        // Exit dungeon back to open world -> increments completed dungeons
        encode_albion_op_response(
            41,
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
fn avalonian_roads_chests_reach_the_four_session_counters() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();
    for (index, template) in [
        "AVA_CHEST_GREEN", "AVALON_ROADS_CHEST_BLUE",
        "ROADS_OF_AVALON_CHEST_PURPLE", "AVALONIAN_CHEST_GOLD",
    ].iter().enumerate() {
        let id = 501 + index as i32;
        let spawn = encode_albion_event(392, &[
            (0, Protocol16Value::Int(id)),
            (3, Protocol16Value::String(template.to_string())),
        ]);
        let open = encode_albion_event(393, &[
            (0, Protocol16Value::Int(id)), (1, Protocol16Value::Byte(7)),
        ]);
        for (offset, frame) in [spawn, open].iter().enumerate() {
            let seq = (2 * index + offset + 1) as i32;
            let udp = wrap_reliable_udp(2, seq, frame);
            let ts = 10_000 + i64::from(seq) * 500;
            for msg in decoder.decode_udp_payload(5056, 51000, &udp, ts) {
                tracker.process_message(&msg, ts, &catalog, &db);
            }
        }
        let chests = tracker.build_live_session_payload(20_000).chests;
        let counts = [chests.green, chests.blue, chests.purple, chests.gold];
        assert_eq!(counts[index], 1, "{template}");
        assert_eq!(chests.total() as usize, index + 1);
    }
}

#[test]
fn tracker_counts_mob_loot_bags_runes_souls_relics_and_top_drops() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.set_local_player_hint(Some("Eldrin".to_string()));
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
                (6, Protocol16Value::Byte(3)),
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
        encode_albion_event(26, &[(0, Protocol16Value::Int(801))]),
        encode_albion_event(26, &[(0, Protocol16Value::Int(802))]),
        encode_albion_event(26, &[(0, Protocol16Value::Int(803))]),
        encode_albion_event(26, &[(0, Protocol16Value::Int(804))]),
        encode_albion_event(26, &[(0, Protocol16Value::Int(805))]),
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
                (2, Protocol16Value::String("Eldrin".to_string())),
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
            230,
            &[(
                5,
                Protocol16Value::StringArray(vec![
                    "Eldrin".to_string(),
                    "IronWall".to_string(),
                    "HolyLight".to_string(),
                ]),
            )],
        ),
        // Another player joins and then leaves
        encode_albion_event(
            232,
            &[(2, Protocol16Value::String("TempScout".to_string()))],
        ),
        encode_albion_event(
            234,
            &[(2, Protocol16Value::String("TempScout".to_string()))],
        ),
        // Combat HealthUpdate: Eldrin deals 1450.4 damage to boss (id 999), IronWall deals 320, HolyLight heals 1800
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
            278,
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

    let eldrin = combat
        .party_members
        .iter()
        .find(|p| p.player_name == "Eldrin")
        .expect("Eldrin in party");
    assert_eq!(eldrin.damage, 1450);
    assert_eq!(eldrin.healing, 0);
    assert_eq!(eldrin.weapon_id.as_deref(), Some("T8_2H_CLEAVER_HELL"));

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

    use Protocol16Value::{Bool, Long};
    assert!(eldrin.is_local && !tank.is_local);
    let local = event(82, [(0, Long(10)), (2, Long(100_000)), (5, Bool(true)), (10, Long(30_000))]);
    tracker.process_message(&local, 45_100, &catalog, &db);
    let remote = event(82, [(0, Long(11)), (2, Long(120_000))]);
    tracker.process_message(&remote, 45_200, &catalog, &db);
    let updated = tracker.build_combat_loot_update(45_300);
    let member = |name| updated.party_members.iter().find(|p| p.player_name == name).unwrap();
    assert_eq!(tracker.build_live_session_payload(45_300).total_fame, 18);
    assert_eq!(member("Eldrin").fame, Some(18));
    assert_eq!(member("IronWall").fame, None);
    assert_eq!(member("HolyLight").fame, None);
    assert_eq!(member("HolyLight").estimated_fame, 0);

    // PartyDisbanded clears party state
    let disband = encode_albion_event(231, &[]);
    let udp = wrap_reliable_udp(4, 99, &disband);
    for msg in decoder.decode_udp_payload(5056, 51000, &udp, 46_000) {
        tracker.process_message(&msg, 46_000, &catalog, &db);
    }
    let after_disband = tracker.build_combat_loot_update(46_500);
    assert!(!after_disband.in_party);
    assert_eq!(after_disband.party_member_count, 0);
    assert!(after_disband.party_members.iter().all(|m| m.departed));
}

#[test]
fn external_photon_events_json_override_and_debug_logger_filtering_work() {
    let tmp_dir = std::env::temp_dir().join(format!(
        "endurance_opcodes_test_{}",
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

    let join = encode_albion_op_response(2, 0, &[(0, Protocol16Value::Int(101))]);
    tracker.process_message(
        &super::photon::decode_photon_message(&join).unwrap(),
        49_999,
        &catalog,
        &db,
    );
    let custom_harvest = encode_albion_event(
        777,
        &[
            (0, Protocol16Value::Int(101)),
            (4, Protocol16Value::String("T1_ROCK".to_string())),
            (5, Protocol16Value::Int(2)),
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
    assert!(log_line.contains("4:String"));
    assert!(!log_line.contains("T1_ROCK"));
    assert!(!format_debug_log_line(&local_join(), &[], 50_000)
        .unwrap()
        .contains("eldrinsilver"));
    assert!(format_debug_log_line(&move_msg, &[], 50_000).is_none());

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
            (2, Protocol16Value::String("Eldrin".to_string())),
        ],
    );
    let open_gold = encode_albion_event(
        392,
        &[
            (0, Protocol16Value::Int(504)),
            (3, Protocol16Value::String("SOLO_CHEST_LEGENDARY_GOLD".to_string())),
        ],
    );
    let opened = encode_albion_event(
        393,
        &[
            (0, Protocol16Value::Int(504)),
            (1, Protocol16Value::Byte(7)),
        ],
    );
    let spawn_sword = encode_albion_event(
        30,
        &[
            (0, Protocol16Value::Int(805)),
            (1, Protocol16Value::Int(9001)),
            (2, Protocol16Value::Int(1)),
            (6, Protocol16Value::Byte(3)),
        ],
    );
    let attach_chest = encode_albion_event(
        99,
        &[
            (0, Protocol16Value::Int(504)),
            (3, Protocol16Value::IntArray(vec![805])),
        ],
    );
    let put_sword = encode_albion_event(26, &[(0, Protocol16Value::Int(805))]);

    let events = [
        (base_ms, join),
        (base_ms + 30_000, open_gold),
        (base_ms + 60_000, opened),
        (base_ms + 90_000, spawn_sword),
        (base_ms + 95_000, attach_chest),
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
        Some((AlbionServer::Americas, "Eldrin".to_string()))
    );

    let delta = tracker
        .drain_farming_delta(base_ms + 125_000, true)
        .expect("should produce non-empty farming delta");
    assert_eq!(delta.player_name, "Eldrin");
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
        .get_farming_summary_at(AlbionServer::Americas, "Eldrin", FarmingRange::Today, ref_date)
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
        "/tmp/.mount_Endura123/usr/bin/endurance",
        Some("/home/user/Downloads/Endurance_1.0.0_amd64.AppImage"),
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
        "/usr/bin/endurance",
        None,
        true,
    );
    assert!(!native_diag.is_appimage);
    assert!(native_diag.can_elevate_now);
    assert!(native_diag
        .command_hint
        .as_deref()
        .unwrap_or("")
        .contains("setcap cap_net_raw,cap_net_admin=eip \"/usr/bin/endurance\""));

    // 3. Windows provides clean Npcap download guidance & URL
    let win_diag = build_permission_diagnostic_for_env(
        "windows",
        true,
        r"C:\Program Files\Endurance\Endurance.exe",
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

#[test]
fn ethernet_and_linux_cooked_preserve_both_ip_versions_and_reject_truncation() {
    for (link, header, protocol) in [(1, 14, 12), (113, 16, 14), (276, 20, 0)] {
        for port in [5055, 5056, 5058] {
            let payload = vec![0xa7; 65_507];
            let v4 = build_ipv4_udp_packet(52001, port, &payload);
            let mut v6 = vec![0; 40];
            v6[0] = 0x60;
            v6[4..6].copy_from_slice(&((v4.len() - 20 + 8) as u16).to_be_bytes());
            v6[6] = 60; // destination options before UDP
            v6.extend_from_slice(&[17, 0, 0, 0, 0, 0, 0, 0]);
            v6.extend_from_slice(&v4[20..]);
            for (kind, ip) in [(0x0800u16, v4), (0x86dd, v6)] {
                let mut frame = vec![0; header];
                frame[protocol..protocol + 2].copy_from_slice(&kind.to_be_bytes());
                frame.extend_from_slice(&ip);
                assert!(extract_albion_udp_from_frame(link, &frame[..frame.len() - 1]).is_none());
                frame.extend_from_slice(&[1, 2, 3]); // padding outside IP
                let (src, dst, bytes) = extract_albion_udp_from_frame(link, &frame).unwrap();
                assert_eq!((src, dst), (52001, port));
                assert_eq!(bytes, payload);
            }
        }
    }
}

#[test]
fn photon_crc_and_protocol18_mixed_commands_and_fragment_reassembly() {
    let request = [0xf3, 2, 1, 1, 253, 11, 54];
    let response = [0xf3, 3, 1, 254, 255, 8, 1, 253, 4, 41, 0];
    let mut packet = wrap_reliable_udp(1, 1, &request);
    packet.extend_from_slice(&wrap_unreliable_udp(1, 2, &response)[12..]);
    packet[2] = 0xcc;
    packet[3] = 2;
    packet.splice(12..12, [0; 4]);
    let crc = !crc32fast::hash(&packet);
    packet[12..16].copy_from_slice(&crc.to_be_bytes());
    let mut decoder = PhotonDecoder::new();
    let messages = decoder.decode_udp_payload(52001, 5055, &packet, 1);
    assert_eq!(messages.len(), 2);
    assert_eq!(super::debug::summary(&messages[0]), "OpCode=54 keys=[253]");
    assert!(matches!(
        messages[1],
        PhotonMessage::OperationResponse {
            albion_code: 41,
            return_code: -2,
            ..
        }
    ));
    packet[12] ^= 1;
    assert!(decoder
        .decode_udp_payload(52001, 5055, &packet, 2)
        .is_empty());

    // A name in a fragmented event must never appear in the CLI summary.
    let event = [
        0xf3, 4, 1, 3, 2, 7, 3, b'A', b'd', b'a', 3, 28, 252, 13, 22, 1,
    ];
    let parts = wrap_fragmented_udp(1, 20, &event, 8);
    assert!(decoder
        .decode_udp_payload(5056, 52001, &parts[1], 3)
        .is_empty());
    assert!(decoder
        .decode_udp_payload(5056, 52001, &parts[1], 4)
        .is_empty());
    let result = decoder.decode_udp_payload(5056, 52001, &parts[0], 5);
    assert_eq!(
        super::debug::summary(&result[0]),
        "EventCode=278 keys=[2, 3, 252]"
    );
    let mut overlap = parts[1].clone();
    overlap[40..44].copy_from_slice(&7i32.to_be_bytes());
    assert!(decoder
        .decode_udp_payload(5056, 52001, &parts[0], 6)
        .is_empty());
    assert!(decoder
        .decode_udp_payload(5056, 52001, &overlap, 7)
        .is_empty());
    assert_eq!(decoder.pending_fragment_assemblies(), 0);
}

#[test]
fn solo_protocol18_mid_zone_bag_inventory_and_ground_silver_without_identity() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();
    // Raw Protocol18 messages, independent of the Protocol16 fixture encoder.
    let events: &[&[u8]] = &[
        &[243, 4, 1, 2, 0, 11, 80, 252, 11, 98],
        &[243, 4, 1, 4, 0, 11, 81, 1, 4, 110, 1, 2, 11, 2, 252, 11, 32],
        &[243, 4, 1, 3, 0, 11, 80, 3, 73, 2, 0, 162, 1, 252, 11, 99],
        &[
            243, 4, 1, 4, 0, 11, 81, 2, 67, 2, 9, 8, 3, 11, 17, 252, 11, 26,
        ],
        // Same item, echoed with a looter name by OtherGrabbedLoot.
        &[
            243, 4, 1, 4, 2, 7, 1, 65, 4, 13, 110, 1, 5, 11, 2, 252, 4, 22, 1,
        ],
        &[
            243, 4, 1, 3, 0, 12, 57, 3, 10, 128, 235, 169, 30, 252, 11, 62,
        ],
        &[
            243, 4, 1, 3, 0, 12, 57, 3, 10, 128, 206, 179, 16, 252, 11, 62,
        ],
        &[
            243, 4, 1, 3, 0, 12, 57, 3, 10, 192, 129, 136, 18, 252, 11, 62,
        ],
        &[
            243, 4, 1, 3, 3, 28, 5, 10, 192, 129, 136, 18, 252, 13, 22, 1,
        ],
    ];
    let mut loot_events = 0;
    for (i, event) in events.iter().enumerate() {
        let packet = wrap_reliable_udp(1, i as i32, event);
        let messages = decoder.decode_udp_payload(5056, 52001, &packet, i as i64);
        assert_eq!(messages.len(), 1);
        let flags = tracker.process_message(&messages[0], i as i64, &catalog, &db);
        if flags.loot_changed {
            assert!(flags.session_changed);
            loot_events += 1;
        }
    }
    assert_eq!(loot_events, 5);
    assert!(tracker.detected_local_player().is_none());
    let session = tracker.build_live_session_payload(10);
    assert_eq!(session.loot_bags.bags_opened, 1);
    assert_eq!(session.loot_bags.items_count, 2);
    assert_eq!(session.loot_bags.runes, 2);
    assert_eq!(session.recent_pickups.len(), 1);
    assert_eq!(
        session.estimated_silver - session.recent_pickups[0].estimated_silver,
        6794
    );
    assert!(tracker
        .build_combat_loot_update(10)
        .party_members
        .is_empty());
}

#[test]
fn silver_taxes_fractions_equal_piles_and_known_foreign_actor() {
    use Protocol16Value::{Int, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();
    let frames = [
        encode_albion_op_response(2, 0, &[(0, Int(12))]),
        encode_albion_event(62, &[(0, Int(77)), (3, Long(10_000_000))]),
        encode_albion_event(
            62,
            &[
                (0, Int(12)),
                (3, Long(105_000)),
                (4, Int(5_000)),
                (5, Int(4_000)),
                (6, Int(1_000)),
            ],
        ),
        encode_albion_event(62, &[(0, Int(12)), (3, Long(95_000))]),
    ];
    for (i, frame) in frames.iter().enumerate() {
        let packet = wrap_reliable_udp(1, i as i32, frame);
        let messages = decoder.decode_udp_payload(5056, 52001, &packet, i as i64);
        let flags = tracker.process_message(&messages[0], i as i64, &catalog, &db);
        assert_eq!(flags.loot_changed, i >= 2);
    }
    assert_eq!(tracker.build_live_session_payload(10).estimated_silver, 19);
}

#[test]
fn mid_session_identical_stacks_from_different_slots_are_distinct() {
    use Protocol16Value::{ByteArray, Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let frames = [
        encode_albion_event(98, &[(0, Int(4)), (3, String("Mob".into()))]),
        encode_albion_event(99, &[(0, Int(4)), (3, ByteArray(vec![1, 2]))]),
        encode_albion_event(32, &[(0, Int(1)), (1, Int(366))]),
        encode_albion_event(32, &[(0, Int(2)), (1, Int(366))]),
        encode_albion_event(26, &[(0, Int(1))]),
        encode_albion_event(26, &[(0, Int(2))]),
        encode_albion_event(278, &[(4, Int(366))]),
        encode_albion_event(278, &[(4, Int(366))]),
    ];
    for (i, frame) in frames.iter().enumerate() {
        let message = super::photon::decode_photon_message(frame).unwrap();
        tracker.process_message(&message, i as i64, &catalog, &db);
    }
    let session = tracker.build_live_session_payload(10);
    assert_eq!(session.loot_bags.bags_opened, 1);
    assert_eq!(session.loot_bags.items_count, 2);
    assert_eq!(session.estimated_silver, 240);
}

fn event(code: i32, params: impl IntoIterator<Item = (u8, Protocol16Value)>) -> PhotonMessage {
    PhotonMessage::EventData {
        event_code: 1,
        albion_code: code,
        parameters: params.into_iter().collect(),
    }
}

fn local_join() -> PhotonMessage {
    use Protocol16Value::{ByteArray, Long, String};
    PhotonMessage::OperationResponse {
        op_code: 1,
        albion_code: 2,
        return_code: 0,
        debug_message: None,
        parameters: [
            (0, Long(37439)),
            (2, String("eldrinsilver".into())),
            (54, ByteArray(vec![1; 16])),
        ]
        .into(),
    }
}

#[test]
fn utc_new_year_splits_active_time_fame_and_late_loot_by_pickup_day() {
    use crate::storage::db::FarmingRange;
    use Protocol16Value::{Byte, Int, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let server = AlbionServer::Europe;
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), server);
    let midnight = chrono::DateTime::parse_from_rfc3339("2027-01-01T01:00:00+01:00")
        .unwrap().timestamp_millis();
    let pickup = |qty| event(278, [
        (2, String("eldrinsilver".into())), (4, String("T7_MEAL_OMELETTE".into())),
        (5, Int(qty)), (6, Byte(1)),
    ]);
    let fame = |amount| event(82, [(0, Long(37439)), (2, Long(amount))]);
    for (offset, msg) in [
        (-60_000, local_join()), (-30_000, fame(100_000)), (-5, pickup(3)),
        (5, pickup(2)), (30_000, fame(200_000)),
    ] {
        tracker.process_message(&msg, midnight + offset, &catalog, &db);
    }
    tracker.flush_farming(&db, midnight + 60_000, false);
    assert!(tracker.apply_price(server, ("T7_MEAL_OMELETTE".into(), 1), 100));
    tracker.flush_farming(&db, midnight + 60_000, true);
    tracker.flush_farming(&db, midnight + 60_000, true);
    for (day, qty, earned) in [("2026-12-31", 3, 10), ("2027-01-01", 2, 20)] {
        let summary = db.get_farming_summary_at(
            server, "eldrinsilver", FarmingRange::Today, day.parse().unwrap()
        ).unwrap();
        assert_eq!(summary.items_looted, qty);
        assert_eq!(summary.estimated_silver, qty * 100);
        assert_eq!(summary.active_minutes, 1);
        assert_eq!(summary.best_drop.unwrap().estimated_silver, qty * 100);
        let month = db.farming_month(server, "eldrinsilver", &day[..7]).unwrap();
        assert_eq!(serde_json::to_value(month).unwrap()["fame"], earned);
    }
}

#[test]
fn solo_rejects_nearby_and_unknown_actors_before_mutating_either_feed() {
    use Protocol16Value::{Bool, Int, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    for joined in [false, true] {
        let mut tracker =
            SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
        tracker.set_local_player_hint(Some("eldrinsilver".into()));
        if joined {
            tracker.process_message(&local_join(), 0, &catalog, &db);
        }
        let stranger = String("Ex0ntxz".into());
        let local = String("eldrinsilver".into());
        let frames = [
            event(29, [(0, Long(37170)), (1, stranger.clone())]),
            event(
                61,
                [
                    (0, Long(37170)),
                    (4, String("T5_FIBER_LEVEL1@1".into())),
                    (5, Int(1)),
                ],
            ),
            event(61, [(0, Long(999)), (4, Int(366))]),
            event(61, [(4, Int(366))]),
            event(
                278,
                [
                    (1, local.clone()),
                    (2, stranger.clone()),
                    (4, Int(366)),
                    (5, Int(2)),
                ],
            ),
            event(278, [(1, local), (4, Int(366))]),
            event(
                278,
                [
                    (0, Long(37439)),
                    (2, stranger),
                    (3, Bool(true)),
                    (5, Long(500_000_000)),
                ],
            ),
            event(62, [(0, Long(37170)), (3, Long(500_000_000))]),
        ];
        for frame in frames {
            assert!(
                !tracker
                    .process_message(&frame, 10, &catalog, &db)
                    .loot_changed
            );
        }
        let solo = tracker.build_live_session_payload(20);
        assert!(solo.recent_pickups.is_empty() && solo.highlighted_loot.is_empty());
        assert_eq!(solo.estimated_silver, 0);
        assert_eq!(solo.loot_bags, Default::default());
        let group = tracker.build_combat_loot_update(20);
        assert!(!group.in_party && group.party_members.is_empty());
        assert!(tracker.drain_farming_delta(20, false).is_none());
        assert!(tracker.due_prices(20).is_empty());
    }
}

#[test]
fn looted_by_is_key_two_and_party_loot_never_increases_individual_totals() {
    use Protocol16Value::{Array, Bool, ByteArray, Int, Long, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let local = String("ELDRINSILVER".into());
    let ally = String("Ex0ntxz".into());
    let pickup = |owner, looter| {
        event(
            278,
            [
                (1, owner),
                (2, looter),
                (3, Bool(false)),
                (4, Int(366)),
                (5, Int(3)),
            ],
        )
    };
    let harvest = event(61, [(0, Int(123)), (4, Int(754)), (5, Int(2))]);
    let mine = pickup(ally.clone(), local.clone());
    assert!(
        !tracker
            .process_message(&mine, 0, &catalog, &db)
            .loot_changed
    );
    tracker.set_local_player_hint(Some("  eldrinsilver ".into()));
    let frames = [
        mine,
        event(
            278,
            [(2, local.clone()), (3, Bool(true)), (5, Long(70_000))],
        ),
        event(29, [(0, Int(123)), (1, local.clone())]),
        harvest.clone(),
        event(
            230,
            [
                (
                    4,
                    Array(vec![ByteArray(vec![1; 16]), ByteArray(vec![2; 16])]),
                ),
                (
                    5,
                    StringArray(vec!["eldrinsilver".into(), "Ex0ntxz".into()]),
                ),
                (9, Array(vec![Int(-1), Int(-1)])),
            ],
        ),
        event(29, [(0, Int(123)), (1, ally.clone())]),
        harvest,
        pickup(local.clone(), ally.clone()),
        pickup(local.clone(), String("stranger".into())),
        event(
            278,
            [(2, ally.clone()), (3, Bool(true)), (5, Long(500_000_000))],
        ),
    ];
    for frame in frames {
        tracker.process_message(&frame, 10, &catalog, &db);
    }
    let solo = tracker.build_live_session_payload(20);
    assert_eq!(solo.estimated_silver, 3 * 120 + 7 + 2 * 18);
    assert_eq!(solo.loot_bags.bags_opened, 1);
    assert_eq!(solo.loot_bags.items_count, 3);
    assert_eq!(solo.recent_pickups.len(), 2);
    assert_eq!(solo.recent_pickups[1].item_id, "T4_RUNE");
    assert_eq!(
        tracker.drain_farming_delta(20, false).unwrap().items_looted,
        5
    );
    let group = tracker.build_combat_loot_update(20);
    assert_eq!(group.party_members.len(), 2);
    let member = group
        .party_members
        .iter()
        .find(|m| m.player_name == "Ex0ntxz")
        .unwrap();
    assert_eq!(member.looted_items.len(), 1);
    assert_eq!(member.looted_items[0].quantity, 3);
    tracker.process_message(
        &event(234, [(1, ByteArray(vec![2; 16]))]),
        21,
        &catalog,
        &db,
    );
    assert!(
        !tracker
            .process_message(&pickup(local, ally), 22, &catalog, &db)
            .loot_changed
    );
    let after = tracker.build_combat_loot_update(23);
    assert_eq!(after.party_member_count, 0);
    assert_eq!(after.party_total_loot_silver, group.party_total_loot_silver);
    assert!(after.party_members.iter().all(|member| member.departed));
}

#[test]
fn take_all_requires_requested_bag_objects_in_destination_inventory_state() {
    use Protocol16Value::{Byte, ByteArray, Int, IntArray, Long, Short, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let backpack = ByteArray(vec![1; 16]);
    let bag = ByteArray(vec![2; 16]);
    let helmet = event(
        30,
        [
            (0, Long(38298)),
            (1, Short(3529)),
            (2, Short(1)),
            (6, String("Crafter".into())),
            (7, Byte(2)),
        ],
    );
    let destination = event(
        28,
        [
            (0, IntArray(vec![37665, 38298, 38299, 38301, 0])),
            (2, backpack.clone()),
            (3, Long(3)),
        ],
    );
    let frames = [
        local_join(),
        event(
            98,
            [
                (0, Long(38297)),
                (3, String("@MOB_KEEPER_BERSERK_CHAMPION".into())),
            ],
        ),
        helmet.clone(),
        event(32, [(0, Int(38299)), (1, Int(366)), (2, Int(4))]),
        event(32, [(0, Int(38300)), (1, Int(372))]),
        event(32, [(0, Int(38301)), (1, Int(378))]),
        event(32, [(0, Int(37665)), (1, Int(754))]),
        event(
            99,
            [
                (0, Long(38297)),
                (1, bag.clone()),
                (3, IntArray(vec![38298, 38299, 38300, 38301])),
            ],
        ),
        destination.clone(), // a snapshot alone is not a pickup
        // Protocol18 InventoryMoveGivenItems with a compressed int array
        // [38298, 38299, 38300, 37665] and the corresponding source slots.
        super::photon::decode_photon_message(&[
            243, 2, 1, 7,
            0, 67, 16, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
            1, 15, 2,
            2, 67, 16, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            3, 15, 3,
            4, 73, 4, 180, 214, 4, 182, 214, 4, 184, 214, 4, 194, 204, 4,
            5, 67, 4, 0, 1, 2, 3,
            253, 4, 39, 0,
        ]).unwrap(),
        event(
            28,
            [(0, ByteArray(vec![0])), (2, bag.clone()), (3, Long(2))],
        ),
        helmet,
    ];
    for msg in frames {
        tracker.process_message(&msg, 100, &catalog, &db);
    }
    assert!(tracker
        .build_live_session_payload(100)
        .recent_pickups
        .is_empty());
    for msg in [
        destination.clone(),
        destination,
        event(26, [(0, Long(38298)), (2, backpack.clone())]),
        event(
            278,
            [
                (2, String("eldrinsilver".into())),
                (4, Int(366)),
                (5, Int(4)),
            ],
        ),
        event(26, [(0, Long(37665)), (2, bag)]), // storage deposit
    ] {
        tracker.process_message(&msg, 200, &catalog, &db);
    }
    let session = tracker.build_live_session_payload(300);
    assert_eq!(session.loot_bags.bags_opened, 1);
    assert_eq!(session.loot_bags.items_count, 5);
    assert_eq!(session.recent_pickups.len(), 2);
    assert_eq!(session.recent_pickups[1].item_id, "T5_HEAD_PLATE_SET2");
    assert_eq!(session.recent_pickups[1].quality, 2);
    assert_eq!(session.estimated_silver, 480);
    assert!(tracker
        .build_combat_loot_update(300)
        .party_members
        .is_empty());
}

#[tokio::test]
async fn late_market_quotes_reprice_loot_once_on_active_server_including_evicted_stacks() {
    use crate::api::aodp::AodpClient;
    use Protocol16Value::{Byte, Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    tracker.process_message(&event(232, [(2, String("Scout".into()))]), 1, &catalog, &db);
    let crossbow = "T5_2H_CROSSBOWLARGE@1";
    let quote = |server, id: &str, quality, sell_price_min| PriceCacheEntry {
        server,
        item_id: id.into(),
        quality,
        sell_price_min,
        city: "Lymhurst".into(),
        sell_price_min_date: "2026-12-27T18:45:00".into(),
        buy_price_max: 0,
        buy_price_max_date: Default::default(),
        fetched_at: chrono::Utc::now().timestamp(),
    };
    db.upsert_cached_prices(&[
        quote(AlbionServer::Europe, crossbow, 2, 1),
        quote(AlbionServer::Americas, "T5_2H_CROSSBOWLARGE", 2, 10),
    ])
    .unwrap();
    let pickup = |id: &str, qty, quality| {
        event(
            278,
            [
                (2, String("eldrinsilver".into())),
                (4, String(id.into())),
                (5, Int(qty)),
                (6, Byte(quality)),
            ],
        )
    };
    for i in 0..13 {
        let id = format!("T4_TEST_{i}");
        db.upsert_cached_prices(&[quote(AlbionServer::Americas, &id, 1, 100)])
            .unwrap();
        tracker.process_message(&pickup(&id, 1, 1), i, &catalog, &db);
    }
    for msg in [
        event(98, [(0, Int(70)), (3, String("Morgana Mob".into()))]),
        event(
            30,
            [
                (0, Int(71)),
                (1, String("t5_2h_crossbowlarge@1".into())),
                (7, Byte(2)),
            ],
        ),
        event(99, [(0, Int(70)), (3, Protocol16Value::IntArray(vec![71]))]),
        event(26, [(0, Int(71))]),
        pickup("T7_MEAL_OMELETTE", 3, 1),
        pickup("T7_MEAL_OMELETTE", 2, 1),
        pickup("T5_FIBER@1", 2, 1),
    ] {
        tracker.process_message(&msg, 100, &catalog, &db);
    }
    let before = tracker.build_live_session_payload(110);
    assert_eq!(before.estimated_silver, 1300);
    assert_eq!(before.recent_pickups[0].item_id, "T5_FIBER_LEVEL1@1");
    assert!(!before
        .highlighted_loot
        .iter()
        .any(|it| it.item_id == crossbow));
    assert_eq!(
        tracker
            .drain_farming_delta(120, false)
            .unwrap()
            .items_looted,
        21
    );

    // Simulate AODP filling the shared cache after capture has flushed its first delta.
    db.upsert_cached_prices(&[
        quote(AlbionServer::Americas, crossbow, 2, 48_511),
        quote(AlbionServer::Americas, crossbow, 4, 70_005),
        quote(AlbionServer::Americas, "T7_MEAL_OMELETTE", 1, 3386),
        quote(AlbionServer::Americas, "T5_FIBER_LEVEL1@1", 1, 500),
    ])
    .unwrap();
    let tracker = std::sync::Mutex::new(tracker);
    let client = AodpClient::new();
    assert!(super::refresh_loot_prices(&tracker, &db, &client).await);
    assert!(!super::refresh_loot_prices(&tracker, &db, &client).await);
    let mut tracker = tracker.into_inner().unwrap();
    let session = tracker.build_live_session_payload(130);
    let credit = 48_511 + 5 * 3386 + 1000;
    assert_eq!(session.estimated_silver, 1300 + credit);
    assert_eq!(session.recent_pickups[3].estimated_silver, 48_511);
    assert_eq!(session.highlighted_loot[0].item_id, crossbow);
    assert_eq!(session.highlighted_loot[1].estimated_silver, 5 * 3386);
    let group = tracker.build_combat_loot_update(130);
    let item = group.party_members[0]
        .looted_items
        .iter()
        .find(|it| it.item_id == crossbow)
        .unwrap();
    assert_eq!(item.estimated_unit_value, 48_511);
    let delta = tracker.drain_farming_delta(130, false).unwrap();
    assert_eq!(
        (
            delta.items_looted,
            delta.estimated_silver,
            delta.best_drop_silver
        ),
        (0, credit, 48_511)
    );
}

#[tokio::test]
#[ignore = "queries live Americas market prices"]
async fn live_loot_prices_populate_a_cold_americas_cache() {
    use Protocol16Value::{Byte, Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    for id in [6607, 3529, 4243, 796] {
        let pickup = event(
            278,
            [
                (2, String("eldrinsilver".into())),
                (4, Int(id)),
                (5, Int(1)),
                (6, Byte(if id == 796 { 1 } else { 2 })),
            ],
        );
        tracker.process_message(&pickup, 10, &catalog, &db);
    }
    assert_eq!(tracker.build_live_session_payload(10).estimated_silver, 0);
    let tracker = std::sync::Mutex::new(tracker);
    let client = crate::api::aodp::AodpClient::new();
    assert!(super::refresh_loot_prices(&tracker, &db, &client).await);
    let session = tracker.into_inner().unwrap().build_live_session_payload(20);
    assert_eq!(session.highlighted_loot.len(), 4);
    for item in session.highlighted_loot {
        assert!(
            item.estimated_silver > 0,
            "missing quote for {}",
            item.item_id
        );
    }
}

#[test]
fn reset_or_region_change_cannot_credit_an_old_quote_or_reuse_a_party() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    let joined = event(232, [(2, String("Ex0ntxz".into()))]);
    tracker.process_message(&joined, 10, &catalog, &db);
    let pickup = event(278, [(0, Int(37439)), (4, Int(601)), (5, Int(2))]);
    tracker.process_message(&pickup, 20, &catalog, &db);
    let key = tracker.due_prices(20).pop().unwrap();
    tracker.reset_session(30);
    assert!(!tracker.apply_price(AlbionServer::Americas, key.clone(), 150));
    tracker.set_server(AlbionServer::Europe);
    tracker.set_local_player_hint(Some("EuropePlayer".into()));
    assert!(
        !tracker
            .process_message(&pickup, 40, &catalog, &db)
            .loot_changed
    );
    let local = event(278, [(2, String("EuropePlayer".into())), (4, Int(601))]);
    tracker.process_message(&local, 50, &catalog, &db);
    assert!(!tracker.apply_price(AlbionServer::Americas, key.clone(), 150));
    assert!(tracker.apply_price(AlbionServer::Europe, key, 100));
    assert_eq!(tracker.build_live_session_payload(60).estimated_silver, 100);
    let group = tracker.build_combat_loot_update(60);
    assert!(!group.in_party);
    assert!(group.party_members.is_empty());
}

#[test]
fn same_region_character_change_flushes_old_profile_and_pauses_until_adopted() {
    use Protocol16Value::{Int, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let server = AlbionServer::Americas;
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), server);
    tracker.set_local_player_hint(Some("eldrinsilver".into()));
    tracker.process_message(&local_join(), 10, &catalog, &db);
    tracker.process_message(&event(232, [(2, String("Scout".into()))]), 20, &catalog, &db);
    let rock = event(278, [(0, Int(37439)), (4, Int(754)), (5, Int(3))]);
    tracker.process_message(&rock, 30, &catalog, &db);
    tracker.process_message(&event(82, [(0, Long(37439)), (2, Long(200_000))]), 40, &catalog, &db);
    let old = tracker.generation();
    tracker.process_message(&local_join(), 50, &catalog, &db);
    assert_eq!(tracker.generation(), old, "same player changing zone");

    // Logging into another character on the same region must pause without polluting eldrinsilver.
    let mut other = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut other {
        parameters.insert(2, String("Mara".into()));
        parameters.insert(0, Long(81000));
    }
    let change = tracker.process_message(&other, 60, &catalog, &db);
    assert!(change.session_changed);
    assert!(!change.detected_player_changed);
    assert_eq!(tracker.generation(), old);
    let paused = tracker.build_live_session_payload(65);
    assert_eq!(paused.status, "waiting");
    assert_eq!(paused.total_fame, 20);
    assert_eq!(paused.estimated_silver, 54);
    assert_eq!(paused.detected_player_name.as_deref(), Some("eldrinsilver"));
    let mismatch = paused.profile_mismatch.expect("mismatch reported");
    assert_eq!(mismatch.detected_player_name.as_deref(), Some("Mara"));
    assert_eq!(mismatch.active_profile_name.as_deref(), Some("eldrinsilver"));
    assert_eq!(mismatch.active_server, server);

    // Subsequent events from Mara while paused must not pollute eldrinsilver's stats.
    let mara_fame = event(82, [(0, Long(81000)), (2, Long(9_990_000))]);
    let mara_rock = event(278, [(0, Int(81000)), (4, Int(754)), (5, Int(10))]);
    assert!(!tracker.process_message(&mara_fame, 68, &catalog, &db).session_changed);
    assert!(!tracker.process_message(&mara_rock, 70, &catalog, &db).loot_changed);
    let still_clean = tracker.build_live_session_payload(75);
    assert_eq!(still_clean.total_fame, 20);
    assert_eq!(still_clean.estimated_silver, 54);

    // Old profile farming stats were already flushed cleanly to SQLite.
    let dec = db.farming_month(server, "eldrinsilver", "1970-01").unwrap();
    let value = serde_json::to_value(dec).unwrap();
    assert_eq!(value["fame"], 20);
    assert_eq!(value["estimated_silver"], 54);

    // Adopting the detected character starts a clean isolated session with a fresh decoder epoch.
    let adopted = tracker.adopt_detected_session(&db, 80);
    assert_eq!(adopted, Some((server, Some("Mara".into()))));
    assert_ne!(tracker.generation(), old);
    let fresh = tracker.build_live_session_payload(85);
    assert_eq!(fresh.total_fame, 0);
    assert_eq!(fresh.estimated_silver, 0);
    assert!(fresh.recent_pickups.is_empty());
    assert!(fresh.profile_mismatch.is_none());
    assert_eq!(fresh.detected_player_name.as_deref(), Some("Mara"));
    assert!(tracker.build_combat_loot_update(85).party_members.is_empty());
    assert!(!tracker.select_profile(&db, server, Some("mara".into()), None, 90));
    assert!(tracker.select_profile(&db, server, Some("NewPlayer".into()), None, 95));
    assert!(!tracker.process_message(&other, 94, &catalog, &db).detected_player_changed);
    assert!(tracker.detected_local_player().is_none());
    assert!(tracker.select_profile(&db, AlbionServer::Asia, Some("NewPlayer".into()), None, 110));
    assert_eq!(tracker.server(), AlbionServer::Asia);
    assert!(tracker.select_profile(&db, AlbionServer::Asia, None, None, 120));
}

#[test]
fn cross_character_and_cross_server_packets_do_not_pollute_active_profile() {
    use Protocol16Value::{Float, Int, Long, String};
    let (catalog, db) = build_test_catalog_and_db();

    // Verify Albion IPv4 subnet detection for all 3 regions and safe None for unknown IPs.
    assert_eq!(
        detect_albion_server_from_ipv4([5, 188, 125, 42]),
        Some(AlbionServer::Americas)
    );
    assert_eq!(
        detect_albion_server_from_ipv4([193, 169, 238, 19]),
        Some(AlbionServer::Europe)
    );
    assert_eq!(
        detect_albion_server_from_ipv4([5, 45, 187, 77]),
        Some(AlbionServer::Asia)
    );
    assert_eq!(detect_albion_server_from_ipv4([10, 0, 0, 1]), None);

    // Raw IPv4 frame from Europe Albion server (193.169.238.19:5056 -> 192.168.1.50:55000).
    let mut eu_frame = build_ipv4_udp_packet(5056, 55000, b"PING");
    eu_frame[12..16].copy_from_slice(&[193, 169, 238, 19]);
    let (_, _, _, detected_srv) =
        extract_albion_udp_with_server_from_frame(101, &eu_frame).expect("eu raw ipv4");
    assert_eq!(detected_srv, Some(AlbionServer::Europe));

    // Active profile: giomarhuacho on Americas.
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.set_local_player_hint(Some("giomarhuacho".into()));
    let mut gio_join = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut gio_join {
        parameters.insert(2, String("giomarhuacho".into()));
        parameters.insert(0, Long(1001));
    }
    assert!(tracker.accept_region(Some(AlbionServer::Americas), std::slice::from_ref(&gio_join)));
    tracker.process_message(&gio_join, 1_000, &catalog, &db);
    tracker.process_message(&event(82, [(0, Long(1001)), (2, Long(1_000_000))]), 2_000, &catalog, &db);
    tracker.process_message(
        &event(6, [(0, Long(9000)), (2, Float(-500.0)), (6, Long(1001))]),
        2_500,
        &catalog,
        &db,
    );
    tracker.process_message(
        &event(278, [(0, Int(1001)), (4, Int(754)), (5, Int(2))]),
        3_000,
        &catalog,
        &db,
    );

    let baseline = tracker.build_live_session_payload(3_500);
    assert_eq!(baseline.status, "active");
    assert_eq!(baseline.total_fame, 100);
    assert_eq!(baseline.damage_dealt, 500);
    assert_eq!(baseline.estimated_silver, 36);
    assert!(baseline.profile_mismatch.is_none());

    // User logs into IlIArthasIlI on Europe during Americas maintenance.
    for region in [AlbionServer::Asia, AlbionServer::Europe] {
        assert!(!tracker.accept_region(Some(region), &[]));
        assert!(!tracker.accept_region(Some(region), &[event(3, [(0, Int(44))])]));
        assert!(tracker.profile_mismatch().is_none());
    }
    let mut arthas_join = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut arthas_join {
        parameters.insert(2, String("IlIArthasIlI".into()));
        parameters.insert(0, Long(2002));
    }
    assert!(tracker.accept_region(Some(AlbionServer::Europe), std::slice::from_ref(&arthas_join)));
    let join_flags = tracker.process_message(&arthas_join, 5_100, &catalog, &db);
    assert!(join_flags.session_changed);

    // Europe fame, damage, and loot must NOT accumulate into giomarhuacho's session.
    tracker.process_message(&event(82, [(0, Long(2002)), (2, Long(50_000_000))]), 6_000, &catalog, &db);
    tracker.process_message(
        &event(6, [(0, Long(9001)), (2, Float(-12_000.0)), (6, Long(2002))]),
        6_500,
        &catalog,
        &db,
    );
    tracker.process_message(
        &event(278, [(0, Int(2002)), (4, Int(754)), (5, Int(50))]),
        7_000,
        &catalog,
        &db,
    );

    let after = tracker.build_live_session_payload(10_000);
    assert_eq!(after.status, "waiting");
    assert_eq!(after.total_fame, 100, "Europe fame must not pollute Americas profile");
    assert_eq!(after.damage_dealt, 500, "Europe damage must not pollute Americas profile");
    assert_eq!(after.estimated_silver, 36, "Europe loot must not pollute Americas profile");
    assert_eq!(after.elapsed_ms, 4_100, "session clock must pause at mismatch timestamp");
    let mismatch = after.profile_mismatch.expect("cross-server mismatch active");
    assert_eq!(mismatch.detected_player_name.as_deref(), Some("IlIArthasIlI"));
    assert_eq!(mismatch.detected_server, Some(AlbionServer::Europe));
    assert_eq!(mismatch.active_profile_name.as_deref(), Some("giomarhuacho"));
    assert_eq!(mismatch.active_server, AlbionServer::Americas);

    // Adopting the detected character starts an isolated Europe session for IlIArthasIlI.
    let adopted = tracker.adopt_detected_session(&db, 11_000);
    assert_eq!(adopted, Some((AlbionServer::Europe, Some("IlIArthasIlI".into()))));
    assert_eq!(tracker.server(), AlbionServer::Europe);
    assert!(tracker.profile_mismatch().is_none());
    tracker.process_message(&arthas_join, 11_100, &catalog, &db);
    tracker.process_message(&event(82, [(0, Long(2002)), (2, Long(5_000_000))]), 12_000, &catalog, &db);
    let eu_session = tracker.build_live_session_payload(12_500);
    assert_eq!(eu_session.status, "active");
    assert_eq!(eu_session.total_fame, 500);
    assert_eq!(eu_session.detected_player_name.as_deref(), Some("IlIArthasIlI"));

    // Americas farming totals for giomarhuacho remain completely unpolluted in SQLite.
    let americas_month = db.farming_month(AlbionServer::Americas, "giomarhuacho", "1970-01").unwrap();
    let v = serde_json::to_value(americas_month).unwrap();
    assert_eq!(v["fame"], 100);
    assert_eq!(v["estimated_silver"], 36);
}

#[test]
fn update_fame_decodes_base_premium_and_satchel_and_carries_fractions() {
    use Protocol16Value::{Bool, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    // Protocol18 kill with 4024.08 zone-adjusted fame. Key 1 is the lifetime
    // total and neither the zone component (3) nor the float (6) is additive.
    let base = vec![
        243, 4, 1, 6, 0, 10, 254, 200, 4, 1, 10, 168, 186, 246, 221, 209, 177, 15, 2, 10, 192, 154,
        176, 38, 3, 10, 128, 135, 250, 28, 6, 5, 10, 215, 163, 61, 252, 4, 82, 0,
    ];
    let bonus = encode_albion_event(
        82,
        &[
            (0, Long(37439)),
            (2, Long(100_000)),
            (5, Bool(true)),
            (10, Long(29_200)),
        ],
    );
    for frame in [base, bonus] {
        let msg = super::photon::decode_photon_message(&frame).unwrap();
        assert!(
            tracker
                .process_message(&msg, 500, &catalog, &db)
                .session_changed
        );
    }
    for msg in [
        event(82, [(0, Long(999)), (2, Long(500_000))]),
        event(82, [(1, Long(999_999))]),
    ] {
        assert!(
            !tracker
                .process_message(&msg, 600, &catalog, &db)
                .session_changed
        );
    }
    let session = tracker.build_live_session_payload(59_999);
    assert_eq!(session.total_fame, 4042);
    assert_eq!(session.fame_per_hour, None);
    assert_eq!(
        tracker.build_live_session_payload(60_000).fame_per_hour,
        Some(242_520)
    );
    assert_eq!(
        tracker.build_live_session_payload(120_000).fame_per_hour,
        Some(121_260)
    );
    tracker.reset_session(120_000);
    assert_eq!(tracker.build_live_session_payload(120_001).total_fame, 0);
}

#[test]
fn session_rates_exclude_disconnected_intervals_across_reconnect_and_reset() {
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.set_connected(true, 1_000);
    tracker.set_connected(false, 31_000);
    tracker.set_connected(false, 70_000);
    assert_eq!(tracker.build_live_session_payload(90_000).elapsed_ms, 30_000);
    tracker.set_connected(true, 91_000);
    let session = tracker.build_live_session_payload(120_999);
    assert_eq!(session.elapsed_ms, 59_999);
    assert_eq!(session.fame_per_hour, None);
    assert_eq!(tracker.build_live_session_payload(121_000).elapsed_ms, 60_000);
    tracker.reset_session(121_000);
    assert_eq!(tracker.build_live_session_payload(122_000).elapsed_ms, 1_000);
}

#[test]
fn party_lifecycle_uses_confirmed_guids_and_keeps_solo_combat_separate() {
    use Protocol16Value::{ByteArray, Int, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    let hit = event(6, [(0, Int(300)), (2, Int(-200)), (6, Int(37439))]);
    let heal = event(6, [(0, Int(37439)), (2, Int(75)), (6, Int(37439))]);
    let check = |tracker: &SessionTracker, count| {
        let update = tracker.build_combat_loot_update(2000);
        assert_eq!(update.in_party, count > 0);
        assert_eq!(update.party_member_count, count);
        assert_eq!(update.party_members.iter().filter(|m| !m.departed).count(), count);
        update.party_members
    };
    for msg in [&hit, &heal] {
        assert!(
            tracker
                .process_message(msg, 1000, &catalog, &db)
                .session_changed
        );
    }
    check(&tracker, 0);
    let solo = tracker.build_live_session_payload(2000);
    assert_eq!(
        (solo.damage_dealt, solo.healing_done, solo.dps),
        (200, 75, 0)
    );
    let ids = |ids: &[u8]| ByteArray(ids.iter().flat_map(|&id| [id; 16]).collect());
    let joined = event(
        230,
        [
            (0, Int(88)),
            (8, ids(&[1, 2])),
            (9, StringArray(vec!["eldrinsilver".into(), "Luna".into()])),
        ],
    );
    tracker.process_message(&joined, 2100, &catalog, &db);
    let roster = check(&tracker, 2);
    assert_eq!(roster[0].damage, 0);
    assert!(roster[1].player_id.is_some());
    let join = event(232, [(1, ids(&[3])), (2, String("Sol".into()))]);
    tracker.process_message(&join, 2200, &catalog, &db);
    tracker.process_message(&join, 2201, &catalog, &db);
    check(&tracker, 3);
    tracker.process_message(&hit, 2300, &catalog, &db);
    tracker.process_message(&event(233, [(1, ids(&[2, 3, 1]))]), 2400, &catalog, &db);
    // Successful PartyMakeLeader response shares a number with PartyDisbanded.
    let promote = encode_albion_op_response(231, 0, &[(0, ids(&[3]))]);
    tracker.process_message(
        &super::photon::decode_photon_message(&promote).unwrap(),
        2401,
        &catalog,
        &db,
    );
    assert!(check(&tracker, 3)[1].is_leader);
    tracker.process_message(&event(235, [(1, ids(&[2]))]), 2402, &catalog, &db);
    let roster = check(&tracker, 3);
    assert!(roster[0].is_leader);
    assert_eq!(roster[2].damage, 200);
    assert_eq!(tracker.build_live_session_payload(2402).damage_dealt, roster[2].damage);
    let wrong_guid = event(234, [(1, ids(&[9])), (2, String("Luna".into()))]);
    tracker.process_message(&wrong_guid, 2450, &catalog, &db);
    check(&tracker, 3);
    tracker.process_message(&event(234, [(1, ids(&[2]))]), 2500, &catalog, &db);
    let roster = check(&tracker, 2);
    assert_eq!(roster[0].player_name, "Sol");
    tracker.process_message(&event(231, [(1, Int(77))]), 2550, &catalog, &db);
    check(&tracker, 2);
    tracker.process_message(&event(231, [(1, Int(88))]), 2600, &catalog, &db);
    tracker.process_message(&hit, 2700, &catalog, &db);
    check(&tracker, 0);
    assert_eq!(tracker.build_live_session_payload(3000).damage_dealt, 600);
    tracker.process_message(&joined, 3100, &catalog, &db);
    tracker.process_message(&event(234, [(1, ids(&[1]))]), 3200, &catalog, &db);
    check(&tracker, 0);
}

#[test]
fn hideout_and_unknown_instance_ids_never_reach_session_or_party_labels() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let id = "a2389094-d08e-4e7a-b25b-485222ef1364";
    for (raw, expected) in [
        (format!("@HIDEOUT@4314@{id}"), Some("Escondite")),
        (format!("@OTHER@{id}"), None),
        (id.into(), None),
        ("Lymhurst".into(), Some("Lymhurst")),
    ] {
        let frame = encode_albion_op_response(41, 0, &[(0, Protocol16Value::String(raw))]);
        let msg = super::photon::decode_photon_message(&frame).unwrap();
        tracker.process_message(&msg, 0, &catalog, &db);
        assert_eq!(
            tracker.build_live_session_payload(1).zone_name.as_deref(),
            expected
        );
        assert_eq!(
            tracker.build_combat_loot_update(1).zone_name.as_deref(),
            expected
        );
    }
}

#[test]
fn cluster_transitions_sanitize_hideout_resolve_world_zones_and_preserve_on_join_followup() {
    use Protocol16Value::{Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let uuid = "a2389094-d08e-4e7a-b25b-485222ef1364";
    let hideout_raw = format!("@HIDEOUT@4314@{uuid}");

    // 1. Transition into Hideout (even if parent cluster ID "4314" appears in key 2).
    let enter_ho = encode_albion_op_response(
        41,
        0,
        &[
            (0, String(hideout_raw.clone())),
            (2, String("4314".into())),
        ],
    );
    tracker.process_message(
        &super::photon::decode_photon_message(&enter_ho).unwrap(),
        1_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker.build_live_session_payload(1_100).zone_name.as_deref(),
        Some("Escondite")
    );
    assert_eq!(
        tracker.build_combat_loot_update(1_100).zone_name.as_deref(),
        Some("Escondite")
    );

    // Follow-up JoinResponse carrying only the instance UUID must NOT wipe "Escondite".
    let join_ho = encode_albion_op_response(
        2,
        0,
        &[
            (0, Long(37439)),
            (2, String("eldrinsilver".into())),
            (8, String(uuid.into())),
        ],
    );
    tracker.process_message(
        &super::photon::decode_photon_message(&join_ho).unwrap(),
        1_200,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker.build_live_session_payload(1_300).zone_name.as_deref(),
        Some("Escondite")
    );

    // 2. Exit Hideout into Avalanche Ravine ("4314") with internal type token "OPENWORLD".
    let enter_avalanche = encode_albion_op_response(
        41,
        0,
        &[
            (0, String("4314".into())),
            (2, String("OPENWORLD".into())),
        ],
    );
    tracker.process_message(
        &super::photon::decode_photon_message(&enter_avalanche).unwrap(),
        2_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker.build_live_session_payload(2_100).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );
    assert_eq!(
        tracker.build_combat_loot_update(2_100).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );

    // JoinResponse in Avalanche Ravine ("4314") keeps "Avalanche Ravine".
    let join_avalanche = encode_albion_op_response(
        2,
        0,
        &[
            (0, Long(37440)),
            (2, String("eldrinsilver".into())),
            (8, String("4314".into())),
        ],
    );
    tracker.process_message(
        &super::photon::decode_photon_message(&join_avalanche).unwrap(),
        2_200,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker.build_live_session_payload(2_300).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );

    // 3. Re-enter Hideout -> transitions cleanly back to "Escondite".
    let reenter_ho = encode_albion_op_response(41, 0, &[(0, String(hideout_raw))]);
    tracker.process_message(
        &super::photon::decode_photon_message(&reenter_ho).unwrap(),
        3_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker.build_live_session_payload(3_100).zone_name.as_deref(),
        Some("Escondite")
    );

    // World JSON parser resolves cluster index strings and integers cleanly.
    let parsed_world = crate::api::catalog::parse_ao_world_json(
        r#"[
            {"Index": "4314", "UniqueName": "Avalanche Ravine", "Tier": 6},
            {"Index": 1002, "UniqueName": "Lymhurst"}
        ]"#,
    )
    .expect("parse world.json");
    assert!(matches!(parsed_world.get("4314"),
        Some(crate::api::catalog::WorldZone::Tiered { tier: 6, .. })));
    assert_eq!(
        parsed_world.get("4314").map(|z| z.name()),
        Some("Avalanche Ravine")
    );
    assert_eq!(
        parsed_world.get("1002").map(|z| z.name()),
        Some("Lymhurst")
    );
}

#[test]
fn own_corpse_self_loot_is_ignored_while_distinct_sources_record_duplicate_rows() {
    use Protocol16Value::{Bool, Byte, ByteArray, Int, IntArray, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 1_000, &catalog, &db);

    let backpack = ByteArray(vec![1; 16]);
    let own_corpse_guid = ByteArray(vec![9; 16]);

    // Own corpse drops after /suicide: NewLoot + spawned gear + AttachItemContainer + put + OtherGrabbedLoot.
    let own_corpse_events = [
        event(
            98,
            [(0, Long(9100)), (3, String("ELDRINSILVER".into()))],
        ),
        event(
            30,
            [
                (0, Long(9101)),
                (1, Int(9001)), // T8_2H_CLEAVER_HELL
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(
            32,
            [(0, Long(9102)), (1, Int(366)), (2, Int(5))], // T4_RUNE
        ),
        event(
            99,
            [
                (0, Long(9100)),
                (1, own_corpse_guid.clone()),
                (3, IntArray(vec![9101, 9102])),
            ],
        ),
        // Single-click recover from own corpse via InventoryPutItem
        event(26, [(0, Long(9101)), (2, backpack.clone())]),
        // OtherGrabbedLoot (case-insensitive looted_from == local_player) for items and silver
        event(
            278,
            [
                (1, String("ELDRINSILVER".into())),
                (2, String("eldrinsilver".into())),
                (3, Bool(false)),
                (4, Int(9001)),
                (5, Int(1)),
                (6, Byte(3)),
            ],
        ),
        event(
            278,
            [
                (1, String("eldrinsilver".into())),
                (2, String("eldrinsilver".into())),
                (3, Bool(false)),
                (4, Int(366)),
                (5, Int(5)),
            ],
        ),
        event(
            278,
            [
                (1, String("EldrinSilver".into())),
                (2, String("eldrinsilver".into())),
                (3, Bool(true)),
                (5, Long(500_000)),
            ],
        ),
    ];

    for (idx, msg) in own_corpse_events.iter().enumerate() {
        let flags = tracker.process_message(msg, 2_000 + (idx as i64) * 50, &catalog, &db);
        assert!(
            !flags.loot_changed,
            "own corpse event {idx} must not register as loot"
        );
    }

    let after_self_loot = tracker.build_live_session_payload(3_000);
    assert_eq!(after_self_loot.estimated_silver, 0);
    assert_eq!(after_self_loot.loot_bags.bags_opened, 0);
    assert_eq!(after_self_loot.loot_bags.items_count, 0);
    assert_eq!(after_self_loot.loot_bags.runes, 0);
    assert!(after_self_loot.recent_pickups.is_empty());
    assert!(after_self_loot.highlighted_loot.is_empty());

    // Looting the same item type (T4_RUNE) from TWO different mobs/players must keep both chronological rows.
    let mob_bag = event(
        278,
        [
            (1, String("@MOB_MORGANA_ACOLYTE".into())),
            (2, String("eldrinsilver".into())),
            (3, Bool(false)),
            (4, Int(366)),
            (5, Int(1)),
        ],
    );
    let enemy_bag = event(
        278,
        [
            (1, String("EnemyGanker".into())),
            (2, String("eldrinsilver".into())),
            (3, Bool(false)),
            (4, Int(366)),
            (5, Int(1)),
        ],
    );
    tracker.process_message(&mob_bag, 10_000, &catalog, &db);
    tracker.process_message(&enemy_bag, 15_000, &catalog, &db);

    let after_real_loot = tracker.build_live_session_payload(16_000);
    assert_eq!(after_real_loot.recent_pickups.len(), 2);
    assert_eq!(after_real_loot.recent_pickups[0].item_id, "T4_RUNE");
    assert_eq!(after_real_loot.recent_pickups[1].item_id, "T4_RUNE");
    assert_eq!(after_real_loot.loot_bags.bags_opened, 2);
    assert_eq!(after_real_loot.loot_bags.runes, 2);
    assert_eq!(after_real_loot.estimated_silver, 240);
}

#[test]
fn batched_health_updates_track_solo_and_party_healing_and_damage() {
    use Protocol16Value::{Array, Float, Int, IntArray, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 1_000, &catalog, &db);
    tracker.process_message(
        &event(29, [(0, Int(40001)), (1, String("AllyTank".into()))]),
        1_100,
        &catalog,
        &db,
    );
    tracker.process_message(
        &event(
            230,
            [(
                5,
                StringArray(vec!["eldrinsilver".into(), "AllyTank".into()]),
            )],
        ),
        1_200,
        &catalog,
        &db,
    );

    // Event 7 (HealthUpdates): batched AoE heal + AoE damage + self-damage (must ignore self-damage)
    let batch = event(
        7,
        [
            (0, IntArray(vec![37439, 40001, 99999, 37439])),
            (
                2,
                Array(vec![
                    Float(420.0),  // self-heal
                    Float(580.0),  // ally heal
                    Float(-900.0), // damage on mob
                    Float(-150.0), // self-damage (ignored)
                ]),
            ),
            (6, Int(37439)),
        ],
    );
    let flags = tracker.process_message(&batch, 2_000, &catalog, &db);
    assert!(flags.session_changed);
    assert!(flags.combat_loot_changed);

    let session = tracker.build_live_session_payload(3_000);
    assert_eq!(session.healing_done, 1_000);
    assert_eq!(session.damage_dealt, 900);

    let party = tracker.build_combat_loot_update(3_000);
    let local = party
        .party_members
        .iter()
        .find(|m| m.player_name == "eldrinsilver")
        .expect("local member");
    assert_eq!(local.healing, 1_000);
    assert_eq!(local.damage, 900);
}

#[test]
fn deterministic_pricing_cache_keeps_identical_items_consistent_within_session() {
    use crate::api::aodp::AodpClient;
    use crate::storage::db::estimate_deterministic_unit_price;
    use Protocol16Value::{Bool, Int, String};

    let (catalog, db) = build_test_catalog_and_db();
    let quote = |city: &str, sell: i64, fetched_at: i64| PriceCacheEntry {
        server: AlbionServer::Americas,
        item_id: "T6_RUNE".into(),
        city: city.into(),
        quality: 1,
        sell_price_min: sell,
        sell_price_min_date: "2026-12-27T20:47:00".into(),
        buy_price_max: sell.saturating_sub(10),
        buy_price_max_date: "2026-12-27T20:47:00".into(),
        fetched_at,
    };

    // Deterministic royal median ignores Black Market outliers and row ordering.
    let initial_entries = vec![
        quote("Lymhurst", 158, 1_750_000_000),
        quote("Fort Sterling", 160, 1_750_000_000),
        quote("Martlock", 156, 1_750_000_000),
        quote("Black Market", 999, 1_750_000_000),
    ];
    let mut reversed_entries = initial_entries.clone();
    reversed_entries.reverse();
    assert_eq!(estimate_deterministic_unit_price(&initial_entries, 1), 158);
    assert_eq!(estimate_deterministic_unit_price(&reversed_entries, 1), 158);

    // Seed SQLite with 158 and verify AodpClient unit price cache stays stable across TTL.
    db.upsert_cached_prices(&initial_entries)
        .expect("seed T6_RUNE 158");
    let client = AodpClient::new();
    let t0 = 1_750_000_000;
    assert_eq!(
        client.resolve_unit_price_at(&db, AlbionServer::Americas, "T6_RUNE", 1, t0),
        158
    );

    // Mutate SQLite 23 seconds later to 152 (simulating live market noise).
    let updated_entries = vec![
        quote("Lymhurst", 152, t0 + 23),
        quote("Fort Sterling", 154, t0 + 23),
        quote("Martlock", 150, t0 + 23),
    ];
    db.upsert_cached_prices(&updated_entries)
        .expect("update T6_RUNE 152");

    // Within TTL (23s later), AodpClient cache hit stays deterministic at 158.
    assert_eq!(
        client.resolve_unit_price_at(&db, AlbionServer::Americas, "T6_RUNE", 1, t0 + 23),
        158
    );
    // After TTL expires (>600s), AodpClient refreshes deterministically to 152.
    assert_eq!(
        client.resolve_unit_price_at(&db, AlbionServer::Americas, "T6_RUNE", 1, t0 + 700),
        152
    );

    // End-to-end SessionTracker check: looting T6_RUNE at t=0 and t=23s uses identical unit price.
    db.upsert_cached_prices(&initial_entries)
        .expect("reseed T6_RUNE 158");
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);

    let loot_rune = |src: &str| {
        event(
            278,
            [
                (1, String(src.into())),
                (2, String("eldrinsilver".into())),
                (3, Bool(false)),
                (4, String("T6_RUNE".into())),
                (5, Int(1)),
            ],
        )
    };
    tracker.process_message(&loot_rune("MobA"), 10_000, &catalog, &db);
    // SQLite changes to 152 23 seconds later.
    db.upsert_cached_prices(&updated_entries)
        .expect("update T6_RUNE 152");
    tracker.process_message(&loot_rune("MobB"), 33_000, &catalog, &db);

    let session = tracker.build_live_session_payload(35_000);
    assert_eq!(session.recent_pickups.len(), 2);
    assert_eq!(session.recent_pickups[0].estimated_silver, 158);
    assert_eq!(session.recent_pickups[1].estimated_silver, 158);
    assert_eq!(session.estimated_silver, 316);

    // After session TTL expires (>10m), a third pickup picks up 152 and reconciles coherently.
    tracker.process_message(&loot_rune("MobC"), 700_000, &catalog, &db);
    let reconciled = tracker.build_live_session_payload(705_000);
    assert_eq!(reconciled.recent_pickups.len(), 3);
    assert!(reconciled
        .recent_pickups
        .iter()
        .all(|it| it.estimated_silver == 152));
    assert_eq!(reconciled.estimated_silver, 456);
}

#[test]
fn equipment_swaps_inventory_moves_and_market_or_trade_items_are_ignored() {
    use Protocol16Value::{Byte, ByteArray, Int, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 1_000, &catalog, &db);

    let backpack = ByteArray(vec![1; 16]);

    // Unequipping own Redemption Staff (.2) twice + Mercenary Jacket + buying/trading items
    // fires NewEquipmentItem (30) / NewSimpleItem (32) + InventoryPutItem (26) into backpack
    // without any active NewLoot (98) or NewLootChest (392) container.
    let non_loot_events = [
        // Swap #1: unequip T8 weapon (T8_2H_CLEAVER_HELL priced at 1.25M in test DB)
        event(
            30,
            [
                (0, Long(50001)),
                (1, Int(9001)),
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(26, [(0, Long(50001)), (2, backpack.clone())]),
        // Swap #2: unequip again with new object id
        event(
            30,
            [
                (0, Long(50002)),
                (1, Int(9001)),
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(26, [(0, Long(50002)), (2, backpack.clone())]),
        // Unequip jacket (T6_ARMOR_LEATHER_SET3)
        event(
            30,
            [
                (0, Long(50003)),
                (1, Int(4243)),
                (2, Int(1)),
                (7, Byte(2)),
            ],
        ),
        event(26, [(0, Long(50003)), (2, backpack.clone())]),
        // Market purchase or trade stack entering bag without NewLoot/NewLootChest
        event(32, [(0, Long(50004)), (1, Int(378)), (2, Int(20))]),
        event(26, [(0, Long(50004)), (2, backpack)]),
    ];

    for (idx, msg) in non_loot_events.iter().enumerate() {
        let flags = tracker.process_message(msg, 2_000 + (idx as i64) * 100, &catalog, &db);
        assert!(
            !flags.loot_changed,
            "non-loot inventory event {idx} must never count as loot"
        );
    }

    let session = tracker.build_live_session_payload(5_000);
    assert_eq!(session.estimated_silver, 0);
    assert_eq!(session.loot_bags, Default::default());
    assert!(session.recent_pickups.is_empty());
    assert!(session.highlighted_loot.is_empty());
    assert!(tracker.drain_farming_delta(5_000, false).is_none());
}

#[test]
fn bank_and_hideout_chest_withdrawals_via_attach_container_are_ignored() {
    use Protocol16Value::{Byte, ByteArray, Int, IntArray, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 1_000, &catalog, &db);

    let backpack = ByteArray(vec![1; 16]);
    let bank_chest_guid = ByteArray(vec![7; 16]);
    let hideout_chest_guid = ByteArray(vec![8; 16]);
    let private_owner_guid = ByteArray(vec![9; 16]);

    // 1. Personal Bank Chest (with private GUID at key 2) -> AttachItemContainer (99) + InventoryPutItem (26)
    let bank_events = [
        event(
            30,
            [
                (0, Long(60001)),
                (1, Int(9001)),
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(
            99,
            [
                (0, Long(70001)), // NOT spawned via NewLoot (98) or NewLootChest (392)
                (1, bank_chest_guid),
                (2, private_owner_guid),
                (3, IntArray(vec![60001])),
            ],
        ),
        event(26, [(0, Long(60001)), (2, backpack.clone())]),
    ];

    // 2. Guild / Hideout Chest (without private GUID at key 2) -> AttachItemContainer (99) + single-click AND batch "Take All"
    let hideout_chest_events = [
        event(
            30,
            [
                (0, Long(60002)),
                (1, Int(9001)),
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(32, [(0, Long(60003)), (1, Int(378)), (2, Int(10))]),
        event(
            99,
            [
                (0, Long(70002)), // NOT spawned via NewLoot (98) or NewLootChest (392)
                (1, hideout_chest_guid.clone()),
                (3, IntArray(vec![60002, 60003])),
            ],
        ),
        event(26, [(0, Long(60002)), (2, backpack.clone())]),
        PhotonMessage::OperationRequest {
            op_code: 1,
            albion_code: 39,
            parameters: [
                (0, hideout_chest_guid),
                (2, backpack.clone()),
                (4, IntArray(vec![60003])),
            ]
            .into(),
        },
        event(
            28,
            [(0, IntArray(vec![60002, 60003])), (2, backpack)],
        ),
    ];

    for (idx, msg) in bank_events
        .iter()
        .chain(hideout_chest_events.iter())
        .enumerate()
    {
        let flags = tracker.process_message(msg, 2_000 + (idx as i64) * 50, &catalog, &db);
        assert!(
            !flags.loot_changed,
            "bank/hideout chest event {idx} must never count as loot"
        );
    }

    let session = tracker.build_live_session_payload(5_000);
    assert_eq!(session.estimated_silver, 0);
    assert_eq!(session.loot_bags, Default::default());
    assert_eq!(session.chests.total(), 0);
    assert!(session.recent_pickups.is_empty());
    assert!(session.highlighted_loot.is_empty());
}

#[test]
fn take_all_from_real_mob_bag_and_loot_chest_records_cleanly_without_duplicates() {
    use Protocol16Value::{Bool, Byte, ByteArray, Int, IntArray, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 1_000, &catalog, &db);

    let backpack = ByteArray(vec![1; 16]);
    tracker.process_message(
        &event(
            230,
            [(
                9,
                Protocol16Value::StringArray(vec!["eldrinsilver".into(), "Luna".into()]),
            )],
        ),
        1_001,
        &catalog,
        &db,
    );
    let mob_bag_guid = ByteArray(vec![2; 16]);
    let chest_guid = ByteArray(vec![3; 16]);

    // 1. Real mob NewLoot bag (container 80001) with "Coger todo" + duplicate Event 26 & Event 278 echoes
    let mob_take_all = [
        event(
            98,
            [(0, Long(80001)), (3, String("@MOB_MORGANA_BOSS".into()))],
        ),
        event(32, [(0, Long(80101)), (1, Int(366)), (2, Int(5))]), // T4_RUNE (5 * 120 = 600)
        event(32, [(0, Long(80102)), (1, Int(372)), (2, Int(2))]), // T5_SOUL (2 * 480 = 960)
        event(
            99,
            [
                (0, Long(80001)),
                (1, mob_bag_guid.clone()),
                (3, IntArray(vec![80101, 80102])),
            ],
        ),
        PhotonMessage::OperationRequest {
            op_code: 1,
            albion_code: 39,
            parameters: [
                (0, mob_bag_guid),
                (2, backpack.clone()),
                (4, IntArray(vec![80101, 80102])),
            ]
            .into(),
        },
        event(
            28,
            [(0, IntArray(vec![80101, 80102])), (2, backpack.clone())],
        ),
        // Duplicate Event 26 & Event 278 echoes must NOT double-count
        event(26, [(0, Long(80101)), (2, backpack.clone())]),
        event(
            278,
            [
                (1, String("@MOB_MORGANA_BOSS".into())),
                (2, String("eldrinsilver".into())),
                (3, Bool(false)),
                (4, Int(366)),
                (5, Int(5)),
            ],
        ),
    ];

    for (idx, msg) in mob_take_all.iter().enumerate() {
        tracker.process_message(msg, 2_000 + (idx as i64) * 50, &catalog, &db);
    }

    // 2. Real NewLootChest (container 80002, Gold) with "Coger todo" + duplicate echoes + later gear swap
    let chest_take_all = [
        event(
            392,
            [
                (0, Long(80002)),
                (3, String("SOLO_CHEST_LEGENDARY_GOLD".into())),
            ],
        ),
        event(393, [(0, Long(80002)), (1, Byte(7))]),
        event(
            30,
            [
                (0, Long(80201)),
                (1, Int(9001)), // T8_2H_CLEAVER_HELL (1_250_000)
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(
            99,
            [
                (0, Long(80002)),
                (1, chest_guid.clone()),
                (3, IntArray(vec![80201])),
            ],
        ),
        PhotonMessage::OperationRequest {
            op_code: 1,
            albion_code: 39,
            parameters: [
                (0, chest_guid),
                (2, backpack.clone()),
                (4, IntArray(vec![80201])),
            ]
            .into(),
        },
        // Re-issued NewEquipmentItem before destination InventoryState
        event(
            30,
            [
                (0, Long(80201)),
                (1, Int(9001)),
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(28, [(0, IntArray(vec![80201])), (2, backpack.clone())]),
        // Duplicate Event 26 & Event 278 echoes must NOT double-count
        event(26, [(0, Long(80201)), (2, backpack.clone())]),
        event(
            278,
            [
                (1, String("SOLO_CHEST_LEGENDARY_GOLD".into())),
                (2, String("eldrinsilver".into())),
                (3, Bool(false)),
                (4, Int(9001)),
                (5, Int(1)),
                (6, Byte(3)),
            ],
        ),
        // Unequipping own gear 5 seconds later must still be ignored
        event(
            30,
            [
                (0, Long(80999)),
                (1, Int(9001)),
                (2, Int(1)),
                (7, Byte(3)),
            ],
        ),
        event(26, [(0, Long(80999)), (2, backpack)]),
    ];

    for (idx, msg) in chest_take_all.iter().enumerate() {
        let ts = if idx >= 9 {
            10_000 + (idx as i64) * 50
        } else {
            4_000 + (idx as i64) * 50
        };
        tracker.process_message(msg, ts, &catalog, &db);
    }

    let session = tracker.build_live_session_payload(12_000);
    assert_eq!(session.loot_bags.bags_opened, 1);
    assert_eq!(session.loot_bags.items_count, 7); // 5 runes + 2 souls
    assert_eq!(session.loot_bags.runes, 5);
    assert_eq!(session.loot_bags.souls, 2);
    assert_eq!(session.chests.gold, 1);
    assert_eq!(session.recent_pickups.len(), 3);
    // 5*120 + 2*480 + 1_250_000 = 1_251_560
    assert_eq!(session.estimated_silver, 1_251_560);
    let party = tracker.build_combat_loot_update(12_000);
    assert_eq!(party.party_loot_feed.len(), 3);
    assert_eq!(party.party_members[0].player_name, "eldrinsilver");
    assert_eq!(
        party.party_members[0].estimated_silver,
        session.estimated_silver
    );
    assert_eq!(party.party_members[1].estimated_silver, 0);
    assert_eq!(party.party_total_loot_silver, session.estimated_silver);
    assert_eq!(session.recent_pickups[0].item_id, "T8_2H_CLEAVER_HELL");
    assert_eq!(session.recent_pickups[0].source, LootSource::Chest);
    assert_eq!(session.recent_pickups[0].chest_rarity, Some(ChestRarity::Gold));
}

#[test]
fn initial_hideout_login_displays_escondite_and_first_exit_updates_to_avalanche_ravine() {
    use Protocol16Value::{ByteArray, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let uuid = "a2389094-d08e-4e7a-b25b-485222ef1364";

    // Case A: Direct login inside Hideout where JoinResponse[8] is a bare UUID and a secondary
    // cluster-type key carries "HIDEOUT", followed by Hideout exit ChangeCluster (OpCode 41) -> "4314".
    let mut tracker_a = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let join_hideout_uuid = encode_albion_op_response(
        2,
        0,
        &[
            (0, Long(37439)),
            (2, String("eldrinsilver".into())),
            (8, String(uuid.into())),
            (54, ByteArray(vec![1; 16])),
            (71, String("HIDEOUT".into())),
        ],
    );
    tracker_a.process_message(
        &super::photon::decode_photon_message(&join_hideout_uuid).unwrap(),
        1_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker_a.build_live_session_payload(1_100).zone_name.as_deref(),
        Some("Escondite")
    );
    assert_eq!(
        tracker_a.build_combat_loot_update(1_100).zone_name.as_deref(),
        Some("Escondite")
    );

    // First exit from Hideout into Avalanche Ravine ("4314") via ChangeCluster (even if key 2 carries "BLACKZONE" / "HIDEOUT")
    let exit_hideout = encode_albion_op_response(
        41,
        0,
        &[
            (0, String("4314".into())),
            (2, String("BLACKZONE".into())),
        ],
    );
    tracker_a.process_message(
        &super::photon::decode_photon_message(&exit_hideout).unwrap(),
        2_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker_a.build_live_session_payload(2_100).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );
    assert_eq!(
        tracker_a.build_combat_loot_update(2_100).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );

    // Follow-up JoinResponse in Avalanche Ravine keeps "Avalanche Ravine".
    let join_avalanche = encode_albion_op_response(
        2,
        0,
        &[
            (0, Long(37440)),
            (2, String("eldrinsilver".into())),
            (8, String("4314".into())),
            (54, ByteArray(vec![1; 16])),
        ],
    );
    tracker_a.process_message(
        &super::photon::decode_photon_message(&join_avalanche).unwrap(),
        2_200,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker_a.build_live_session_payload(2_300).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );

    // Case B: Direct login inside Hideout with `@HIDEOUT@4314@<uuid>` in JoinResponse[8],
    // followed by direct JoinResponse[8] = "4314" on first exit (without ChangeCluster 41).
    let mut tracker_b = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let join_hideout_full = encode_albion_op_response(
        2,
        0,
        &[
            (0, Long(37439)),
            (2, String("eldrinsilver".into())),
            (8, String(format!("@HIDEOUT@4314@{uuid}"))),
            (54, ByteArray(vec![1; 16])),
        ],
    );
    tracker_b.process_message(
        &super::photon::decode_photon_message(&join_hideout_full).unwrap(),
        1_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker_b.build_live_session_payload(1_100).zone_name.as_deref(),
        Some("Escondite")
    );

    // Exiting `@HIDEOUT@4314@<uuid>` directly to `"4314"` via JoinResponse must NOT treat `"4314"`
    // as a same-instance followup and must immediately show "Avalanche Ravine".
    tracker_b.process_message(
        &super::photon::decode_photon_message(&join_avalanche).unwrap(),
        2_000,
        &catalog,
        &db,
    );
    assert_eq!(
        tracker_b.build_live_session_payload(2_100).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );
    assert_eq!(
        tracker_b.build_combat_loot_update(2_100).zone_name.as_deref(),
        Some("Avalanche Ravine")
    );
}

fn world_drop(name: &str, source: &str, item: Protocol16Value, qty: i32) -> PhotonMessage {
    use Protocol16Value::{Int, String};
    event(
        278,
        [
            (1, String(source.into())),
            (2, String(name.into())),
            (4, item),
            (5, Int(qty)),
            (6, Int(4)),
        ],
    )
}

#[tokio::test]
async fn world_boss_async_quotes_reconcile_every_member_and_feed_without_solo_leaks() {
    use Protocol16Value::{Int, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let server = AlbionServer::Americas;
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), server);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    let names: Vec<_> = (1..=13).map(|i| format!("Ally{i}")).collect();
    let mut roster = names.clone();
    roster.push("eldrinsilver".into());
    tracker.process_message(
        &event(230, [(0, Int(7)), (9, StringArray(roster))]),
        1,
        &catalog,
        &db,
    );
    let treasure = "T4_TREASURE_MINERAL_RELIC";
    let artifact = "T8_ARTEFACT_2H_CLEAVER_HELL";
    for name in &names {
        for item in [String(treasure.into()), Int(99999)] {
            tracker.process_message(&world_drop(name, "Boss", item, 2), 2, &catalog, &db);
        }
    }
    let late_catalog = ItemCatalog::with_item_indices(
        vec![],
        HashMap::from([(99999, artifact.into())]),
        CatalogSource::Live,
    );
    assert!(tracker.upgrade_unresolved_numeric_items(&late_catalog, &db, 3));
    let due = tracker.due_prices(4);
    assert_eq!(due.len(), 2);
    assert!(due.contains(&(artifact.into(), 1)));
    assert!(due.contains(&(treasure.into(), 1)));
    tracker.reschedule_pending_price(server, (treasure.into(), 1), 100);
    assert!(tracker.due_prices(99).is_empty());
    assert_eq!(tracker.due_prices(100), vec![(treasure.into(), 1)]);
    db.upsert_cached_prices(&[(treasure, 350), (artifact, 12_345)].map(|(id, price)| {
        PriceCacheEntry {
            server,
            item_id: id.into(),
            quality: 1,
            city: "Lymhurst".into(),
            sell_price_min: price,
            sell_price_min_date: "2026-12-27T18:45:00".into(),
            buy_price_max: 0,
            buy_price_max_date: Default::default(),
            fetched_at: chrono::Utc::now().timestamp(),
        }
    }))
    .unwrap();
    let tracker = std::sync::Mutex::new(tracker);
    let client = crate::api::aodp::AodpClient::new();
    assert!(super::refresh_loot_prices(&tracker, &db, &client).await);
    assert!(!super::refresh_loot_prices(&tracker, &db, &client).await);
    let mut tracker = tracker.into_inner().unwrap();
    let group = tracker.build_combat_loot_update(101);
    assert_eq!(
        group.party_total_loot_silver,
        group
            .party_members
            .iter()
            .map(|m| m.estimated_silver)
            .sum::<i64>()
    );
    assert_eq!(
        group.party_total_loot_silver,
        group
            .party_loot_feed
            .iter()
            .map(|e| e.total_price)
            .sum::<i64>()
    );
    assert_eq!(group.party_total_loot_silver, 13 * 2 * (350 + 12_345));
    assert!(group.party_members[..13]
        .iter()
        .all(|m| m.estimated_silver == 25_390));
    assert_eq!(tracker.build_live_session_payload(102).estimated_silver, 0);
    tracker.process_message(
        &event(
            230,
            [
                (0, Int(8)),
                (9, StringArray(vec!["eldrinsilver".into(), "Ally1".into()])),
            ],
        ),
        103,
        &catalog,
        &db,
    );
    let next = tracker.build_combat_loot_update(104);
    assert_eq!(next.party_total_loot_silver, group.party_total_loot_silver);
    assert_eq!(next.party_loot_feed, group.party_loot_feed);
}

#[test]
fn mid_party_silver_then_order_and_member_updates_do_not_admit_bystanders() {
    use Protocol16Value::{ByteArray, Int, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let stranger = world_drop("Stranger", "Boss", Int(366), 1);
    for msg in [
        local_join(),
        event(29, [(0, Int(77)), (1, String("Stranger".into()))]),
        event(238, []),
        stranger.clone(),
    ] {
        tracker.process_message(&msg, 1, &catalog, &db);
    }
    assert!(!tracker.is_in_party());
    tracker.process_message(&event(237, [(1, Int(10000))]), 2, &catalog, &db);
    assert!(!tracker.is_in_party());
    for name in ["Ally", "Moon", "Sun"] {
        tracker.process_message(&event(232, [(0, Int(42)), (2, String(name.into()))]), 2, &catalog, &db);
    }
    tracker.process_message(
        &event(
            233,
            [
                (0, Int(42)),
                (1, ByteArray([[1; 16], [2; 16]].concat())),
                (
                    2,
                    StringArray(vec![
                        "eldrinsilver".into(),
                        "Ally".into(),
                        "Stranger".into(),
                    ]),
                ),
            ],
        ),
        3,
        &catalog,
        &db,
    );
    for (code, id, name) in [(236, 42, "Moon"), (238, 42, "Sun"), (238, 43, "Stranger")] {
        tracker.process_message(
            &event(code, [(0, Int(id)), (2, String(name.into()))]),
            4,
            &catalog,
            &db,
        );
    }
    for name in ["Ally", "Moon", "Sun", "Stranger"] {
        tracker.process_message(&world_drop(name, "Boss", Int(366), 1), 5, &catalog, &db);
    }
    let group = tracker.build_combat_loot_update(6);
    assert_eq!(group.party_member_count, 4);
    assert_eq!(group.party_total_loot_silver, 360);
    assert_eq!(tracker.build_live_session_payload(6).estimated_silver, 1);
    assert_eq!(
        tracker.build_live_session_payload(6).loot_bags.bags_opened,
        0
    );
    tracker.process_message(&event(231, [(1, Int(42))]), 7, &catalog, &db);
    tracker.process_message(&stranger, 8, &catalog, &db);
    assert!(!tracker.is_in_party());
    assert_eq!(tracker.build_live_session_payload(9).estimated_silver, 1);
}

#[test]
fn lore_unlocks_never_reach_solo_or_group_loot_even_after_late_resolution() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let cold = ItemCatalog::with_item_indices(vec![], HashMap::new(), CatalogSource::Fallback);
    for initial in [&catalog, &cold] {
        let mut tracker =
            SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
        for msg in [
            local_join(),
            event(232, [(2, String("Scout".into()))]),
            world_drop(
                "eldrinsilver",
                "Boss",
                String("UNIQUE_UNLOCK_LORE_KEEPER_02".into()),
                1,
            ),
            world_drop("eldrinsilver", "Boss", Int(9004), 1),
            world_drop("Scout", "Boss", Int(9004), 1),
            world_drop("Scout", "Boss", Int(366), 1),
        ] {
            tracker.process_message(&msg, 1, initial, &db);
        }
        tracker.upgrade_unresolved_numeric_items(&catalog, &db, 2);
        let session = tracker.build_live_session_payload(3);
        assert!(session.recent_pickups.is_empty());
        assert!(session.highlighted_loot.is_empty());
        assert_eq!(session.loot_bags.items_count, 0);
        let group = tracker.build_combat_loot_update(3);
        assert_eq!(group.party_loot_feed.len(), 1);
        assert_eq!(group.party_loot_feed[0].item_id, "T4_RUNE");
        assert_eq!(
            group
                .party_members
                .iter()
                .map(|m| m.looted_items.len())
                .sum::<usize>(),
            1
        );
    }
}

#[test]
fn distinct_bag_bursts_count_once_and_trash_is_localized_without_price_requests() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    for msg in [
        local_join(),
        event(232, [(2, String("Scout".into()))]),
        event(237, [(1, Int(500))]),
        event(98, [(0, Int(999)), (3, String("Boss".into()))]),
        event(99, [(0, Int(999))]),
        event(99, [(0, Int(999))]),
        world_drop("eldrinsilver", "Boss", String("T3_TRASH".into()), 2),
        world_drop("eldrinsilver", "Wolf", String("T6_MOB_TRASH".into()), 1),
        world_drop("eldrinsilver", "Wolf", String("TRASH".into()), 1),
    ] {
        tracker.process_message(&msg, 1, &catalog, &db);
    }
    let session = tracker.build_live_session_payload(2);
    assert_eq!(session.loot_bags.bags_opened, 2);
    assert_eq!(session.loot_bags.items_count, 4);
    assert!(tracker.due_prices(3).is_empty());
    let group = tracker.build_combat_loot_update(3);
    for (i, label) in ["Basura", "Basura T6", "Basura T3"].iter().enumerate() {
        assert_eq!(session.recent_pickups[i].name_es, *label);
        assert_eq!(group.party_loot_feed[i].item_name, *label);
    }
}

#[test]
fn late_numeric_catalog_prices_evicted_local_stacks_once_and_counts_true_relics() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let cold = ItemCatalog::with_item_indices(vec![], HashMap::new(), CatalogSource::Fallback);
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &cold, &db);
    tracker.process_message(&event(232, [(2, String("Scout".into()))]), 1, &cold, &db);
    for ts in 2..302 {
        tracker.process_message(
            &world_drop("eldrinsilver", "Boss", Int(378), 2),
            ts,
            &cold,
            &db,
        );
    }
    assert!(tracker.due_prices(302).is_empty());
    assert!(tracker.upgrade_unresolved_numeric_items(&catalog, &db, 303));
    assert!(!tracker.upgrade_unresolved_numeric_items(&catalog, &db, 304));
    let solo = tracker.build_live_session_payload(304);
    assert_eq!(solo.loot_bags.relics, 600);
    assert_eq!(solo.estimated_silver, 600 * 2500);
    assert_eq!(
        tracker
            .build_combat_loot_update(304)
            .party_total_loot_silver,
        solo.estimated_silver
    );
    assert_eq!(classify_artifact_relic("T4_TREASURE_MINERAL_RELIC"), None);
}

#[test]
fn protocol18_int2array_equipment_event90_and_cold_catalog_weapon_upgrade() {
    use Protocol16Value::{Int, IntArray, String};
    let (catalog, db) = build_test_catalog_and_db();
    let cold = ItemCatalog::with_item_indices(vec![], HashMap::new(), CatalogSource::Fallback);
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut decoder = PhotonDecoder::new();

    // Protocol18 EventData (code=29 NewCharacter) with key 40 = tag 77 (Int2Array):
    // [9001, 0, 9003] encoded little-endian i16 values.
    let mut raw = vec![
        0xf3, 4, 29, 3,
        0, 11, 10, // key 0: Byte(10) object id
        1, 7, 6, b'E', b'l', b'd', b'r', b'i', b'n', // key 1: String("Eldrin")
        40, 77, 3, // key 40: tag 77 Int2Array, count 3
    ];
    raw.extend_from_slice(&9001i16.to_le_bytes());
    raw.extend_from_slice(&0i16.to_le_bytes());
    raw.extend_from_slice(&9003i16.to_le_bytes());
    let udp = wrap_reliable_udp(1, 1, &raw);
    let decoded = decoder.decode_udp_payload(5056, 51000, &udp, 100);
    assert_eq!(decoded.len(), 1);
    assert_eq!(
        decoded[0].parameters().get(&40),
        Some(&Protocol16Value::Array(vec![
            Protocol16Value::Int(9001),
            Protocol16Value::Int(0),
            Protocol16Value::Int(9003),
        ]))
    );

    // Cold catalog: weapon placeholder is stored internally, hidden from UI output until upgraded.
    tracker.set_local_player_hint(Some("Eldrin".into()));
    tracker.set_local_player_weapon_hint(Some("T8_2H_BOW_KEEPER".into()));
    tracker.process_message(&decoded[0], 100, &cold, &db);
    tracker.process_message(&event(232, [(2, String("Ally".into()))]), 101, &cold, &db);
    let before = tracker.build_combat_loot_update(102);
    let eldrin_before = before
        .party_members
        .iter()
        .find(|m| m.player_name == "Eldrin")
        .expect("Eldrin present");
    assert_eq!(eldrin_before.weapon_id.as_deref(), Some("T8_2H_BOW_KEEPER"));

    // Once catalog loads, placeholder ITEM_9001 upgrades immediately to T8_2H_CLEAVER_HELL.
    assert!(tracker.upgrade_unresolved_numeric_items(&catalog, &db, 103));
    let after_upgrade = tracker.build_combat_loot_update(104);
    let eldrin_after = after_upgrade
        .party_members
        .iter()
        .find(|m| m.player_name == "Eldrin")
        .expect("Eldrin present");
    assert_eq!(eldrin_after.weapon_id.as_deref(), Some("T8_2H_CLEAVER_HELL"));

    // Event 90 (CharacterEquipmentChanged) updates teammate weapon live.
    tracker.process_message(
        &event(29, [(0, Int(22)), (1, String("Ally".into()))]),
        105,
        &catalog,
        &db,
    );
    tracker.process_message(
        &event(90, [(0, Int(22)), (2, IntArray(vec![9003]))]),
        106,
        &catalog,
        &db,
    );
    let after_swap = tracker.build_combat_loot_update(107);
    let ally = after_swap
        .party_members
        .iter()
        .find(|m| m.player_name == "Ally")
        .expect("Ally present");
    assert_eq!(ally.weapon_id.as_deref(), Some("T8_2H_HOLYSTAFF_HELL"));
}

#[test]
fn party_direct_silver_pairs_local_notifications_and_keeps_each_fraction_separate() {
    use Protocol16Value::{Bool, Int, Long, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let coins = |name: &str, units| {
        event(278, [(2, String(name.into())), (3, Bool(true)), (5, Long(units))])
    };
    tracker.process_message(&local_join(), 0, &catalog, &db);
    tracker.process_message(&coins("eldrinsilver", 9_000), 1, &catalog, &db);
    for msg in [
        event(230, [(9, StringArray(vec!["eldrinsilver".into(), "Luna".into()]))]),
        event(62, [(0, Int(37439)), (3, Long(128_000)), (4, Int(5_000))]),
        coins("eldrinsilver", 123_000),
        coins("Luna", 7_000),
        coins("Luna", 15_000),
        coins("Luna", -50_000),
        coins("Stranger", 500_000),
        // PartySilverGained mirrors this same pickup.
        event(237, [(1, Int(123_000))]),
        world_drop("Luna", "Boss", Int(366), 2),
        world_drop("Luna", "Boss", Int(366), 0),
    ] {
        tracker.process_message(&msg, 100, &catalog, &db);
    }
    let live = tracker.build_combat_loot_update(500);
    assert_eq!(live.party_started_at_ms, Some(100));
    assert_eq!(live.party_members[0].direct_silver, 12);
    assert_eq!(live.party_members[1].direct_silver, 2);
    assert_eq!(live.party_total_loot_silver, 12 + 2 + 240);
    assert_eq!(live.party_loot_feed.len(), 1);
    assert_eq!(tracker.build_live_session_payload(500).estimated_silver, 13);
    tracker.reset_session(600);
    let reset = tracker.build_combat_loot_update(601);
    assert_eq!(reset.party_started_at_ms, Some(600));
    assert_eq!(reset.party_total_loot_silver, 0);
    assert!(reset.party_members.iter().all(|member| member.direct_silver == 0));
}

#[test]
fn party_departures_and_delayed_updates_cannot_revive_old_loot_or_rosters() {
    use Protocol16Value::{Int, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let roster = |party, names: &[&str]| {
        event(230, [(0, Int(party)), (9, StringArray(names.iter().map(|name| (*name).into()).collect()))])
    };
    let update = |code| event(code, [(0, Int(71)), (2, String("Luna".into()))]);
    for msg in [
        local_join(),
        roster(71, &["eldrinsilver", "Luna", "Sol", "Nova"]),
        world_drop("Luna", "Boss", Int(366), 5),
        world_drop("Sol", "Boss", Int(366), 1),
        event(234, [(0, Int(71)), (1, Protocol16Value::ByteArray(vec![2; 16])), (2, String("Luna".into()))]),
        update(238), update(235), update(236),
    ] {
        tracker.process_message(&msg, 10, &catalog, &db);
    }
    let live = tracker.build_combat_loot_update(100);
    assert_eq!(live.party_member_count, 3);
    assert_eq!(live.party_loot_feed.len(), 2);
    assert_eq!(live.party_total_loot_silver, 720);
    tracker.process_message(&roster(71, &["eldrinsilver", "Nova"]), 200, &catalog, &db);
    assert_eq!(tracker.build_combat_loot_update(201).party_loot_feed.len(), 2);
    tracker.process_message(&event(231, [(1, Int(71))]), 210, &catalog, &db);
    tracker.process_message(&update(238), 212, &catalog, &db);
    assert!(!tracker.is_in_party());
    tracker.process_message(&roster(72, &["eldrinsilver", "Luna"]), 300, &catalog, &db);
    let fresh = tracker.build_combat_loot_update(310);
    assert_eq!(fresh.party_started_at_ms, Some(10));
    assert_eq!(fresh.party_member_count, 2);
    assert_eq!(fresh.party_total_loot_silver, 720);
}

#[test]
fn party_sparse_health_and_equipment_columns_keep_their_slots() {
    use super::tracker::PartyRole;
    use Protocol16Value::{Array, Float, Int, IntArray, Null, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.set_local_player_weapon_hint(Some("T8_MAIN_MACE_HELL".into()));
    for msg in [
        local_join(),
        event(29, [(0, Int(4)), (1, String("Luna".into())), (40, Array(vec![Null, Int(9003)]))]),
        event(230, [(9, StringArray(vec!["eldrinsilver".into(), "Luna".into()]))]),
        event(7, [
            (0, Int(11)),
            (2, Array(vec![Float(f32::NAN), Int(-31), Int(110), Int(-22)])),
            (6, Array(vec![Int(37439), Int(4), Null, Int(37439)])),
        ]),
    ] {
        tracker.process_message(&msg, 100, &catalog, &db);
    }
    let party = tracker.build_combat_loot_update(100);
    assert_eq!(party.party_members[0].role, PartyRole::Tank);
    assert_eq!(party.party_members[0].damage, 22);
    assert_eq!(party.party_members[1].damage, 31);
    assert_eq!(party.party_members[1].healing, 0);
    assert_eq!(party.party_members[1].weapon_id, None);
    assert_eq!(tracker.build_live_session_payload(100).dps, 0);
    for (id, role) in [
        ("T7_2H_WILDSTAFF@1", PartyRole::Healer),
        ("T7_2H_DIVINESTAFF@4", PartyRole::Healer),
        ("T8_2H_ENIGMATICORB_MORGANA", PartyRole::Support),
        ("T6_2H_DUALMACE_AVALON@2", PartyRole::Support),
        ("T8_2H_TWINSCYTHE_HELL", PartyRole::Tank),
        ("T8_2H_CLEAVER_HELL", PartyRole::Dps),
    ] {
        let swap = event(90, [(0, Int(4)), (2, StringArray(vec![id.into()]))]);
        tracker.process_message(&swap, 110, &catalog, &db);
        assert_eq!(tracker.build_combat_loot_update(110).party_members[1].role, role, "{id}");
    }
    for (actor, index) in [(37439, 0), (4, 366)] {
        let swap = event(90, [(0, Int(actor)), (2, IntArray(vec![index]))]);
        tracker.process_message(&swap, 120, &catalog, &db);
    }
    let after = tracker.build_combat_loot_update(121);
    assert_eq!(after.party_members[0].weapon_id.as_deref(), Some("T8_MAIN_MACE_HELL"));
    assert!(after.party_members[1].weapon_id.is_none());
}

#[test]
fn cold_quality_and_large_quantities_survive_late_price_and_repeated_pickup() {
    use Protocol16Value::{Int, Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let cold = ItemCatalog::with_item_indices(vec![], HashMap::new(), CatalogSource::Fallback);
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let id = "T8_2H_CLEAVER_HELL";
    tracker.process_message(&local_join(), 0, &cold, &db);
    tracker.process_message(&event(232, [(2, String("Luna".into()))]), 1, &cold, &db);
    tracker.process_message(&world_drop("Luna", "Boss", Int(9001), 2), 2, &cold, &db);
    assert!(tracker.upgrade_unresolved_numeric_items(&catalog, &db, 3));
    let live = tracker.build_combat_loot_update(3);
    assert_eq!(live.party_loot_feed[0].item_id, id);
    assert_eq!(live.party_loot_feed[0].quality, 4);
    let drop = event(278, [(2, String("eldrinsilver".into())), (4, Int(366)), (5, Long(i64::MAX))]);
    for _ in 0..2 {
        tracker.process_message(&drop, 10, &catalog, &db);
    }
    assert_eq!(tracker.build_combat_loot_update(10).party_total_loot_silver, i64::MAX);
    assert_eq!(tracker.build_live_session_payload(10).estimated_silver, i64::MAX);
}

#[test]
fn setup_guide_requires_a_real_path_and_escapes_shell_syntax() {
    use crate::capture::source::build_permission_diagnostic_for_env as guide;
    let hint = |path| guide("linux", true, path, None, false).command_hint;
    assert!(hint("").is_none());
    assert!(hint("/bad\npath").is_none());
    let special = "/opt/my games/$HOME/\"quote\"/`id`/endurance";
    assert_eq!(
        hint(special).as_deref(),
        Some(r#"sudo setcap cap_net_raw,cap_net_admin=eip "/opt/my games/\$HOME/\"quote\"/\`id\`/endurance""#)
    );
    let appimage = guide("linux", true, "/tmp/.mount_X/usr/bin/custom-name", Some("/tmp/My Game.AppImage"), false);
    assert!(appimage.command_hint.unwrap().ends_with("\"squashfs-root/usr/bin/custom-name\""));
}

fn activate_zvz(tracker: &mut SessionTracker) {
    tracker.zvz.set_controls(super::zvz::ZvzControls {
        session_id: tracker.zvz.session_id.clone(), active: Some(true), ..Default::default()
    });
}

fn zvz_pickup(looter: &str, from: &str, item: &str) -> PhotonMessage {
    use Protocol16Value::{Int, String};
    event(278, [
        (1, String(from.into())), (2, String(looter.into())),
        (4, String(item.into())), (5, Int(2)),
    ])
}

#[test]
fn zvz_guild_and_alliance_across_parties_isolate_rats_and_late_rosters() {
    use super::zvz::{GuildContext, ZvzControls, ZvzScope};
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    activate_zvz(&mut tracker);
    tracker.zvz.configure(GuildContext {
        id: Some("guild-id".into()),
        name: Some("Snow".into()),
        alliance: Some("ICE".into()),
        ..Default::default()
    });
    let session_id = tracker.zvz.session_id.clone();
    for (id, name, guild, alliance) in [
        (3, "Scout", "sNoW", "ICE"),
        (4, "Ally", "East", "ice"),
        (5, "Rat", "Enemy", "ICED"),
    ] {
        tracker.process_message(&event(29, [
            (0, Int(id)), (1, String(name.into())), (8, String(guild.into())),
            (51, String(alliance.into())),
        ]), 1, &catalog, &db);
    }
    for name in ["Scout", "Ally", "Rat", "OFFICER", "Unknown"] {
        tracker.process_message(&zvz_pickup(name, "Morgana Boss", "T4_RUNE"), 2, &catalog, &db);
    }
    assert_eq!(tracker.zvz.snapshot().guild_loot.len(), 1);
    tracker.zvz.install_roster(&session_id, "guild-id", ["officer".into(), "rat".into()].into());
    let guild = tracker.zvz.snapshot();
    assert_eq!(guild.scope, ZvzScope::Guild);
    assert_eq!(guild.guild_loot.iter().map(|p| &*p.player_name).collect::<Vec<_>>(), ["Scout", "OFFICER"]);
    assert_eq!(guild.external_loot.len(), 3);
    assert!(!tracker.is_in_party());
    assert!(tracker.build_live_session_payload(10).recent_pickups.is_empty());
    tracker.zvz.set_controls(ZvzControls {
        session_id: session_id.clone(), scope: Some(ZvzScope::Alliance), ..Default::default()
    });
    let alliance = tracker.zvz.snapshot();
    assert_eq!(alliance.guild_loot.len(), 3);
    assert_eq!(alliance.external_loot.iter().map(|p| &*p.player_name).collect::<Vec<_>>(), ["Rat", "Unknown"]);
    tracker.process_message(&event(232, [(2, String("Rat".into()))]), 3, &catalog, &db);
    tracker.process_message(&zvz_pickup("Rat", "Castle Chest", "T4_RUNE"), 4, &catalog, &db);
    tracker.process_message(&event(231, []), 5, &catalog, &db);
    assert_eq!(tracker.zvz.snapshot().guild_loot.len(), 3);
    assert_eq!(tracker.zvz.snapshot().external_loot.len(), 3);
    tracker.reset_session(6);
    tracker.zvz.install_roster(&session_id, "guild-id", ["unknown".into()].into());
    assert!(!tracker.zvz.guild.roster.contains("unknown"));
    assert!(tracker.zvz.snapshot().guild_loot.is_empty());
    assert!(tracker.zvz.snapshot().external_loot.is_empty());
}

#[test]
fn zvz_uses_live_affiliation_without_gameinfo_and_never_admits_blank_guilds() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    activate_zvz(&mut tracker);
    tracker.process_message(&zvz_pickup("Stranger", "Castle Chest", "T4_RUNE"), 0, &catalog, &db);
    assert!(tracker.zvz.snapshot().guild_loot.is_empty());
    let mut join = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut join {
        parameters.insert(58, String("Snow".into()));
        parameters.insert(79, String("ICE".into()));
    }
    tracker.process_message(&join, 1, &catalog, &db);
    tracker.process_message(&event(29, [
        (0, Int(33)), (1, String("Carrier".into())), (8, String("SNOW".into())),
    ]), 2, &catalog, &db);
    tracker.process_message(&event(278, [(0, Int(33)), (1, String("Castle Chest".into())), (4, String("T4_RUNE".into()))]), 3, &catalog, &db);
    let snap = tracker.zvz.snapshot();
    assert_eq!(snap.guild_name.as_deref(), Some("Snow"));
    assert_eq!(snap.alliance_name.as_deref(), Some("ICE"));
    assert_eq!(snap.guild_loot[0].player_name, "Carrier");
    assert_eq!(snap.external_loot[0].player_name, "Stranger");
    tracker.set_server(AlbionServer::Asia);
    assert!(tracker.zvz.snapshot().guild_name.is_none());
    assert!(tracker.zvz.snapshot().external_loot.is_empty());
}

#[test]
fn zvz_combat_flags_are_automatic_15s_window_for_damage_healing_and_deaths() {
    use super::zvz::LootKind;
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    activate_zvz(&mut tracker);
    tracker.zvz.guild.roster.insert("scout".into());
    let loot = zvz_pickup("Scout", "Fallen", "T5_HEAD_PLATE_SET2");
    tracker.process_message(&event(29, [(0, Int(11)), (1, String("Fallen".into()))]), 0, &catalog, &db);

    // Passive self-regen (causer == target) must NOT open the combat window.
    tracker.process_message(&event(6, [(0, Int(11)), (2, Int(50)), (6, Int(11))]), 1, &catalog, &db);
    tracker.process_message(&loot, 2, &catalog, &db);

    // Active healing cast by another player (causer != target) DOES open the 15s combat window.
    tracker.process_message(&event(6, [(0, Int(11)), (2, Int(120)), (6, Int(12))]), 1_000, &catalog, &db);
    tracker.process_message(&loot, 2_000, &catalog, &db);

    // After >15s of combat silence (1_000 + 15_001 = 16_001), pickup is automatic post-fight loot (NOT flagged).
    tracker.process_message(&loot, 16_001, &catalog, &db);

    // Damage re-opens the 15s combat window: PvP gear flagged, mob/non-tradable bag excluded.
    tracker.process_message(&event(6, [(0, Int(11)), (2, Int(-50)), (6, Int(12))]), 20_000, &catalog, &db);
    tracker.process_message(&loot, 25_000, &catalog, &db);
    tracker.process_message(&zvz_pickup("Scout", "Morgana Boss", "T5_HEAD_PLATE_SET2"), 25_001, &catalog, &db);
    tracker.process_message(&zvz_pickup("Scout", "Fallen", "T4_SILVERBAG_NONTRADABLE"), 25_002, &catalog, &db);

    // After >15s of silence from last damage (20_000 + 15_001 = 35_001), pickup is NOT flagged.
    tracker.process_message(&loot, 35_001, &catalog, &db);

    // Death event re-opens the 15s window (flagged at +10s, expires cleanly at +15_001ms).
    tracker.process_message(&event(164, [(2, String("Fallen".into()))]), 40_000, &catalog, &db);
    tracker.process_message(&loot, 50_000, &catalog, &db);
    tracker.process_message(&loot, 55_001, &catalog, &db);

    let entries = tracker.zvz.snapshot().guild_loot;
    assert_eq!(
        entries.iter().map(|p| p.looted_in_combat).collect::<Vec<_>>(),
        [false, true, false, true, false, false, false, true, false]
    );
    assert_eq!(entries[0].source, LootKind::Pvp);
    assert_eq!(entries[4].source, LootKind::Objective);
    assert_eq!(entries[5].source, LootKind::Nontradable);
    assert_eq!(entries[5].item.nontradable_silver, 20_000);
    assert_eq!(entries[5].item.estimated_unit_value, 0);
}

#[test]
fn zvz_chest_bursts_combine_with_explicit_open_and_manual_corrections() {
    use super::zvz::{LootKind, ZvzControls};
    use Protocol16Value::Int;
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    activate_zvz(&mut tracker);
    tracker.zvz.guild.roster.insert("carrier".into());
    for (ts, id) in [(0, "T4_SKILLBOOK_NONTRADABLE"), (50, "T4_RUNE"), (100, "T5_TRASH")] {
        tracker.process_message(&zvz_pickup("Carrier", "CASTLE_CHEST", id), ts, &catalog, &db);
    }
    assert_eq!(tracker.zvz.snapshot().objectives, 1);
    for id in [42, 42, 43] {
        tracker.process_message(&event(394, [(0, Int(id))]), 200, &catalog, &db);
    }
    let snap = tracker.zvz.snapshot();
    assert_eq!(snap.objectives, 2);
    assert_eq!(snap.guild_loot.len(), 2);
    assert_eq!(snap.guild_loot[0].source, LootKind::Nontradable);
    assert_eq!(snap.guild_loot[1].source, LootKind::Chest);
    tracker.zvz.set_controls(ZvzControls {
        session_id: snap.session_id, objective_delta: Some(1), anti_trash: Some(false), ..Default::default()
    });
    assert_eq!(tracker.zvz.snapshot().objectives, 3);
    assert_eq!(tracker.zvz.snapshot().guild_loot.len(), 3);
}

#[test]
fn zvz_numeric_pickups_wait_for_gear_identity_and_keep_the_original_phase() {
    use super::zvz::LootKind;
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let cold = ItemCatalog::with_item_indices(vec![], HashMap::new(), CatalogSource::Fallback);
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    tracker.zvz.guild.roster.insert("carrier".into());
    tracker.process_message(&event(164, [(2, String("Fallen".into()))]), 1, &cold, &db);
    for id in [3529, 378, 9004] {
        tracker.process_message(&world_drop("Carrier", "Fallen", Int(id), 1), 2, &cold, &db);
    }
    let before = tracker.zvz.snapshot();
    assert_eq!(before.guild_loot.len(), 3);
    assert!(before.guild_loot.iter().all(|p| !p.looted_in_combat));
    assert!(tracker.upgrade_unresolved_numeric_items(&catalog, &db, 60_000));
    let after = tracker.zvz.snapshot();
    assert_eq!(after.guild_loot.len(), 2);
    assert_eq!(after.guild_loot[0].source, LootKind::Pvp);
    assert!(after.guild_loot[0].looted_in_combat);
    assert!(!after.guild_loot[1].looted_in_combat);
}

#[test]
fn zvz_character_switch_drops_affiliations_and_rejects_late_officer_controls() {
    use super::zvz::{ZvzControls, ZvzScope};
    use Protocol16Value::String;
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    activate_zvz(&mut tracker);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    tracker.zvz.local_affiliation(Some("West"), Some("W"));
    tracker.zvz.guild.roster.insert("carrier".into());
    tracker.process_message(&zvz_pickup("Carrier", "Castle Chest", "T4_RUNE"), 2, &catalog, &db);
    let old = tracker.zvz.snapshot();
    assert_eq!(old.guild_loot.len(), 1);
    let mut join = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut join {
        parameters.insert(2, String("Nix".into()));
        parameters.insert(58, String("East".into()));
    }
    // Detecting Nix pauses capture; adopting starts a fresh isolated session for Nix.
    tracker.process_message(&join, 3, &catalog, &db);
    assert!(tracker.is_profile_mismatched());
    tracker.adopt_detected_session(&db, 4);
    tracker.process_message(&join, 5, &catalog, &db);
    tracker.zvz.set_controls(ZvzControls {
        session_id: old.session_id.clone(), scope: Some(ZvzScope::Alliance),
        objective_delta: Some(5), ..Default::default()
    });
    tracker.process_message(&zvz_pickup("Carrier", "Boss", "T4_RUNE"), 6, &catalog, &db);
    let current = tracker.zvz.snapshot();
    assert_ne!(old.session_id, current.session_id);
    assert_eq!(current.guild_name.as_deref(), Some("East"));
    assert_eq!(current.alliance_name, None);
    assert_eq!(current.scope, ZvzScope::Guild);
    assert_eq!(current.objectives, 0);
    assert!(current.guild_loot.is_empty());
    assert!(current.external_loot.is_empty());
}

#[test]
fn zvz_inventory_and_world_echo_recover_the_corpse_once_in_either_order() {
    use super::zvz::LootKind;
    use Protocol16Value::{ByteArray, Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    for inventory_first in [true, false] {
        let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
        tracker.process_message(&local_join(), 0, &catalog, &db);
        tracker.zvz.local_affiliation(Some("West"), None);
        for msg in [
            event(164, [(2, String("Fallen".into()))]),
            event(98, [(0, Int(44))]),
            event(99, [(0, Int(44)), (3, ByteArray(vec![1]))]),
            event(30, [(0, Int(1)), (1, Int(3529)), (7, Int(4))]),
        ] {
            tracker.process_message(&msg, 1, &catalog, &db);
        }
        let inventory = event(26, [(0, Int(1))]);
        let world = world_drop("eldrinsilver", "Fallen", Int(3529), 1);
        let (first, last) = if inventory_first { (inventory, world) } else { (world, inventory) };
        tracker.process_message(&first, 14_900, &catalog, &db);
        if inventory_first {
            assert!(tracker.zvz.snapshot().guild_loot.is_empty());
        }
        // Second message arriving after the 15s window still keeps the original pickup timestamp's combat flag.
        tracker.process_message(&last, 15_100, &catalog, &db);
        let loot = tracker.zvz.snapshot().guild_loot;
        assert_eq!(loot.len(), 1);
        assert_eq!(loot[0].source, LootKind::Pvp);
        assert_eq!(loot[0].looted_from.as_deref(), Some("Fallen"));
        assert!(loot[0].looted_in_combat);
        assert_eq!(tracker.build_live_session_payload(15_101).recent_pickups.len(), 1);
    }
}

#[test]
fn zvz_full_guild_and_other_allied_parties_survive_scope_round_trip_without_capping() {
    use super::zvz::{GuildContext, ZvzControls, ZvzScope};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    activate_zvz(&mut tracker);
    tracker.zvz.configure(GuildContext {
        name: Some("Snow".into()),
        alliance: Some("West".into()),
        roster: (0..300).map(|id| format!("guild{id}")).collect(),
        ..Default::default()
    });
    let session_id = tracker.zvz.session_id.clone();
    for id in 0..300 {
        tracker.process_message(&zvz_pickup(&format!("Guild{id}"), "Chest", "T4_RUNE"), id, &catalog, &db);
    }
    for id in 0..75 {
        let name = format!("Ally{id}");
        tracker.zvz.observe(&name, Some("River"), Some("WEST"));
        tracker.process_message(&zvz_pickup(&name, "Chest", "T4_RUNE"), id + 300, &catalog, &db);
    }
    tracker.process_message(&zvz_pickup("Rat", "Chest", "T4_RUNE"), 376, &catalog, &db);
    for (scope, guild, external, allies_expected) in [
        (ZvzScope::Guild, 300, 76, 0),
        (ZvzScope::Alliance, 375, 1, 75),
        (ZvzScope::Guild, 300, 76, 0),
    ] {
        tracker.zvz.set_controls(ZvzControls {
            session_id: session_id.clone(), scope: Some(scope), ..Default::default()
        });
        let snap = tracker.zvz.snapshot();
        assert_eq!((snap.guild_loot.len(), snap.external_loot.len()), (guild, external));
        assert_eq!(snap.guild_loot.iter().filter(|e| e.is_ally).count(), allies_expected);
        assert_eq!(snap.guild_loot.iter().filter(|e| !e.is_ally).count(), 300);
        assert_eq!(snap.objectives, 1);
        assert!(snap.guild_loot.iter().all(|e| e.player_name != "Rat"));
    }
    assert!(tracker.build_combat_loot_update(377).party_members.is_empty());
    assert!(tracker.build_live_session_payload(377).recent_pickups.is_empty());
}

#[test]
fn heals_follow_the_caster_and_damage_follows_the_target_across_clusters() {
    use Protocol16Value::{Int, IntArray, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    let character = |id, name: &str| event(29, [(0, Int(id)), (1, String(name.into()))]);
    let change = encode_albion_op_response(41, 0, &[(0, String("4314".into()))]);
    for msg in [
        local_join(),
        event(232, [(2, String("Tank".into()))]),
        event(232, [(2, String("Healer".into()))]),
        character(10, "Tank"), character(11, "Healer"),
        event(6, [(0, Int(10)), (2, Int(700)), (6, Int(11))]),
        event(6, [(0, Int(10)), (2, Int(-500)), (6, Int(99))]),
        super::photon::decode_photon_message(&change).unwrap(),
        character(21, "Healer"), local_join(), character(20, "Tank"),
        event(7, [
            (0, IntArray(vec![20, 20, 20, 20])),
            (2, IntArray(vec![300, -900, 50, 200])),
            (6, IntArray(vec![21, 99, 11, 0])),
        ]),
        event(6, [(0, Int(37439)), (2, Int(-125))]),
    ] {
        tracker.process_message(&msg, 100, &catalog, &db);
    }
    let party = tracker.build_combat_loot_update(200);
    let member = |name| party.party_members.iter().find(|m| m.player_name == name).unwrap();
    assert_eq!(member("Healer").healing, 1000);
    assert_eq!(member("Tank").healing, 0);
    assert_eq!(member("Tank").damage_taken, 1400);
    assert_eq!(member("eldrinsilver").damage_taken, 125);
    assert_eq!(tracker.build_live_session_payload(200).damage_taken, 125);
}

#[test]
fn departed_member_keeps_activity_without_local_fame_until_reset() {
    use Protocol16Value::{Long, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    for msg in [
        local_join(),
        event(232, [(2, String("FZE".into()))]),
        world_drop("FZE", "Boss", Long(366), 1),
        event(82, [(2, Long(100_000))]),
        event(234, [(2, String("FZE".into()))]),
    ] {
        tracker.process_message(&msg, 10, &catalog, &db);
    }
    let snapshot = tracker.build_combat_loot_update(11);
    assert!(snapshot.party_members.iter().any(|m|
        m.departed && m.player_name == "FZE" && m.estimated_fame == 0 && m.fame.is_none()
    ));
    tracker.reset_session(12);
    assert!(tracker.build_combat_loot_update(13).party_members.is_empty());
}

#[test]
fn departed_loot_survives_repricing_disband_and_rejoin_until_reset() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let joined = event(232, [(2, String("FZE".into()))]);
    let left = event(234, [(2, String("FZE".into()))]);
    for msg in [local_join(), joined.clone(), world_drop("FZE", "Boss", Int(601), 2)] {
        tracker.process_message(&msg, 10, &catalog, &db);
    }
    let key = tracker.due_prices(10).pop().unwrap();
    tracker.process_message(&left, 11, &catalog, &db);
    assert!(tracker.apply_price(AlbionServer::Americas, key, 1_000_000));
    tracker.process_message(&joined, 12, &catalog, &db);
    assert_eq!(tracker.build_combat_loot_update(12).party_total_loot_silver, 2_000_000);
    tracker.process_message(&left, 13, &catalog, &db);
    let snapshot = tracker.build_combat_loot_update(13);
    assert_eq!(snapshot.party_total_loot_silver, 2_000_000);
    assert_eq!(snapshot.party_member_count, 0);
    assert!(snapshot.party_members[0].departed);
    assert_eq!(snapshot.party_members[0].player_name, "FZE");
    assert_eq!(snapshot.party_members[0].looted_items[0].quantity, 2);
    tracker.reset_session(14);
    assert!(tracker.build_combat_loot_update(14).party_members.is_empty());
}

#[test]
fn confirmed_green_chest_counts_once_for_solo_and_zvz_before_and_after_bursts() {
    use Protocol16Value::Int;
    let (catalog, db) = build_test_catalog_and_db();
    for before in [true, false] {
        let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
        activate_zvz(&mut tracker);
        let loot = zvz_pickup("Carrier", "TREASURE_CHEST", "T4_RUNE");
        tracker.zvz.guild.roster.insert("carrier".into());
        if before {
            tracker.process_message(&loot, 10, &catalog, &db);
        }
        let revision = tracker.zvz.snapshot().revision;
        tracker.process_message(&event(393, [(0, Int(42)), (1, Int(7))]), 20, &catalog, &db);
        if !before {
            assert_ne!(tracker.zvz.snapshot().revision, revision);
            tracker.process_message(&loot, 30, &catalog, &db);
        }
        tracker.process_message(&event(394, [(0, Int(42))]), 40, &catalog, &db);
        assert_eq!(tracker.build_live_session_payload(50).chests.green, 1);
        assert_eq!(tracker.zvz.snapshot().chests_opened, 1);
    }
}

#[test]
fn offline_loot_names_cover_mount_aliases_tomes_and_journals() {
    let cold = ItemCatalog::with_item_indices(vec![], HashMap::new(), CatalogSource::Fallback);
    for id in ["T5_MOUNT_COUGAR_KEEPER", "T5_MOUNT_COUGAR_KEEPER@1"] {
        assert_eq!(cold.resolve_display_names(id), ("Swiftclaw".into(), "Garrapresta".into()));
    }
    assert_eq!(cold.resolve_display_names("T6_MOUNT_DIREWOLF").1, "Huargo");
    assert_eq!(cold.resolve_display_names("T4_SKILLBOOK_STANDARD").1, "Tomo de conocimiento del iniciado");
    assert_eq!(cold.resolve_display_names("T5_JOURNAL_WARRIOR_FULL").1, "Diario del herrero experto (lleno)");
    assert_eq!(cold.resolve_display_names("OvergivenTomeMeta").1, "Tomo");
}

#[test]
fn live_prices_wait_for_a_burst_and_flush_at_forty_distinct_ids() {
    use Protocol16Value::String;
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Europe);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    let pickup = |i| world_drop("eldrinsilver", "Boss", String(format!("T6_BAG_{i}")), 1);
    for (time, id) in [(100, 1), (250, 2), (350, 1), (690, 3)] {
        tracker.process_message(&pickup(id), time, &catalog, &db);
        assert_eq!(tracker.price_batch_delay_ms(time), 800 - time);
    }
    assert_eq!(tracker.price_batch_delay_ms(800), 0);
    assert_eq!(tracker.due_prices(800).len(), 3);
    for i in 0..39 {
        tracker.process_message(&pickup(100 + i), 900, &catalog, &db);
    }
    assert_eq!(tracker.price_batch_delay_ms(900), 700);
    tracker.process_message(&pickup(139), 901, &catalog, &db);
    assert_eq!(tracker.price_batch_delay_ms(901), 0);
    assert_eq!(tracker.due_prices(901).len(), 40);
    assert!(tracker.due_prices(902).is_empty());
}

#[test]
fn lobby_probes_and_failed_joins_do_not_bind_the_next_world_login() {
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut failed = local_join();
    if let PhotonMessage::OperationResponse { return_code, .. } = &mut failed {
        *return_code = -1;
    }
    for server in [AlbionServer::Europe, AlbionServer::Asia] {
        assert!(!tracker.accept_region(Some(server), std::slice::from_ref(&failed)));
        assert!(!tracker.accept_region(Some(server), &[event(29, [(0, Protocol16Value::Int(1))])]));
        assert!(!tracker.is_profile_mismatched());
    }
    assert!(tracker.accept_region(None, &[local_join()]));
    tracker.process_message(&local_join(), 10, &catalog, &db);
    assert!(!tracker.is_profile_mismatched());
    assert!(tracker.accept_region(Some(AlbionServer::Europe), &[local_join()]));
    tracker.process_message(&local_join(), 11, &catalog, &db);
    assert!(tracker.is_profile_mismatched());
    assert!(!tracker.accept_region(Some(AlbionServer::Americas), &[]));
    assert!(tracker.is_profile_mismatched());
}

#[test]
fn mob_loot_stays_personal_even_when_anonymous_inventory_arrives_first() {
    use Protocol16Value::{ByteArray, Int};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    tracker.zvz.local_affiliation(Some("West"), None);
    for msg in [
        event(98, [(0, Int(44))]),
        event(99, [(0, Int(44)), (3, ByteArray(vec![1]))]),
        event(32, [(0, Int(1)), (1, Int(366))]),
        event(26, [(0, Int(1))]),
        world_drop("eldrinsilver", "@MOB_MORGANA_BOSS", Int(366), 1),
        zvz_pickup("Guest", "@mob_test", "T4_RUNE"),
        zvz_pickup("Guest", "Mob", "T4_RUNE"),
        zvz_pickup("Guest", "", "T4_RUNE"),
        zvz_pickup("eldrinsilver", "@MOB_KEEPER", "T4_SKILLBOOK_NONTRADABLE"),
    ] {
        tracker.process_message(&msg, 10, &catalog, &db);
    }
    let snapshot = tracker.zvz.snapshot();
    assert!(snapshot.guild_loot.is_empty() && snapshot.external_loot.is_empty());
    let session = tracker.build_live_session_payload(11);
    assert_eq!(session.recent_pickups.len(), 2);
    assert_eq!(session.recent_pickups[0].item_id, "T4_SKILLBOOK_NONTRADABLE");
    assert_eq!(session.recent_pickups[0].estimated_silver, 0);
}

#[test]
fn local_resources_outlive_recent_feed_and_keep_enchantment_and_tier() {
    use Protocol16Value::{Int, String};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let mut join = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut join {
        parameters.insert(8, String("@MISTS@T5@instance".into()));
    }
    tracker.process_message(&join, 0, &catalog, &db);
    for i in 1..=205 {
        let item = if i == 1 { "T7_FISH_FRESHWATER_FOREST_RARE" } else { "T6_ROCK@3" };
        let harvest = event(61, [(0, Int(37439)), (4, String(item.into())), (5, Int(2)), (6, Int(1))]);
        tracker.process_message(&harvest, i, &catalog, &db);
    }
    let session = tracker.build_live_session_payload(206);
    assert_eq!(session.zone_tier, Some(5));
    assert_eq!(session.recent_pickups.len(), 200);
    assert_eq!(session.resources.len(), 2);
    assert_eq!(session.resources[0].item_id, "T6_ROCK_LEVEL3@3");
    assert_eq!(session.resources[0].quantity, 612);
    assert_eq!(session.resources[1].quantity, 3);
    tracker.reset_session(207);
    assert!(tracker.build_live_session_payload(208).resources.is_empty());
}

#[test]
fn wallet_labels_each_drop_once_in_either_order_and_separates_withholding() {
    use Protocol16Value::{Int, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let money = |v: i64| event(81, [(0, Int(37439)), (1, Long(v * 10_000_i64))]);
    let op = |code, result| PhotonMessage::OperationResponse {
        op_code: 1, albion_code: code, return_code: result, debug_message: None, parameters: Default::default(),
    };
    let mut join = local_join();
    if let PhotonMessage::OperationResponse { parameters, .. } = &mut join {
        parameters.insert(33, Long(10_000_000));
    }
    for (i, msg) in [
        join, event(66, [(0, Int(37439)), (4, Int(2))]), money(990), money(990),
        money(970), op(83, 0), event(179, [(0, Int(5))]), money(940),
        op(79, 0), money(900), money(850), event(66, [(0, Int(37439)), (4, Int(1))]),
        op(83, -1), event(81, [(0, Int(42)), (1, Long(0))]), money(790),
        event(62, [(0, Int(37439)), (1, Long(777)), (2, Int(40)), (3, Long(1_000_000)), (5, Long(100_000))]),
        event(62, [(0, Int(37439)), (1, Long(777)), (2, Int(40)), (3, Long(1_000_000)), (5, Long(100_000))]),
        money(880),
    ].into_iter().enumerate() {
        tracker.process_message(&msg, i as i64, &catalog, &db);
    }
    let session = tracker.build_live_session_payload(20);
    assert_eq!(session.estimated_silver, 90);
    let s = session.silver_spent;
    assert_eq!((s.repairs, s.purchases, s.trades, s.taxes, s.other, s.withheld), (10, 20, 30, 100, 60, 10));
    tracker.reset_session(21);
    tracker.process_message(&money(870), 22, &catalog, &db);
    assert_eq!(tracker.build_live_session_payload(23).silver_spent.other, 10);
}

#[test]
fn sale_fee_requires_a_successful_sale_and_matched_quote_and_credit() {
    use Protocol16Value::{Int, Long, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let money = |v: i64| event(81, [(0, Int(37439)), (1, Long(v * 10_000))]);
    let orders = PhotonMessage::OperationResponse {
        op_code: 1, albion_code: 82, return_code: 0, debug_message: None,
        parameters: [(0, StringArray(vec![r#"{"Id":42,"UnitPriceSilver":1000000}"#.into()]))].into(),
    };
    let request = PhotonMessage::OperationRequest {
        op_code: 1, albion_code: 315, parameters: [(1, Long(42)), (4, Int(2))].into(),
    };
    let sale = |return_code| PhotonMessage::OperationResponse {
        op_code: 1, albion_code: 315, return_code, debug_message: None, parameters: Default::default(),
    };
    for credit_first in [true, false] {
        let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
        let (first, last) = if credit_first { (money(1192), sale(0)) } else { (sale(0), money(1192)) };
        for msg in [
            local_join(), money(1000), orders.clone(), request.clone(), first, last, money(1192),
            request.clone(), sale(-1), money(1384),
        ] {
            tracker.process_message(&msg, 100, &catalog, &db);
        }
        let spent = tracker.build_live_session_payload(200).silver_spent;
        assert_eq!(spent.taxes, 8);
        assert_eq!(spent.other, 0);
    }
}

#[test]
fn only_a_finished_outgoing_trade_labels_the_matching_balance_drop() {
    use Protocol16Value::{Int, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    let money = |v: i64| event(81, [(0, Int(37439)), (1, Long(v * 10_000))]);
    let offer = |id, given: i64, received: i64| {
        event(178, [(0, Int(id)), (2, Long(given * 10_000)), (4, Long(received * 10_000))])
    };
    for msg in [
        local_join(), money(1000),
        offer(1, 0, 100), event(179, [(0, Int(1))]), money(1100), money(1080),
        offer(2, 100, 0), offer(2, 50, 0), event(179, [(0, Int(2))]),
        money(1070), money(1020),
        offer(3, 70, 0), money(950),
    ] {
        tracker.process_message(&msg, 100, &catalog, &db);
    }
    let spent = tracker.build_live_session_payload(200).silver_spent;
    assert_eq!(spent.trades, 50);
    assert_eq!(spent.other, 100);
}

#[test]
fn party_rates_stop_at_last_hit_and_shared_silver_pairs_in_any_order() {
    use Protocol16Value::{Bool, Int, Long, String, StringArray};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    let joined = event(230, [(9, StringArray(vec!["eldrinsilver".into(), "Luna".into()]))]);
    tracker.process_message(&joined, 10, &catalog, &db);
    let hit = event(6, [(0, Int(300)), (2, Int(-200)), (6, Int(37439))]);
    for time in [10_000, 12_000] {
        tracker.process_message(&hit, time, &catalog, &db);
    }
    for msg in [
        event(237, [(1, Long(30_000))]),
        event(237, [(1, Long(30_000))]),
        event(278, [(2, String("eldrinsilver".into())), (3, Bool(true)), (5, Long(30_000))]),
        event(62, [(0, Int(37439)), (3, Long(30_000))]),
    ] {
        tracker.process_message(&msg, 20_000, &catalog, &db);
    }
    let solo = tracker.build_live_session_payload(60_000);
    let party = tracker.build_combat_loot_update(60_000);
    assert_eq!(party.combat_elapsed_ms, 2_000);
    assert_eq!((solo.damage_dealt, solo.dps), (400, 200));
    assert_eq!((solo.estimated_silver, party.party_total_loot_silver), (6, 6));
    tracker.reset_session(70_000);
    assert_eq!(tracker.build_combat_loot_update(71_000).combat_elapsed_ms, 0);
}

#[test]
fn live_feed_keeps_overlap_and_all_pickups_for_audit() {
    use Protocol16Value::{Int, Long};
    let (catalog, db) = build_test_catalog_and_db();
    let mut tracker = SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
    tracker.process_message(&local_join(), 0, &catalog, &db);
    let take = event(62, [(0, Int(37439)), (3, Long(10_000))]);
    tracker.process_message(&take, 1, &catalog, &db);
    tracker.process_message(&event(232, [(2, Protocol16Value::String("Scout".into()))]), 1, &catalog, &db);
    tracker.process_message(&event(237, [(1, Int(10_000))]), 2, &catalog, &db);
    assert_eq!(tracker.build_live_session_payload(2).estimated_silver, 1);
    assert_eq!(tracker.build_combat_loot_update(2).party_total_loot_silver, 1);
    let drop = world_drop("eldrinsilver", "Boss", Int(366), 1);
    tracker.process_message(&drop, 3, &catalog, &db);
    let first = tracker.take_combat_update(4);
    for i in 1..=160 {
        tracker.process_message(&drop, i * 2_000, &catalog, &db);
    }
    let burst = tracker.take_combat_update(330_000);
    assert_eq!(burst.party_loot_feed.len(), 161);
    assert_eq!(burst.party_loot_feed.last(), first.party_loot_feed.first());
    assert_eq!(tracker.take_combat_update(340_000).party_loot_feed.len(), 150);
    assert_eq!(tracker.combat_loot_snapshot(340_000, usize::MAX).party_loot_feed.len(), 161);
}

#[test]
fn combat_stress() {
    use super::tracker::PartyRole::*;
    use std::time::Instant;
    use Protocol16Value::{Bool, Int, Long, String, StringArray};

    for size in [14, 80] {
        let (catalog, db) = build_test_catalog_and_db();
        let mut tracker =
            SessionTracker::new(PhotonEventsConfig::default(), AlbionServer::Americas);
        let mut names = vec!["eldrinsilver".to_owned()];
        names.extend((1..size).map(|i| format!("Player{i:02}")));
        tracker.process_message(&local_join(), 0, &catalog, &db);
        tracker.process_message(
            &event(230, [(9, StringArray(names.clone()))]),
            1,
            &catalog,
            &db,
        );
        let mut events = Vec::with_capacity(10_000);
        for i in 0..1000 {
            let index = 1 + i % (size - 1);
            let name = &names[index];
            let actor = Int(100 + index as i32);
            let hit = event(6, [(0, Int(999)), (2, Int(-100)), (6, actor.clone())]);
            let drop = world_drop(name, "Boss", Int(366), 1);
            events.extend([
                event(29, [(0, actor.clone()), (1, String(name.clone()))]),
                hit.clone(),
                hit,
                event(6, [(0, Int(37439)), (2, Int(50)), (6, actor.clone())]),
                event(6, [(0, actor), (2, Int(-25)), (6, Int(999))]),
                drop.clone(),
                drop,
                event(
                    278,
                    [
                        (2, String(name.clone())),
                        (3, Bool(true)),
                        (5, Long(30_000)),
                    ],
                ),
                event(234, [(2, String(name.clone()))]),
                event(232, [(2, String(name.clone()))]),
            ]);
        }

        let (mut ingest, mut snapshot, mut peak, mut bytes) = (0., 0., 0_f64, 0);
        for (tick, batch) in events.chunks_exact(500).enumerate() {
            let now = 250 * (tick as i64 + 1);
            let start = Instant::now();
            for msg in batch {
                tracker.process_message(msg, now, &catalog, &db);
            }
            ingest += start.elapsed().as_secs_f64() * 1000.;
            let start = Instant::now();
            let live = tracker.take_combat_update(now);
            let payload = serde_json::to_vec(&live).unwrap();
            let ms = start.elapsed().as_secs_f64() * 1000.;
            snapshot += ms;
            peak = peak.max(ms);
            bytes = bytes.max(payload.len());
            assert!(live.party_loot_feed.len() <= 150);
            assert_eq!(live.party_member_count, size);
            assert_eq!(live.party_total_loot_silver, (tick as i64 + 1) * 50 * 243);
        }
        println!("{size} players: ingest {ingest:.2} ms, snapshot {:.2} ms avg {peak:.2} ms max, {} bytes max", snapshot / 20., bytes);
        let audit = tracker.combat_loot_snapshot(5000, usize::MAX);
        let members = &audit.party_members;
        assert_eq!(audit.party_loot_feed.len(), 2000);
        assert_eq!(
            audit
                .party_loot_feed
                .iter()
                .map(|d| &d.id)
                .collect::<std::collections::HashSet<_>>()
                .len(),
            2000
        );
        let roles = [Tank, Healer, Support, Dps, Unknown];
        assert_eq!(
            roles
                .iter()
                .map(|role| members
                    .iter()
                    .filter(|m| !m.departed && m.role == *role)
                    .count())
                .sum::<usize>(),
            size
        );
        // All counters are integers. Recompute the table independently of the KPI.
        let mut footer = 0;
        for m in members {
            assert!([
                m.damage,
                m.healing,
                m.damage_taken,
                m.direct_silver,
                m.estimated_silver,
                m.fame.unwrap_or_default(),
                m.estimated_fame
            ]
            .iter()
            .all(|&v| v >= 0));
            let mut value = m.direct_silver;
            for item in &m.looted_items {
                assert!(item.quantity > 0 && item.estimated_unit_value >= 0);
                value += item.quantity * item.estimated_unit_value;
            }
            assert_eq!(value, m.estimated_silver);
            footer += value;
        }
        assert_eq!(footer, audit.party_total_loot_silver);
        assert_eq!(members.iter().map(|m| m.damage).sum::<i64>(), 200_000);
        assert_eq!(members.iter().map(|m| m.healing).sum::<i64>(), 50_000);
        assert_eq!(members.iter().map(|m| m.damage_taken).sum::<i64>(), 25_000);
        // Tied scores preserve roster order: each rejoin moves that member last.
        names[1..].rotate_left(1000 % (size - 1));
        assert!(members.iter().map(|m| &m.player_name).eq(names.iter()));
        assert!(
            tracker
                .build_live_session_payload(5000)
                .recent_pickups
                .len()
                <= 200
        );
        assert_eq!(tracker.take_combat_update(5000).party_loot_feed.len(), 150);
        assert!(bytes <= 128 * 1024);
        assert!(ingest < 1000. && peak < 15.);
    }
}

mod economy;
mod nucleus;

# Endurance architecture and change boundaries

Keep visual work on `feat/aaa-polish` separate from data contracts. Presentation changes should preserve the following behavior.

## Module map

| Area | Authority | Consumers |
| --- | --- | --- |
| Desktop | `src-tauri/src/lib.rs` registers Tauri commands. `core/` owns config, profiles and locale. `storage/db.rs` owns SQLite. | `src/App.tsx`, `src/lib/tauri.ts`, `src/types/endurance.ts` |
| Live session | `capture/source.rs` and `helper.rs` read UDP. `photon.rs` decodes. `opcodes.rs` maps messages. `tracker.rs` reconciles state. `capture/mod.rs` emits and refreshes prices. | `lib/session.ts`, `CombatLootView`, `CombatLootSession`, read-only `lan_qr/` |
| Market and game data | `api/catalog.rs` resolves IDs and names. `api/aodp.rs` batches market quotes. `api/recipes.rs` computes crafting reports. `battles.rs`, `killboard.rs` and `news.rs` handle public data. | Market, crafting, battle and home views |
| Guild economy | `economy/chest_parser.rs`, `audit_engine.rs`, `split_engine.rs` and `discord_fmt.rs` | `LootSplitWizard`, `SplitsView` and `lib/splitReceipt.ts` render results and export receipts. |

Live events are `endurance://live-session` (camelCase), `endurance://combat-loot-update` (snake_case) and `endurance://listener-status`. Keep Serde, TypeScript, LAN snapshots and tests aligned. Confirm ending a session before resetting counters. Retain the connection and roster, clear pending prices and flush farming deltas.

## Capture and privacy

- Passive UDP only on ports 5055, 5056 and 5058. No injection, decryption, memory reads, automation, radar, coordinates, tracking of nearby players or hidden-object overlays.
- Resolve local identity from Join or its matching object. Use transient identity mappings only for attribution. Never infer party membership from proximity, damage, loot notifications or pasted logs. Hide private cluster IDs and instance tokens.
- Keep diagnostics opt-in and local. Omit movement and parameter values. Never send packets, names or rosters to pricing services. LAN sharing is explicitly enabled, read-only and protected by a temporary token. Stop sharing to invalidate the token.
- Use `capture/default_photon_events.json` as the baseline and `photon_events.json` for local overrides. Distinguish events, requests and successful operation responses. Preserve defaults for older mappings.

| Message | Contract |
| --- | --- |
| Response 2, response 41, event 29 | Join keys 0/2/54 identify local object, name and inventory. Cluster changes clear stale container context. Character spawns supply identity hints. |
| Events 6/7, 82 | Single/batched health deltas and local fame. Preserve fixed-point fractions. |
| Events 230–238 | Join pairs GUIDs/names at 8/9 or legacy 4/5. Disband 231, join 232, order 233, leave 234, leader 235, loot setting 236, party silver 237 and member update 238. Party-only signals allow mid-session inference. Response 231 promotes a leader. Response 229 leaves. |
| Events 98, 392–394, 99 | Whitelist world bags and loot chests. Attach matches a known container and verifies its item slots. Events 30/32 describe objects only. |
| Event 26, request 39, event 28 | Credit verified insertions. For **Coger todo**, intersect requested source slots with the matching destination inventory state. Pair inventory and loot echoes one-to-one. |
| Events 278, 61, 62 | World loot uses source key 1 and looter key 2, with ID fallback only when the name is absent. Accept attributed harvest and local silver separately. |

Reject own-corpse recovery, unknown containers, storage withdrawals, trades, purchases, equipment swaps and internal moves. Count a local bag once per verified opening or distinct source burst. Teammate loot never increases solo metrics. Resolve numeric IDs before AODP lookup. Match server, canonical ID and quality, including treasures and artifacts. Trash has localized names and no quote.

## Math contracts

- **Party** — Each row sums quantity × unit price. The party total sums the current rows, including local pickups. The bounded chronological feed is display history.
- **Split** — `cmd_calculate_split` uses integer silver, basis points and wide intermediates. Apply only explicit discounts, expenses and taxes in the selected order. Cap covered expenses and report any deficit. Role percentages share the same post-cost, post-tax base. Divide each role pool among its marked players. Fixed bonuses are per marked player. Both default to zero. Excluded rows receive zero. Reject unaffordable reservations.
- **Conservation** — Allocate residual silver one unit at a time by largest fractional remainder, breaking ties in roster order, including role pools and redistributed fines. Each row equals base + role bonus + redistributed fine − applied fine. Effective gross equals all final payouts + guild tax + covered expenses + fines retained by the guild.
- **Crafting** — `cmd_calculate_crafting_profit` owns the report and city comparisons. Round station cost per craft as `round(item_value × 0.1125 × fee_per_100 / 100)` and focus as `round(base_focus × 0.5^(FCE / 10000))`. Multiply each by craft count. Output units may differ from craft count.
- **Returns** — Apply `1 − 1/(1 + bonus)` only to returnable materials. Add city base and specialty, or island specialty, or hideout power and matching biome/quality, then daily and focus bonuses. See the [production bonus tables](https://wiki.albiononline.com/wiki/Resource_return_rate) and [hideout power levels](https://albionfreemarket.com/articles/view/albion-online-crafting-and-refining-city-bonuses).
- **Profit** — Deduct 4% Premium or 8% standard sales tax plus 2.5% for sell orders only. Credit completed journals at filled minus empty price. T4–T8 thresholds are 3,600 / 7,200 / 14,400 / 28,380 / 58,590 eligible fame. Keep partial fame separate. Silver per focus measures incremental savings. Break-even is the lowest integer unit price covering all costs after fees and journals.

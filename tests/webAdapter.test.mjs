import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { fuzzySearchMarketCatalog } from "../src/lib/catalogSearch.ts";
import { subscribeListenerStatus } from "../src/lib/session.ts";
import { api } from "../src/lib/tauri.ts";
import { invokeWeb, isTauriRuntime } from "../src/lib/webAdapter.ts";
import { calculateWebCraftingProfit } from "../src/lib/webCrafting.ts";

test("web adapter handles a browser window without Tauri internals", async () => {
    const previousWindow = globalThis.window;
    try {
        globalThis.window = {};
        assert.equal(isTauriRuntime(), false);
        const status = await api.getListenerStatus();
        assert.equal(status.state, "stopped");
        const unsubscribe = await subscribeListenerStatus(() => assert.fail("web listener must stay idle"));
        unsubscribe();
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});

test("web profile maps killboard events into selectable combat entries", async () => {
    const previousFetch = globalThis.fetch;
    try {
        globalThis.fetch = async input => {
            const url = String(input);
            if (url.endsWith("/players/player-1/kills")) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            EventId: 12,
                            TimeStamp: "2027-01-01T12:00:00Z",
                            TotalVictimKillFame: 3000,
                            numberOfParticipants: 2,
                            Killer: {
                                Name: "Player",
                                AverageItemPower: 1500,
                                Equipment: { MainHand: { Type: "T4_MAIN_SWORD", Quality: 3 } },
                            },
                            Victim: {
                                Name: "Opponent",
                                GuildName: "Guild",
                                Equipment: {},
                                Inventory: [{ Type: "T4_BAG", Quality: 2, Count: 1 }],
                            },
                        },
                    ],
                };
            }
            if (url.endsWith("/players/player-1/deaths")) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            EventId: 13,
                            TimeStamp: "2027-01-01T11:00:00Z",
                            Killer: { Name: "Enemy", Equipment: {} },
                            Victim: {
                                Name: "Player",
                                Equipment: { MainHand: { Type: "T4_2H_BOW", Quality: 2 } },
                                Inventory: [],
                            },
                        },
                    ],
                };
            }
            return {
                ok: true,
                json: async () => ({
                    Id: "player-1",
                    Name: "Player",
                    KillFame: 3000,
                    DeathFame: 1000,
                    LifetimeStatistics: { Gathering: { All: { Total: 1234 } } },
                    Equipment: {},
                }),
            };
        };
        const profile = await invokeWeb("cmd_sync_player_profile", { server: "americas", playerId: "player-1" });
        assert.deepEqual(
            profile.combats.map(combat => [combat.event_id, combat.outcome]),
            [
                [12, "kill"],
                [13, "death"],
            ],
        );
        assert.equal(profile.combats[0].player_equipment.MainHand.Type, "T4_MAIN_SWORD");
        assert.equal(profile.combats[0].victim_inventory[0].type_id, "T4_BAG");
        assert.equal(profile.combats[1].player_weapon, "T4_2H_BOW");
        assert.equal(profile.lifetime_stats.gathering_total, 1234);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("Steam news strips BBCode and HTML and extracts embedded images", async () => {
    const previousFetch = globalThis.fetch;
    const steamItems = [
        {
            gid: "one",
            title: "[b]Albion[/b] <i>update</i>",
            contents:
                "[h1]Highlights[/h1][list][*]First &amp; best[/*][*]Second[/*][/list] [img]//assets.albiononline.com/news.jpg[/img]",
            url: "https://steamcommunity.com/one",
            date: 1,
        },
        {
            gid: "two",
            title: "<b>HTML</b> title",
            contents:
                "<p>Clean <strong>summary</strong>.</p><p>benefit<a href='/friend'>all</a>new<strong>Crystal</strong>through<span>Steam</span></p>&lt;video src=&quot;https://cdn.example/clip_720.mp4&quot;&gt;&lt;source src=&quot;https://cdn.example/clip.webm&quot;&gt;&lt;/video&gt; <a href='https://cdn.example/trailer.mp4'>Play video</a> https://youtu.be/embedded https://cdn.example/raw.mp4 <img alt='article' src='https://assets.albiononline.com/news.jpg'>",
            url: "https://steamcommunity.com/two",
            date: 1,
        },
    ];
    try {
        globalThis.fetch = async input => {
            const url = String(input);
            if (url.includes("official-news")) return { ok: false, status: 503 };
            return { ok: true, json: async () => ({ appnews: { newsitems: steamItems } }) };
        };
        const response = await invokeWeb("cmd_fetch_albion_news", { language: "en", limit: 10 });
        assert.deepEqual(
            response.items.map(item => [item.title, item.summary, item.image_url]),
            [
                ["Albion update", "Highlights\n\nFirst & best Second", "https://assets.albiononline.com/news.jpg"],
                [
                    "HTML title",
                    "Clean summary.\n\nbenefit all new Crystal through Steam",
                    "https://assets.albiononline.com/news.jpg",
                ],
            ],
        );
        assert.deepEqual(response.items[0].body_blocks, [
            { kind: "heading", text: "Highlights" },
            { kind: "list", items: ["First & best", "Second"] },
        ]);
        assert.equal(
            response.items[1].body_blocks.some(block => /mp4|webm|youtu\.be|Play video/i.test(block.text ?? "")),
            false,
        );
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("web article reader fetches structured text and excludes embedded media", async () => {
    const previousFetch = globalThis.fetch;
    try {
        globalThis.fetch = async input => {
            assert.match(String(input), /official-news\/es\/news\/sample$/);
            return {
                ok: true,
                text: async () =>
                    "<main><h2>Actualización</h2><p>for<strong>a</strong>friend 200,000<span>Fame</span></p><ul><li>Primero</li><li>Segundo</li></ul><video><source src='https://cdn.example/video.mp4'></video><iframe src='https://cdn.example/embed'></iframe>https://cdn.example/raw.mp4</main>",
            };
        };
        const article = await invokeWeb("cmd_fetch_news_article_body", {
            url: "https://albiononline.com/es/news/sample",
            title: "Actualización",
        });
        assert.deepEqual(article.body_blocks, [
            { kind: "heading", text: "Actualización" },
            { kind: "paragraph", text: "for a friend 200,000 Fame" },
            { kind: "list", items: ["Primero", "Segundo"] },
        ]);
        assert.equal(article.is_spanish, true);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("web market adapter maps city locations and requests default history cities", async () => {
    const previousFetch = globalThis.fetch;
    const requests = [];
    try {
        globalThis.fetch = async input => {
            const url = String(input);
            requests.push(url);
            if (url.includes("/prices/")) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            item_id: "T4_BAG",
                            location: "Bridgewatch",
                            quality: 2,
                            sell_price_min: 120,
                            sell_price_min_date: "2027-01-01T00:00:00Z",
                            buy_price_max: 100,
                            buy_price_max_date: "2027-01-01T00:00:00Z",
                        },
                    ],
                };
            }
            return {
                ok: true,
                json: async () => [
                    {
                        item_id: "T4_BAG",
                        location: "Bridgewatch",
                        quality: 2,
                        data: [{ timestamp: "2027-01-01T00:00:00Z", avg_price: 120, item_count: 2 }],
                    },
                ],
            };
        };

        const prices = await invokeWeb("cmd_fetch_market_prices", {
            payload: { server: "americas", item_ids: ["T4_BAG"], locations: [], quality: 2 },
        });
        assert.equal(prices.items[0].quotes[0].city, "Bridgewatch");

        const history = await invokeWeb("cmd_fetch_market_history", {
            payload: { server: "americas", item_id: "T4_BAG", locations: [], quality: 2, days: 7, time_scale: 6 },
        });
        assert.equal(history.series[0].city, "Bridgewatch");
        assert.deepEqual(history.aggregated, [{ timestamp: "2027-01-01T00:00:00Z", avg_price: 120, item_count: 2 }]);
        const historyUrl = new URL(
            requests.find(url => url.includes("/history/")),
            "https://example.test",
        );
        assert.equal(
            historyUrl.searchParams.get("locations"),
            "Caerleon,Bridgewatch,Fort Sterling,Lymhurst,Martlock,Thetford,Brecilien,Black Market",
        );
        assert.equal(historyUrl.searchParams.get("time-scale"), "6");
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("web resale matches the same quality and aggregates each city once", async () => {
    const previousFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => ({
            ok: true,
            json: async () => [
                {
                    item_id: "T4_MAIN_SWORD",
                    location: "Bridgewatch",
                    quality: 2,
                    sell_price_min: 100,
                    sell_price_min_date: "2027-01-01T00:00:00Z",
                    buy_price_max: 0,
                },
                {
                    item_id: "T4_MAIN_SWORD",
                    location: "Lymhurst",
                    quality: 3,
                    sell_price_min: 0,
                    buy_price_max: 1000,
                    buy_price_max_date: "2027-01-01T00:00:00Z",
                },
                {
                    item_id: "T4_MAIN_SWORD",
                    location: "Caerleon",
                    quality: 2,
                    sell_price_min: 0,
                    buy_price_max: 200,
                    buy_price_max_date: "2027-01-01T00:00:00Z",
                },
            ],
        });
        const response = await invokeWeb("cmd_fetch_market_prices", {
            payload: { server: "americas", item_ids: ["T4_MAIN_SWORD"], locations: [], quality: 0 },
        });
        const item = response.items[0];
        assert.equal(item.quotes.length, 3);
        assert.equal(item.resale.quality, 2);
        assert.equal(item.resale.from, "Bridgewatch");
        assert.equal(item.resale.to, "Caerleon");
        assert.equal(item.resale.profit, 84);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("web battle detail and event endpoints populate guild and notable-kill panels", async () => {
    const previousFetch = globalThis.fetch;
    const requests = [];
    try {
        globalThis.fetch = async input => {
            const url = String(input);
            requests.push(url);
            if (url.includes("/events/battle/")) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            EventId: 51,
                            TimeStamp: "2027-01-01T12:00:00Z",
                            TotalVictimKillFame: 50000,
                            numberOfParticipants: 3,
                            Killer: {
                                Name: "Killer",
                                GuildName: "Guild One",
                                AverageItemPower: 1600,
                                Equipment: { MainHand: { Type: "T8_MAIN_SWORD", Quality: 4 } },
                            },
                            Victim: { Name: "Victim", GuildName: "Guild Two", Equipment: {} },
                            Participants: [],
                        },
                    ],
                };
            }
            return {
                ok: true,
                json: async () => ({
                    id: 900,
                    startTime: "2027-01-01T11:00:00Z",
                    endTime: "2027-01-01T11:10:00Z",
                    guilds: {
                        g1: { name: "Guild One", allianceId: "a1", kills: 5, deaths: 2, killFame: 100000 },
                        g2: { name: "Guild Two", allianceId: "a2", kills: 2, deaths: 5, killFame: 40000 },
                    },
                    alliances: { a1: { name: "Alliance One" }, a2: { name: "Alliance Two" } },
                    players: {
                        p1: {
                            name: "Killer",
                            guildId: "g1",
                            kills: 3,
                            killFame: 80000,
                            Equipment: { MainHand: { Type: "T8_MAIN_SWORD", Quality: 4 } },
                        },
                        p3: { name: "Ally", guildId: "g1", kills: 2, killFame: 20000 },
                        p2: { name: "Victim", guildId: "g2", kills: 1, killFame: 20000 },
                    },
                }),
            };
        };

        const detail = await invokeWeb("cmd_fetch_battle_detail", { server: "americas", battleId: 900 });
        const notable = await invokeWeb("cmd_fetch_battle_notable_kills", { server: "americas", battleId: 900 });
        assert.equal(detail.guilds.length, 2);
        assert.equal(detail.guilds[0].alliance_name, "Alliance One");
        assert.equal(detail.guilds[0].players, 2);
        assert.equal(detail.top_killers[0].name, "Killer");
        assert.equal(detail.weapons[0].weapon, "T8_MAIN_SWORD");
        assert.equal(notable.kills[0].event_id, 51);
        assert.equal(notable.kills[0].killer_weapon, "T8_MAIN_SWORD");
        assert.ok(requests.some(url => url.includes("/events/battle/900?limit=51")));
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("web catalog searches real item IDs by localized names and low tier", async () => {
    const previousFetch = globalThis.fetch;
    try {
        globalThis.fetch = async input => {
            assert.equal(String(input), "/assets/albion-catalog.json.gz");
            return new Response(
                gzipSync(
                    Buffer.from(
                        JSON.stringify([
                            {
                                item_id: "T3_POTION_MOB_RESET",
                                name_en: "Minor Calming Potion",
                                name_es: "Poción de calma menor",
                                category: "consumables_tools",
                                tier: 3,
                                supports_quality: false,
                                supports_enchantment: false,
                                max_enchantment: 0,
                            },
                            {
                                item_id: "T8_MEAL_STEW",
                                name_en: "Beef Stew",
                                name_es: "Guiso de ternera",
                                category: "consumables_tools",
                                tier: 8,
                                supports_quality: false,
                                supports_enchantment: true,
                                max_enchantment: 3,
                            },
                        ]),
                    ),
                ),
                { status: 200, headers: { "Content-Type": "application/gzip" } },
            );
        };
        const results = await invokeWeb("cmd_search_market_catalog", { query: "cal", tier: 3 });
        assert.deepEqual(
            results.map(item => [item.item_id, item.name_es, item.tier]),
            [["T3_POTION_MOB_RESET", "Poción de calma menor", 3]],
        );
        const tierThree = await invokeWeb("cmd_browse_market_catalog", {
            payload: { branch: "consumables_tools", tier: 3, offset: 0, limit: 32 },
        });
        assert.equal(tierThree.total, 1);
        const spanishSearch = await invokeWeb("cmd_search_market_catalog", { query: "estofado", tier: 8 });
        assert.equal(spanishSearch[0].item_id, "T8_MEAL_STEW");
        assert.equal(await invokeWeb("cmd_lookup_catalog_item", { itemId: "T5_MEAL_STEW" }), null);
        const craftingSearch = await fuzzySearchMarketCatalog("estofado", 8, 12, "es");
        assert.equal(craftingSearch[0].item_id, "T8_MEAL_STEW");
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("web split produces payout, tax, expense and fine receipts", async () => {
    const response = await invokeWeb("cmd_calculate_split", {
        language: "es",
        saveToHistory: false,
        input: {
            session_title: "CTA de prueba",
            activity: "zvz",
            valuation: { mode: "manual_closed_price", closed_silver: 1_000_000 },
            expenses: [{ label: "Regear", amount_silver: 100_000, reimburse_to: "Líder" }],
            guild_tax_bps: 1000,
            repairs_order: "before_tax",
            caller_bonus: { kind: "percent", bps: 1000 },
            scout_bonus: { kind: "fixed", amount_silver: 0 },
            fine_destination: "guild_fund",
            participants: [
                {
                    player_name: "Caller",
                    role: "caller",
                    pay_mode: { kind: "weighted_share", weight_bps: 10000, minutes_played: 60 },
                    fines: [],
                },
                {
                    player_name: "Member",
                    role: "member",
                    pay_mode: { kind: "weighted_share", weight_bps: 10000, minutes_played: 60 },
                    fines: [{ amount_silver: 10000, percent_bps: 0, reason: "Daño" }],
                },
                {
                    player_name: "Scout",
                    role: "scout",
                    pay_mode: { kind: "fixed_pay", amount_silver: 100000 },
                    fines: [],
                },
            ],
        },
    });
    assert.equal(response.result.effective_gross_silver, 1_000_000);
    assert.equal(response.result.expenses_total_silver, 100_000);
    assert.equal(response.result.guild_tax_silver, 90_000);
    assert.equal(response.result.caller_bonus_silver, 81_000);
    assert.equal(response.result.fines_collected_silver, 10_000);
    assert.equal(response.result.total_deductions_silver + response.result.total_players_payout_silver, 1_000_000);
    assert.match(response.discord_markdown, /Caller/);
    assert.match(response.csv, /player_name,role/);
    assert.match(response.json, /"total_players_payout_silver"/);
});

test("web chest parser accepts TSV and CSV and audit computes deposited and pending silver", async () => {
    const tabular = await invokeWeb("cmd_parse_chest_log", {
        raw: "Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad\tAcción\n2027-01-01 12:00:00\tMara\tBolsa\t0\t2\t8\tDepósito\n2027-01-01 12:01:00\tMara\tBolsa\t0\t2\t1\tRetiro",
        timeFilter: { mode: "all" },
    });
    const csv = await invokeWeb("cmd_parse_chest_log", {
        raw: "timestamp,player,item,amount,action\n2027-01-01T12:00:00Z,Mara,Bolsa,8,deposit",
        timeFilter: { mode: "all" },
    });
    assert.deepEqual(
        tabular.entries.map(entry => entry.amount),
        [8, -1],
    );
    assert.equal(tabular.total_deposits, 8);
    assert.equal(tabular.total_withdrawals, 1);
    assert.equal(csv.entries[0].amount, 8);

    const report = await invokeWeb("cmd_run_audit", {
        input: {
            caller_batches: [
                {
                    caller_name: "En vivo",
                    events: [
                        {
                            timestamp: "2027-01-01 12:00:00",
                            epoch_secs: 1798804800,
                            player: "Mara",
                            player_guild: null,
                            player_alliance: null,
                            item_id: "T4_BAG",
                            item_name: "Bolsa",
                            enchantment: 0,
                            quality: 2,
                            quantity: 10,
                            looted_from: null,
                            estimated_value: 500,
                            caller_source: "En vivo",
                        },
                    ],
                },
            ],
            chest_entries: tabular.entries,
            death_losses: [],
            resolutions: [],
            guild_members: ["Mara"],
            price_overrides: {},
            dedupe_window_secs: 5,
        },
    });
    assert.equal(report.items[0].quantity_deposited, 7);
    assert.equal(report.items[0].quantity_missing, 3);
    assert.equal(report.players[0].total_missing, 3);
    assert.equal(report.total_estimated_missing_silver, 1500);
});

test("web crafting calculator returns a complete profit report", () => {
    const report = calculateWebCraftingProfit({
        total_fce: 0,
        island: false,
        comparison_prices: [120],
        journal: null,
        crafts: 2,
        amount_crafted: 1,
        item_value: 0,
        base_focus_cost: 0,
        focus_per_craft_override: null,
        recipe_silver_cost: 0,
        crafting_city: "Caerleon",
        bonus_city: null,
        bonus_pct: 0,
        use_focus: false,
        rrr_override_pct: null,
        station_fee_per_100: 0,
        sell_unit_price_silver: 100,
        premium_tax: false,
        include_setup_fee: false,
        materials: [{ item_id: "T4_PLANKS", quantity: 1, returnable: true, unit_price_silver: 10 }],
    });
    assert.equal(report.total_output_units, 2);
    assert.equal(report.materials_cost_silver, 17);
    assert.equal(report.net_profit, 167);
    assert.equal(report.comparison_profits[0], 204);
    assert.equal(report.materials[0].raw_total_qty, 2);
});

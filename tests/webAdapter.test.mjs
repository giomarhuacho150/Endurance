import assert from "node:assert/strict";
import test from "node:test";
import { subscribeListenerStatus } from "../src/lib/session.ts";
import { api } from "../src/lib/tauri.ts";
import { invokeWeb, isTauriRuntime } from "../src/lib/webAdapter.ts";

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

test("Steam news strips BBCode and HTML and extracts embedded images", async () => {
    const previousFetch = globalThis.fetch;
    const steamItems = [
        {
            gid: "one",
            title: "[b]Albion[/b] <i>update</i>",
            contents:
                "[h1]Highlights[/h1][list][*]First &amp; best[*]Second[/list] [img]//assets.albiononline.com/news.jpg[/img]",
            url: "https://steamcommunity.com/one",
            date: 1,
        },
        {
            gid: "two",
            title: "<b>HTML</b> title",
            contents: "<p>Clean <strong>summary</strong>.</p><img alt='article' src='https://cdn.example/image.png'>",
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
                ["Albion update", "Highlights First & best Second", "https://assets.albiononline.com/news.jpg"],
                ["HTML title", "Clean summary.", "https://cdn.example/image.png"],
            ],
        );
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

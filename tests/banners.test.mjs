import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_ALBION_BANNERS,
  HD_ART,
  LAUNCH_ART,
  SERVER_ART,
  clampFrame,
  computeBannerDrawRect,
  defaultActivityFrame,
  getBannerSafeArea,
  normalizeBannerUrl,
  resolveReceiptBanner,
} from "../src/lib/bannerCatalog.ts";
import {
  activityBanners,
  computeReceiptLayout,
  formatReceiptDiscordText,
  receiptCell,
  receiptSpec,
} from "../src/lib/splitReceipt.ts";

const KEN_BURNS_KEYFRAMES = [
  { px: -1.35, py: -0.65, scale: 1.036 },
  { px: 0.45, py: 1.15, scale: 1.074 },
  { px: 1.65, py: -0.85, scale: 1.052 },
];

test("banner catalog preserves crystal-league backward compatibility and 3 launch wallpapers", () => {
  assert.equal(
    normalizeBannerUrl("/assets/banners/wallpaper-crystal-league.jpg"),
    "/assets/banners/wallpaper-crystal-league.jpg",
  );
  assert.equal(
    normalizeBannerUrl("/assets/banners/banner-25.jpg"),
    "/assets/banners/wallpaper-crystal-league.jpg",
  );
  assert.ok(ALL_ALBION_BANNERS.includes("/assets/banners/wallpaper-hellgate-lava.jpg"));
  assert.ok(ALL_ALBION_BANNERS.includes("/assets/banners/wallpaper-crystal-league.jpg"));
  assert.equal(LAUNCH_ART.length, 3);
});

test("safe-area crop and Ken Burns motion never expose watermarks or edge gaps across viewports", () => {
  for (let i = 0; i < KEN_BURNS_KEYFRAMES.length; i += 1) {
    const a = KEN_BURNS_KEYFRAMES[i];
    const b = KEN_BURNS_KEYFRAMES[(i + 1) % KEN_BURNS_KEYFRAMES.length];
    for (let step = 0; step <= 20; step += 1) {
      const t = step / 20;
      const px = a.px + (b.px - a.px) * t;
      const py = a.py + (b.py - a.py) * t;
      const scale = a.scale + (b.scale - a.scale) * t;
      const maxPanPct = ((scale - 1) / 2) * 100;
      assert.ok(Math.abs(px) < maxPanPct, `horizontal pan ${px}% exceeds safe ${maxPanPct}%`);
      assert.ok(Math.abs(py) < maxPanPct, `vertical pan ${py}% exceeds safe ${maxPanPct}%`);
    }
  }

  const viewports = [
    [1220, 630],
    [1220, 380],
    [1920, 1080],
    [2560, 1080],
    [340, 900],
  ];
  const sources = [
    ...ALL_ALBION_BANNERS,
    ...Object.values(SERVER_ART).map((s) => s.src),
  ];

  for (const src of sources) {
    const safe = getBannerSafeArea(src);
    const hd = HD_ART.get(src);
    const aspect = hd ? hd.width / hd.height : 16 / 9;
    for (const [vw, vh] of viewports) {
      for (const rawFrame of [
        { x: 0, y: 0, zoom: 1 },
        { x: 50, y: 50, zoom: 1 },
        { x: 100, y: 100, zoom: 1 },
        { x: 100, y: 100, zoom: 2.5 },
      ]) {
        const frame = clampFrame(rawFrame);
        const rect = computeBannerDrawRect(vw, vh, aspect, frame, safe);
        const eps = 1e-6;
        assert.ok(rect.x <= eps && rect.x + rect.width >= vw - eps);
        const safeTopPx = rect.y + rect.height * safe.top;
        const safeBottomPx = safeTopPx + rect.height * safe.height;
        assert.ok(safeTopPx <= eps, `${src} top leak at ${vw}x${vh}`);
        assert.ok(safeBottomPx >= vh - eps, `${src} watermark bottom leak at ${vw}x${vh}`);
      }
    }
  }
});

test("receiptSpec promotes guild name cleanly into context headline", () => {
  const base = {
    title: "World Boss · 06:00 UTC",
    activity: "world_boss",
    utcStamp: "2026-12-30 · 06:00 UTC",
    gross: 10_000_000,
    repair: 0,
    netAfterRepair: 10_000_000,
    players: 10,
    partyCap: 20,
    callerPct: 0,
    callerSilver: 0,
    activeScouts: 0,
    scoutsTotalSilver: 0,
    perScoutSilver: 0,
    distributable: 10_000_000,
    perPerson: 1_000_000,
    missingPlayers: [],
  };
  const withGuild = receiptSpec(
    { ...base, guildName: "MANDATORY", server: "americas" },
    "es",
  );
  assert.equal(withGuild.context, "MANDATORY · América");
  const withoutGuild = receiptSpec({ ...base, server: "europe" }, "es");
  assert.equal(withoutGuild.context, "Endurance · Europa");
});

test("receipt layout preserves 1–20 players, balances 2–4 columns and stays watermark-safe", () => {
  const rastreo4 = computeReceiptLayout(4, 0, false);
  assert.equal(rastreo4.columns, 1);
  assert.equal(rastreo4.rows, 4);
  assert.equal(rastreo4.rowHeight, 76);
  assert.equal(rastreo4.height, 770);
  // Zero wasted bottom void below the table panel (46px total below last row)
  assert.equal(rastreo4.height - (rastreo4.bodyY + rastreo4.rows * rastreo4.rowHeight), 46);

  const party12 = computeReceiptLayout(12, 6, false);
  assert.equal(party12.columns, 1);
  assert.equal(party12.rows, 12);
  assert.equal(party12.height, 1380);

  const zvz25 = computeReceiptLayout(25, 6, false);
  assert.equal(zvz25.columns, 2);
  assert.equal(zvz25.rows, 13);

  for (const [count, columns, width] of [
    [20, 1, 1000], [21, 2, 1400], [30, 2, 1400], [50, 2, 1400],
    [51, 3, 2000], [80, 3, 2000], [105, 3, 2000],
    [106, 4, 2560], [200, 4, 2560], [250, 4, 2560], [301, 4, 2560], [601, 4, 2560],
  ]) {
    const layout = computeReceiptLayout(count, 6, true);
    assert.equal(layout.columns, columns);
    assert.equal(layout.rows, Math.ceil(count / columns));
    assert.equal(layout.width, width);
    const heights = Array(columns).fill(0);
    for (let i = 0; i < count; ++i) {
      const { column, row } = receiptCell(i, count, columns);
      assert.equal(heights[column]++, row);
      assert.ok(layout.edge + (column + 1) * layout.columnWidth + column * layout.gap <= width - layout.edge);
      assert.ok(layout.bodyY + (row + 1) * layout.rowHeight <= layout.height - 84);
    }
    assert.equal(heights.length, columns);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1);
  }

  // Every activity default banner stays strictly inside its logo-free safeHeight at every player count.
  for (const src of Object.values(activityBanners)) {
    assert.ok(ALL_ALBION_BANNERS.includes(src), `activity banner ${src} must be in catalog`);
    const safe = getBannerSafeArea(src);
    const hd = HD_ART.get(src);
    const aspect = hd ? hd.width / hd.height : 16 / 9;
    for (const count of [1, 4, 8, 12, 20, 21, 24, 25, 60, 200, 301]) {
      const geo = computeReceiptLayout(count, 4, false);
      for (const frame of [
        { x: 0, y: 0, zoom: 1 },
        { x: 50, y: 50, zoom: 1 },
        { x: 100, y: 100, zoom: 1 },
        { x: 100, y: 100, zoom: 2.5 },
      ]) {
        const rect = computeBannerDrawRect(geo.width, geo.height, aspect, frame, safe);
        const eps = 1e-6;
        const safeTopPx = rect.y + rect.height * safe.top;
        const safeBottomPx = safeTopPx + rect.height * safe.height;
        assert.ok(safeTopPx <= eps, `${src} top leak at count=${count}`);
        assert.ok(safeBottomPx >= geo.height - eps, `${src} watermark leak at count=${count}`);
      }
    }
  }
});

test("activity default receipt banner updates only when user has not selected a custom banner", () => {
  const defaultPref = { bannerUrl: null, frame: { x: 50, y: 50, zoom: 1 }, hasCustomBanner: false };
  const tracking = resolveReceiptBanner("tracking", activityBanners, defaultPref);
  assert.equal(tracking.src, activityBanners.tracking);
  const worldBoss = resolveReceiptBanner("world_boss", activityBanners, defaultPref);
  assert.equal(worldBoss.src, activityBanners.world_boss);
  assert.deepEqual(worldBoss.frame, defaultActivityFrame("world_boss"));

  const customPref = {
    bannerUrl: "/assets/banners/wallpaper-hellgate-lava.jpg",
    frame: { x: 32, y: 68, zoom: 1.35 },
    hasCustomBanner: true,
  };
  const kept = resolveReceiptBanner("tracking", activityBanners, customPref);
  assert.equal(kept.src, "/assets/banners/wallpaper-hellgate-lava.jpg");
  assert.deepEqual(kept.frame, { x: 32, y: 68, zoom: 1.35 });
});

test("receiptSpec and Discord text never emit Deuda/Debt when a fine exceeds payout or chest is 0", () => {
  const data = {
    title: "World Boss · 20:00 UTC",
    activity: "world_boss",
    utcStamp: "2026-12-30 · 20:00 UTC",
    gross: 0,
    repair: 0,
    netAfterRepair: 0,
    players: 2,
    partyCap: 20,
    callerPct: 0,
    callerSilver: 0,
    activeScouts: 1,
    scoutsTotalSilver: 0,
    perScoutSilver: 0,
    distributable: 0,
    perPerson: 0,
    missingPlayers: [],
    participants: [
      {
        name: "FinedPlayer",
        role: "member",
        basePayout: 0,
        roleBonusSilver: 0,
        penaltySilver: 0,
        unpaidDebt: 500_000,
        penaltyKind: "fixed",
        penaltyValue: 500_000,
        penaltyReason: "Pull",
        bonusSilver: 0,
        finalPayout: 0,
      },
      {
        name: "OverFinedScout",
        role: "scout",
        basePayout: 0,
        roleBonusSilver: 2_500_000,
        penaltySilver: 2_500_000,
        unpaidDebt: 500_000,
        penaltyKind: "fixed",
        penaltyValue: 3_000_000,
        penaltyReason: "",
        bonusSilver: 0,
        finalPayout: 0,
      },
    ],
  };

  for (const lang of ["es", "en"]) {
    const spec = receiptSpec(data, lang);
    assert.equal(spec.payouts[0].amount, 0);
    assert.ok(!/deuda|debt/i.test(spec.payouts[0].badge));
    assert.ok(spec.payouts[0].badge.includes("500"));
    assert.equal(spec.payouts[1].amount, 0);
    assert.ok(!/deuda|debt/i.test(spec.payouts[1].badge));
    assert.ok(spec.payouts[1].badge.includes("Scout"));
    assert.ok(spec.payouts[1].badge.includes("3"));

    const discord = formatReceiptDiscordText(data, lang);
    assert.ok(!/deuda|debt/i.test(discord));
    assert.ok(discord.includes("500"));
  }
});

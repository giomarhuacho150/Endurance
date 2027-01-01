import test from "node:test";
import assert from "node:assert/strict";
import { compareItemPower, equalShare, fraction, perSecond, computeHourlyRate } from "../src/lib/combatMath.ts";
import { listenWithSnapshot } from "../src/lib/liveSnapshot.ts";
import {
  compareRanking,
  createExampleParty,
  formatPartyHealingCopy,
  formatPartyRankingCopyText,
  partyRowsFor,
  stressParty,
} from "../src/lib/party.ts";
import { canonicalItemId } from "../src/lib/albionItems.ts";
import { mergeSession, normalizeLiveSession } from "../src/lib/session.ts";

test("rates, percentages and even shares remain finite at boundaries", () => {
  for (const invalid of [-1, 0, NaN, Infinity, -Infinity]) {
    assert.equal(perSecond(10, invalid), 0);
    assert.equal(computeHourlyRate(10, invalid), null);
    assert.equal(fraction(10, invalid), 0);
    assert.equal(fraction(invalid, 10), 0);
    assert.equal(equalShare(10, invalid), null);
  }
  assert.equal(perSecond(12_000, 30_000), 400);
  assert.equal(computeHourlyRate(25, 59_999), null);
  assert.equal(computeHourlyRate(25, 60_000), 1500);
  assert.equal(computeHourlyRate(0, 60_000), 0);
  assert.equal(fraction(1, 4), 0.25);
  assert.equal(fraction(11, 10), 1);
  assert.deepEqual(equalShare(100, 3), { each: 33, remainder: 1 });
  assert.equal(equalShare(Number.MAX_SAFE_INTEGER + 1, 2), null);
  assert.ok(Number.isSafeInteger(computeHourlyRate(Number.MAX_VALUE, 60_000)));
  assert.ok(Number.isSafeInteger(perSecond(Number.MAX_VALUE, 1)));
});

test("preview is independent of the capture model and includes five roles and a balanced ledger", () => {
  const preview = createExampleParty(1_750_000_000_000);
  assert.equal(preview.rows.length, 5);
  assert.ok(!("party_members" in preview));
  assert.deepEqual(preview.rows.map(r => r.member.role), ["tank", "healer", "dps", "dps", "support"]);
  assert.equal(preview.silver, preview.feed.reduce((sum, item) => sum + item.total_price, 0)
    + preview.rows.reduce((sum, row) => sum + row.member.direct_silver, 0));
  for (const {member} of preview.rows) {
    assert.equal(canonicalItemId(member.weapon_id), member.weapon_id);
    assert.ok(perSecond(member.damage, preview.elapsedMs) > 0);
    assert.ok(perSecond(member.healing, preview.elapsedMs) > 0);
  }
  for (const item of preview.feed) assert.equal(canonicalItemId(item.item_id), item.item_id);
  const local = preview.rows[0].member;
  const [clean] = partyRowsFor([{ ...local, damage: Infinity, healing: -1, estimated_silver: 0 }]);
  assert.deepEqual([clean.member.damage, clean.member.healing, clean.silver], [0, 0, preview.rows[0].silver]);
  assert.ok(local.damage > 0);
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test("an older IPC snapshot cannot overwrite live capture and late events stop on unmount", async () => {
  const applied = [];
  let receive, resolve, stopped = 0;
  const cleanup = listenWithSnapshot(
    async fn => { receive = fn; return () => stopped++; },
    () => new Promise(done => { resolve = done; }),
    (value, event) => applied.push([value, event]),
  );
  await flush();
  receive("new");
  resolve("stale");
  await flush();
  cleanup();
  receive("late");
  assert.deepEqual(applied, [["new", true]]);
  assert.equal(stopped, 1);
});

test("a listener registered after unmount is immediately released", async () => {
  let register, stopped = 0, reads = 0;
  const cleanup = listenWithSnapshot(
    () => new Promise(resolve => { register = resolve; }),
    async () => reads++,
    () => { throw new Error("late update"); },
  );
  cleanup();
  register(() => stopped++);
  await flush();
  assert.equal(stopped, 1);
  assert.equal(reads, 0);
});

test("party Top Damage and Top Healing copy formatters omit zero entries and stay independent", () => {
  const preview = createExampleParty(1_750_000_000_000);
  const withZeroMember = [
    ...preview.rows.map((r) => r.member),
    {
      player_id: null,
      player_name: "IdleScout",
      is_leader: false,
      role: "dps",
      weapon_id: null,
      damage: 0,
      healing: 0,
      direct_silver: 99_999,
      looted_items: [],
    },
  ];
  const dmgEs = formatPartyRankingCopyText(withZeroMember, "damage", preview.elapsedMs, "es");
  assert.equal(
    dmgEs,
    [
      "Top Daño · 598.500",
      "1. Kaelia — 281.160 (47,0% · 1.562 DPS)",
      "2. Valen — 234.900 (39,2% · 1.305 DPS)",
      "3. Rookfall — 47.340 (7,9% · 263 DPS)",
      "4. Aster — 28.620 (4,8% · 159 DPS)",
      "5. Sylva — 6.480 (1,1% · 36 DPS)",
    ].join("\n"),
  );
  assert.ok(!dmgEs.includes("IdleScout"));

  const healEn = formatPartyHealingCopy(withZeroMember, preview.elapsedMs, "en");
  assert.equal(
    healEn,
    [
      "Top Healing · 188,280",
      "1. Sylva — 188,280 (100.0% · 1,046 HPS)",
    ].join("\n"),
  );
  assert.ok(!healEn.includes("IdleScout"));
  assert.ok(!healEn.includes("Aster"));
  assert.ok(!healEn.includes("Valen"));
  assert.equal(
    formatPartyRankingCopyText(withZeroMember, "healing", preview.elapsedMs, "en"),
    healEn,
  );

  assert.equal(
    formatPartyHealingCopy(
      [{ ...withZeroMember[5] }],
      preview.elapsedMs,
      "es",
    ),
    "",
  );
});

test("formatPartyHealingCopy strictly isolates Healers in 12-player ZvZ and falls back cleanly when no Healer exists", () => {
  const zvz = createExampleParty(1_750_000_000_000, true);
  const members = zvz.rows.map((r) => r.member);

  // Support (Eira / Aster) must not carry healer-tier numbers in sample data.
  const eira = members.find((m) => m.player_name === "Eira");
  assert.ok(eira && eira.role === "support" && eira.healing < 5_000);

  // Dedicated Healers only: Míriel and Sylva (excluding Eira, Aster, Valen, tanks, DPS).
  const zvzHealEs = formatPartyHealingCopy(members, zvz.elapsedMs, "es");
  assert.equal(
    zvzHealEs,
    [
      "Top Curación · 412.190",
      "1. Míriel — 223.910 (54,3% · 178 HPS)",
      "2. Sylva — 188.280 (45,7% · 149 HPS)",
    ].join("\n"),
  );

  // Fallback when no player has role "healer" (e.g. all-DPS / unclassified brawl):
  // keeps >= 5% contributors and drops tiny self-heal noise.
  const brawlMembers = [
    {
      player_id: null, player_name: "BrawlerOne", is_leader: true, role: "dps",
      weapon_id: null, damage: 120_000, healing: 62_000, direct_silver: 0, looted_items: [],
    },
    {
      player_id: null, player_name: "OffSupport", is_leader: false, role: "unknown",
      weapon_id: null, damage: 40_000, healing: 37_000, direct_silver: 0, looted_items: [],
    },
    {
      player_id: null, player_name: "TinyRegen", is_leader: false, role: "dps",
      weapon_id: null, damage: 150_000, healing: 1_000, direct_silver: 0, looted_items: [],
    },
  ];
  const fallbackEs = formatPartyHealingCopy(brawlMembers, 60_000, "es");
  assert.equal(
    fallbackEs,
    [
      "Top Curación · 99.000",
      "1. BrawlerOne — 62.000 (62,6% · 1.033 HPS)",
      "2. OffSupport — 37.000 (37,4% · 617 HPS)",
    ].join("\n"),
  );
  assert.ok(!fallbackEs.includes("TinyRegen"));
});

test("IP fairness includes both 100-point boundaries and follows killer minus victim", () => {
  for (const invalid of [0, -1, Infinity, NaN]) {
    assert.equal(compareItemPower(invalid, 1300), null);
    assert.equal(compareItemPower(1300, invalid), null);
  }
  for (const delta of [-100, 0, 100]) {
    assert.deepEqual(compareItemPower(1300 + delta, 1300), { kind: "fair", delta });
  }
  assert.deepEqual(compareItemPower(1540, 1300), { kind: "higher", delta: 240 });
  assert.deepEqual(compareItemPower(1120, 1300), { kind: "lower", delta: -180 });
  assert.equal(compareItemPower(1401, 1300).kind, "higher");
  assert.equal(compareItemPower(1199, 1300).kind, "lower");
});

test("every Roaming member takes damage and tanks lead the frontline", () => {
  const { rows } = createExampleParty(1_750_000_000_000, true);
  assert.equal(rows.length, 12);
  assert.ok(rows.every(({ member }) => member.damage_taken > 0));
  const top = rows.sort((a, b) => b.member.damage_taken - a.member.damage_taken).slice(0, 3);
  assert.ok(top.every(({ member }) => member.role === "tank"));
});

test("live session preserves and propagates cross-character/server profileMismatch through mergeSession", () => {
  const base = normalizeLiveSession({
    status: "active",
    totalFame: 100,
    estimatedSilver: 500_000,
    detectedPlayerName: "giomarhuacho",
  });
  assert.equal(base.profileMismatch, null);

  const paused = normalizeLiveSession({
    status: "waiting",
    totalFame: 100,
    estimatedSilver: 500_000,
    detectedPlayerName: "giomarhuacho",
    profileMismatch: {
      detectedPlayerName: "IlIArthasIlI",
      detectedServer: "europe",
      activeProfileName: "giomarhuacho",
      activeServer: "americas",
    },
  });
  const merged = mergeSession(base, paused);
  assert.notEqual(merged, base);
  assert.deepEqual(merged.profileMismatch, {
    detectedPlayerName: "IlIArthasIlI",
    detectedServer: "europe",
    activeProfileName: "giomarhuacho",
    activeServer: "americas",
  });

  // Identical mismatch keeps referential stability; clearing it updates cleanly.
  assert.equal(mergeSession(merged, paused), merged);
  const resumed = mergeSession(merged, base);
  assert.equal(resumed.profileMismatch, null);
});

test("14-player loot uses item values plus silver and breaks ties by lowercase name", () => {
  const members = Array.from({ length: 14 }, (_, i) => ({
    player_name: i === 0 ? "zulu" : i === 1 ? "Alpha" : "player" + i,
    damage: 0, healing: 0, direct_silver: i === 0 ? 100 : 0,
    estimated_silver: 300000,
    looted_items: i === 1 ? [{ quantity: 2, estimated_unit_value: 50 }] : [],
  }));
  const rows = partyRowsFor(members);
  assert.equal(rows.reduce((sum, row) => sum + row.silver, 0), 200);
  for (const metric of ["damage", "healing", "damage_taken", "silver"]) {
    const rank = rows.map(({ member, silver }) => ({
      name: member.player_name, value: metric === "silver" ? silver : member[metric],
    }));
    const sorted = [...rank].sort(compareRanking);
    assert.deepEqual(rank.reverse().sort(compareRanking), sorted);
    assert.equal(sorted[0].name, "Alpha");
    if (metric === "silver") assert.equal(sorted[1].name, "zulu");
  }
});

test("World Boss and ZvZ retain 2000 pickups and render only the live window", async () => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const vite = await createServer({
    configFile: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true }, esbuild: { jsx: "automatic" },
  });
  try {
    const { PartyWorkspace, rankParty, rankingTotal } = await vite.ssrLoadModule("/src/components/PartyWorkspace.tsx");
    const { exampleChest, createZvZParty } = await vite.ssrLoadModule("/src/lib/zvzExample.ts");
    const example = createZvZParty();
    assert.equal(example.rows.length, 12);
    assert.ok(rankParty(example.rows, "fame").every(row => row.value > 0 && !row.estimated));
    const renderFame = pvp => renderToStaticMarkup(createElement(PartyWorkspace, {
      ...example, language: "es", initialMode: "fame", pvp,
    }));
    const fame = renderFame();
    assert.doesNotMatch(fame, /Est. 0/);
    const copy = fame.split("<button").find(part => part.split("</button>")[0].includes("Copiar Fama"));
    assert.ok(copy && !copy.split(">")[0].includes(" disabled="));
    const healers = example.rows.filter(row => row.member.role === "healer");
    const subtotal = rankingTotal(rankParty(healers, "silver"));
    assert.equal(subtotal, healers.reduce((sum, row) => sum + row.silver, 0));
    assert.ok(subtotal > 0 && subtotal < example.silver);
    assert.match(renderFame({ zvz: true }), /Inicia una sesión de combate/);
    assert.match(renderFame({ zvz: true, server: "europe", player: "x", since: 1 }), /Consultando bajas/);
    for (const players of [14, 80]) {
      const party = stressParty(players, 2000);
      const members = party.rows.map(row => row.member);
      const modes = ["damage", "healing", "damage_taken", "silver", "fame"];
      function update() {
        const rows = partyRowsFor(members);
        return modes.map(mode => rankParty(rows, mode));
      }
      const rankings = update();
      assert.ok(rankings[4].every(row => row.value > 0));
      for (const list of rankings) {
        assert.equal(list.length, players);
        assert.ok(list.every(row => Number.isFinite(row.value) && row.value >= 0));
        assert.deepEqual(list, [...list].reverse().sort(compareRanking));
      }
      const direct = members.reduce((sum, m) => sum + m.direct_silver, 0);
      assert.equal(new Set(party.feed.map(item => item.id)).size, 2000);
      assert.equal(party.silver, direct + party.feed.reduce((sum, item) => sum + item.total_price, 0));
      assert.equal(rankings[3].reduce((sum, row) => sum + row.value, 0), party.silver);
      const html = renderToStaticMarkup(createElement(PartyWorkspace, { ...party, language: "en", initialMode: "silver" }));
      const live = html.split("Live loot</h2>")[1].split("</ul>")[0];
      assert.equal(live.match(/<li\b/g)?.length, 150);
      assert.equal(exampleChest("en", party).feed.length, 2000);
      for (let i = 0; i < 10; i++) update();
      const cpu = process.cpuUsage();
      const times = Array.from({ length: 50 }, () => {
        members[0].damage++;
        const start = performance.now();
        update();
        return performance.now() - start;
      }).sort((a, b) => a - b);
      console.log(players, "players, five rankings ms p50/p95/max", times[24], times[47], times[49]);
      const { user, system } = process.cpuUsage(cpu);
      console.log("CPU ms/update", (user + system) / 50000, "Node peak RSS KiB", process.resourceUsage().maxRSS);
      assert.ok(times[49] < (process.env.CI ? 80 : 5));
    }
  } finally {
    await vite.close();
  }
});

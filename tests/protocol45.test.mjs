import test from "node:test";
import assert from "node:assert/strict";
import { mergeSession, normalizeLiveSession, sessionEconomy } from "../src/lib/session.ts";
import { invokeWeb } from "../src/lib/webAdapter.ts";

test("protocol snapshot keeps resolved content, fixed-point details and personal net", () => {
  const snapshot = normalizeLiveSession({
    zoneName: "Abadía de Knightfall", zoneId: "@MISTSDUNGEON@instance",
    zoneParentId: "4314", contentType: "knightfall_abbey", estimatedSilver: 95,
    silverSpent: { taxes: 5, withheld: 5, repairs: 60, auto_respec: 40 },
    respec: { balanceFp: 10_000_000, gainedFp: 300_000, paidSilverFp: 400_000 },
    silverPickups: {
      preTaxFp: 1_000_001, netFp: 950_000, clusterTaxFp: 15_001,
      guildTaxFp: 30_000, alliancePenaltyFp: 5_000, premium: true,
    },
    marketMailIncome: 935, marketMailSpent: 2055, marketMailCount: 2,
  });
  assert.equal(snapshot.zoneParentId, "4314");
  assert.equal(snapshot.contentType, "knightfall_abbey");
  assert.equal(snapshot.silverPickups.clusterTaxFp, 15_001);
  assert.equal(snapshot.respec.paidSilverFp, 400_000);
  assert.deepEqual(sessionEconomy(snapshot), { earned: 1035, spent: 2160, net: -1125 });
  const next = { ...snapshot, contentType: "mists" };
  assert.equal(mergeSession(snapshot, next).contentType, "mists");
  assert.equal(mergeSession(snapshot, { ...snapshot, marketMailCount: 3 }).marketMailCount, 3);
});

test("web and legacy payloads default to an empty protocol snapshot", async () => {
  const legacy = normalizeLiveSession({});
  const mock = await invokeWeb("cmd_get_live_session_state");
  assert.deepEqual(normalizeLiveSession(mock), legacy);
  assert.equal(legacy.contentType, null);
  assert.equal(legacy.zoneId, null);
  const monthly = await invokeWeb("cmd_get_farming_month");
  assert.deepEqual([monthly.market_mail_net, monthly.market_mail_net_total], [0, 0]);
});

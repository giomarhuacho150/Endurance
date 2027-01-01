import { matchCustody } from "./lootState.ts";
import { observeParty } from "./partyHistory.ts";
import { listenWithSnapshot } from "./liveSnapshot.ts";
import { normalizeLiveSession, mergeSession, sessionEconomy, subscribeCombatLootUpdates,
  subscribeLiveSessionUpdates, type LiveLootHighlight, type LiveSessionState } from "./session.ts";
import type { ProfitDay, ProfitDays } from "./farmingMonth.ts";
import { api } from "./tauri.ts";
import type { AlbionServer, CombatLootLiveUpdate } from "../types/endurance";

type PartyFrame = { live: CombatLootLiveUpdate; history: ReturnType<typeof observeParty> };
type CaptureFrame = { session?: LiveSessionState; party?: PartyFrame };
type ProfileLedger = {
  archived: Record<string, ProfitDay>;
  active?: {
    start: number;
    custody: LiveLootHighlight[];
    wallet: Record<string, number>;
    walletTotal: number;
  };
};
const storagePrefix = "endurance.personal-profit.v1.";
const profiles = new Map<string, ProfileLedger>();
const emptyCustody: LiveLootHighlight[] = [];
let frame: CaptureFrame = {};
let profileKey = "";
let playerName = "";
let revision = 0;
const listeners = new Set<(update: CaptureFrame, event: boolean) => void>();
const profitListeners = new Set<() => void>();

export function subscribeCapture(listener: (update: CaptureFrame, event: boolean) => void) {
  listeners.add(listener);
  listener(frame, false);
  return () => { listeners.delete(listener); };
}
export const profitRevision = () => revision;
export function subscribeProfit(listener: () => void) {
  profitListeners.add(listener);
  return () => { profitListeners.delete(listener); };
}

function notifyProfit() {
  revision++;
  profitListeners.forEach(listener => listener());
}

function keyFor(server: AlbionServer, player: string) {
  return JSON.stringify([server, player.trim().toLowerCase()]);
}

function getLedger(key: string): ProfileLedger {
  const cached = profiles.get(key);
  if (cached) return cached;
  const empty: ProfileLedger = { archived: {} };
  try {
    const raw = localStorage.getItem(storagePrefix + key);
    const stored = raw ? JSON.parse(raw) as ProfileLedger : empty;
    if (!stored.archived || typeof stored.archived !== "object" ||
        (stored.active && (!Array.isArray(stored.active.custody) || !stored.active.wallet))) return empty;
    profiles.set(key, stored);
    return stored;
  } catch {
    return empty;
  }
}

function activeDays(active: ProfileLedger["active"], archived: Record<string, ProfitDay>): ProfitDays {
  const days = { ...archived };
  const add = (day: string, custody: number, wallet: number) => {
    const existing = days[day];
    days[day] = { custody: (existing?.custody ?? 0) + custody, wallet: (existing?.wallet ?? 0) + wallet };
  };
  if (active) {
    for (const item of active.custody) {
      if (item.pickedAtMs) add(new Date(item.pickedAtMs).toISOString().slice(0, 10), item.estimatedSilver, 0);
    }
    for (const [day, net] of Object.entries(active.wallet)) add(day, 0, net);
  }
  return days;
}

export function readProfitDays(server: AlbionServer, player: string) {
  const ledger = getLedger(keyFor(server, player));
  return activeDays(ledger.active, ledger.archived);
}

export function readCustody(server: AlbionServer, player: string, start: number | null) {
  const active = getLedger(keyFor(server, player)).active;
  return active?.start === start ? active.custody : emptyCustody;
}

function recordProfit() {
  const { session, party } = frame;
  if (!profileKey || !session?.startedAt || session.profileMismatch ||
      (session.detectedPlayerName && session.detectedPlayerName.toLowerCase() !== playerName)) return;
  const ledger = getLedger(profileKey);
  const old = ledger.active;
  const previous = old?.start === session.startedAt ? old : undefined;
  const wallet = session.silverSpent;
  // Farming includes net silver pickups. Wallet transactions are tracked separately.
  const walletTotal = (wallet.tradeReceived ?? 0) + (wallet.saleNet ?? 0) + (wallet.saleTax ?? 0) +
    wallet.withheld - sessionEconomy({ ...session, marketMailSpent: 0 }).spent;
  const walletDelta = walletTotal - (previous?.walletTotal ?? 0);
  const custody = new Map((previous?.custody ?? []).map(item => [item.id, item]));
  let changed = false;
  const matches = party ? matchCustody(session, party.live.party_members ?? [], party.history.feed, playerName) : [];
  for (const item of [...matches, ...session.recentPickups.filter(item => custody.has(item.id))]) {
    const prior = custody.get(item.id);
    if (!prior || prior.estimatedSilver !== item.estimatedSilver || prior.itemId !== item.itemId) {
      changed = true;
      custody.set(item.id, item);
    }
  }
  if (!changed && !walletDelta && !(old && !previous)) return;
  const day = new Date().toISOString().slice(0, 10);
  const walletDays = { ...previous?.wallet };
  if (walletDelta) walletDays[day] = (walletDays[day] ?? 0) + walletDelta;
  const next = {
    archived: previous ? ledger.archived : activeDays(old, ledger.archived),
    active: { start: session.startedAt, custody: [...custody.values()], wallet: walletDays, walletTotal },
  };
  profiles.set(profileKey, next);
  try {
    const stored = localStorage.getItem(storagePrefix + profileKey);
    // Keep an unreadable record available for recovery.
    if (stored) JSON.parse(stored);
    localStorage.setItem(storagePrefix + profileKey, JSON.stringify(next));
  } catch {
    // The current session remains available in memory.
  }
  notifyProfit();
}

export function startLootCapture(server: AlbionServer, player: string | null) {
  playerName = player?.trim().toLowerCase() ?? "";
  profileKey = playerName ? keyFor(server, playerName) : "";
  frame = {};
  let farmingRefresh: ReturnType<typeof setTimeout> | undefined;
  const stopSession = listenWithSnapshot(subscribeLiveSessionUpdates,
    async () => normalizeLiveSession(await api.getLiveSessionState()), (session, event) => {
      if (session.server && session.server !== server) return;
      const previous = frame.session;
      frame = { ...frame, session: previous ? mergeSession(previous, session) : session };
      if (previous?.profileMismatch !== frame.session?.profileMismatch ||
          previous?.detectedPlayerName !== frame.session?.detectedPlayerName ||
          previous?.recentPickups !== frame.session?.recentPickups ||
          previous?.silverSpent !== frame.session?.silverSpent) recordProfit();
      if (previous?.startedAt !== session.startedAt ||
          previous?.marketMailCount !== session.marketMailCount) notifyProfit();
      else if (previous?.estimatedSilver !== session.estimatedSilver && !farmingRefresh) {
        farmingRefresh = setTimeout(() => {
          farmingRefresh = undefined;
          notifyProfit();
        }, 500);
      }
      listeners.forEach(listener => listener({ session: frame.session }, event));
    });
  const stopParty = listenWithSnapshot(subscribeCombatLootUpdates, api.getCombatLootLiveState, (live, event) => {
    const previous = frame.party;
    const history = observeParty(live);
    const party = { live, history };
    frame = { ...frame, party };
    if (history !== previous?.history) recordProfit();
    listeners.forEach(listener => listener({ party }, event));
  });
  return () => { stopSession(); stopParty(); clearTimeout(farmingRefresh); };
}

export function replaceLootCapture(session: LiveSessionState, live: CombatLootLiveUpdate) {
  frame = { session, party: { live, history: observeParty(live) } };
  recordProfit();
  notifyProfit();
}

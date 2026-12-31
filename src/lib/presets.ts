import type { SplitParticipantInputRow } from "./splitReceipt";
import type { ActivityProfile, SplitParticipantRole } from "../types/endurance";

export const ACTIVITIES = [
  "tracking", "ganking", "avalonian", "world_boss", "castles", "zvz", "static_dungeon",
] as const satisfies readonly ActivityProfile[];

// Only workflow and economic choices belong to a preset. Changing activities
// must leave every imported name, role and individual adjustment intact.
export const PRESETS = {
  tracking: { hint: "trackingWorkflow", reserveBps: 0, scouts: false, bags: true, objectives: false },
  ganking: { hint: "gankingWorkflow", reserveBps: 0, scouts: true, bags: false, objectives: false },
  avalonian: { hint: "avaWorkflow", reserveBps: 0, scouts: true, bags: true, objectives: false },
  world_boss: { hint: "bossWorkflow", reserveBps: 0, scouts: true, bags: false, objectives: false },
  castles: { hint: "castleWorkflow", reserveBps: 0, scouts: false, bags: true, objectives: true },
  zvz: { hint: "ctaWorkflow", reserveBps: 10_000, scouts: false, bags: false, objectives: true },
  static_dungeon: { hint: "dungeonWorkflow", reserveBps: 0, scouts: false, bags: false, objectives: false },
} as const satisfies Record<ActivityProfile, {
  hint: string; reserveBps: number; scouts: boolean; bags: boolean; objectives: boolean;
}>;

export function guildDepositOnly(tax: { kind: "percent"; bps: number } | { kind: "fixed" }) {
  return tax.kind === "percent" && tax.bps === 10_000;
}

export function buildInitialRoster(
  names: string[] | undefined,
): SplitParticipantInputRow[] {
  if (!names || names.length === 0) return [];
  const seen = new Set<string>();
  const out: SplitParticipantInputRow[] = [];
  for (const raw of names) {
    const clean = raw.trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: key,
      name: clean,
      role: "member",
      penaltyKind: "none",
      penaltyValue: 0,
      penaltyReason: "",
    });
  }
  return out;
}

// Count is explicitly entered by the officer. Preserve existing roles, fines
// and bag balances when a carrier or other looters are already present.
export function addUnnamedPlayers(
  roster: SplitParticipantInputRow[], count: number, label: string, role: SplitParticipantRole,
): SplitParticipantInputRow[] {
  if (!Number.isSafeInteger(count) || count <= 0) return roster;
  const taken = new Set(roster.map((p) => p.id));
  const names: string[] = [];
  for (let i = 1; names.length < count; ++i) {
    const name = label + " " + i;
    if (!taken.has(name.toLowerCase())) names.push(name);
  }
  return roster.concat(buildInitialRoster(names).map((row) => ({ ...row, role })));
}

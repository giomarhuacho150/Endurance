// Inputs cross the IPC and localStorage boundaries. Keep invalid samples out
// of meters, including CSS transforms and the chart coordinates.
export function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function fraction(value: number, total: number): number {
  return nonNegative(total) ? Math.min(1, nonNegative(value) / total) : 0;
}

export function perSecond(total: number, elapsedMs: number): number {
  if (!nonNegative(elapsedMs)) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round((nonNegative(total) * 1000) / elapsedMs));
}

export function computeHourlyRate(total: number, elapsedMs: number): number | null {
  if (nonNegative(elapsedMs) < 60_000) return null;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round((nonNegative(total) * 3_600_000) / elapsedMs));
}

export function equalShare(silver: number, count: number) {
  if (!Number.isSafeInteger(count) || count <= 0 ||
      !Number.isSafeInteger(silver) || silver < 0) return null;
  return { each: Math.floor(silver / count), remainder: silver % count };
}

// Always compare the killer against the victim, even in a death report.
export function compareItemPower(killer: number, victim: number) {
  if (!nonNegative(killer) || !nonNegative(victim)) return null;
  const delta = killer - victim;
  if (Math.abs(delta) <= 100) return { kind: "fair", delta } as const;
  return { kind: delta > 0 ? "higher" : "lower", delta } as const;
}

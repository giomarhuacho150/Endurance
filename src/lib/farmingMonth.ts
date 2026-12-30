export function utcMonth(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 7);
}

export function shiftMonth(month: string, offset: number) {
  const first = new Date(month + "-01T00:00:00Z");
  return utcMonth(first.setUTCMonth(first.getUTCMonth() + offset));
}

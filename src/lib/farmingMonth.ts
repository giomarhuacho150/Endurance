export function utcMonth(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 7);
}

export function shiftMonth(month: string, offset: number) {
  const first = new Date(month + "-01T00:00:00Z");
  return utcMonth(first.setUTCMonth(first.getUTCMonth() + offset));
}

export type ProfitDay = { custody: number; wallet: number };
export type ProfitDays = Readonly<Record<string, ProfitDay>>;

export function personalProfit(gross: number, days: ProfitDays, month?: string) {
  let custody = 0;
  let net = gross;
  for (const [day, adjustment] of Object.entries(days)) {
    if (month && day.slice(0, 7) !== month) continue;
    custody += adjustment.custody;
    net += adjustment.wallet - adjustment.custody;
  }
  return { net, custody };
}

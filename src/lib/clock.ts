const clocks = {
  local: [
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }),
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }),
  ],
  utc: [
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }),
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "UTC" }),
  ],
};

export function formatClock(date: Date | number | null, options: { utc?: boolean; seconds?: boolean } = {}) {
  if (date === null || !Number.isFinite(Number(date))) return "—";
  return clocks[options.utc ? "utc" : "local"][options.seconds ? 1 : 0].format(date);
}

export function formatUtcStamp(date: Date, separator = " ") {
  return date.toISOString().slice(0, 10) + separator + formatClock(date, { utc: true }) + " UTC";
}

export function formatRecordedClock(text: string) {
  return text.replace(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)\b/gi,
    (_match, hour, minute, seconds, period) => {
      const date = new Date(Date.UTC(2000, 0, 1, Number(hour) % 12 + (period.toUpperCase() === "PM" ? 12 : 0),
        Number(minute), Number(seconds ?? 0)));
      return formatClock(date, { utc: true, seconds: seconds !== undefined });
    });
}

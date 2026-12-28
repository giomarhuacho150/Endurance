import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ClipboardList,
  Copy,
  Download,
  PackageOpen,
} from "lucide-react";
import { formatSilver } from "../lib/i18n";
import { api } from "../lib/tauri";
import { buildEnchantedItemId } from "../lib/albionItems";
import {
  copyAuditCard,
  downloadAuditCard,
  type AuditCardData,
} from "../lib/auditCard";
import type { ReceiptMissingPlayer } from "../lib/splitReceipt";
import type {
  ActivityProfile,
  AuditItemRecord,
  AuditReport,
  ChestParseResult,
  Language,
  PartyLootFeedItem,
} from "../types/pandora";
import {
  auditPendingReturns,
  auditPeriods,
  parseAuditLog,
  pickupsSince,
  reviewPartyChest,
  type AuditWindow,
  type PartyAuditSource,
} from "../lib/partyAudit";
import { AlbionItemIcon } from "./AlbionItemIcon";

export interface SplitChestSnapshot extends PartyAuditSource {
  raw: string;
  filter: AuditWindow;
  feed: PartyLootFeedItem[];
  activity: ActivityProfile;
}

const activities = [
  ["world_boss", "World Boss", "World Boss"],
  ["avalonian", "Avaloniana", "Avalonian"],
  ["static_dungeon", "Estática", "Static dungeon"],
  ["ganking", "Roaming / PvP", "Roaming / PvP"],
  ["zvz", "Castillo / CTA", "Castle / CTA"],
  ["tracking", "Rastreo", "Tracking"],
  ["custom", "Personalizada", "Custom"],
] as const;

const statuses = [
  ["Pendiente", "Pending", "#EC818A"],
  ["Con pérdidas", "With losses", "#D4D4D8"],
  ["Limpio", "Clear", "#65C89C"],
] as const;

function itemName(item: { item_name: string; enchantment: number }) {
  const name = item.item_name.trim();
  return item.enchantment && !name.endsWith("." + item.enchantment)
    ? name + " ." + item.enchantment
    : name;
}

function itemSummary(item: AuditItemRecord, es: boolean, cta: boolean) {
  if (cta) return (es ? "Recogido" : "Picked up") + " ×" + item.quantity_looted;
  if (!item.quantity_looted && item.quantity_missing && item.quantity_withdrawn)
    return (
      (es ? "Retirada neta" : "Net withdrawal") + " ×" + item.quantity_missing
    );
  return (
    [
      item.quantity_looted &&
        (es ? "Recogido" : "Picked up") + " ×" + item.quantity_looted,
      item.quantity_deposited &&
        (es ? "Depositado" : "Deposited") + " ×" + item.quantity_deposited,
      item.quantity_resolved &&
        (es ? "Devuelto" : "Returned") + " ×" + item.quantity_resolved,
      item.quantity_lost_on_death &&
        (es ? "Perdido al morir" : "Lost on death") +
          " ×" +
          item.quantity_lost_on_death,
      item.quantity_missing &&
        (es ? "Pendiente" : "Missing") + " ×" + item.quantity_missing,
    ]
      .filter(Boolean)
      .join(" · ") || (es ? "Sin movimiento neto" : "No net change")
  );
}

function ctaStart({ period, time, first }: AuditWindow, latest: number) {
  if (period === "session" || period === "all") return first ?? NaN;
  if (period !== "manual") return latest - Number(period) * 60_000;
  const start = Date.parse(
    new Date(latest).toISOString().slice(0, 10) + "T" + time + ":00Z",
  );
  return start > latest ? start - 86400000 : start;
}

function byPlayer<T extends { player_name: string }>(entries: T[]) {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = entry.player_name.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

export const SplitChest = memo(function SplitChest({
  active,
  chest,
  language,
  onReturn,
}: {
  active: boolean;
  chest: SplitChestSnapshot;
  language: Language;
  onReturn: (pending?: ReceiptMissingPlayer[]) => void;
}) {
  const es = language === "es";
  const paste = useRef<HTMLTextAreaElement>(null);
  const [raw, setRaw] = useState(chest.raw);
  const [filter, setFilter] = useState<AuditWindow>(() =>
    chest.raw
      ? chest.filter
      : {
          ...chest.filter,
          period: chest.filter.first === null ? "all" : "session",
        },
  );
  const [activity, setActivity] = useState<ActivityProfile | "custom">(
    chest.activity,
  );
  const [custom, setCustom] = useState("");
  const [cta, setCta] = useState(false);
  const [deaths, setDeaths] = useState(chest.deaths);
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<{
    report?: AuditReport;
    message?: string;
    start?: string;
  }>();
  const [catalog, setCatalog] = useState<Record<string, string>>({});
  const report = result?.report;
  const hasLog = !!raw.trim();
  const invalidTime =
    filter.period === "manual" &&
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(filter.time);
  const rows = useMemo(
    () =>
      chest.members
        .flatMap((member) =>
          member.looted_items.map((item) => ({
            ...item,
            player: member.player_name,
            silver: item.quantity * item.estimated_unit_value,
          })),
        )
        .sort((a, b) => b.silver - a.silver),
    [chest],
  );
  const qualities = useMemo(
    () =>
      new Map(
        rows.map((row) => [
          row.player.toLowerCase() + ":" + row.item_id,
          row.quality,
        ]),
      ),
    [rows],
  );
  const lens = cta
    ? es
      ? "Control sin loot (CTA)"
      : "No-loot check (CTA)"
    : es
      ? "Revisión de depósito (Split)"
      : "Deposit review (Split)";
  const title =
    activity === "custom"
      ? custom.trim()
      : activities.find(([key]) => key === activity)?.[es ? 1 : 2];
  const period = auditPeriods.find(([key]) => key === filter.period)?.[
    es ? 1 : 2
  ];
  const context = [
    title,
    lens,
    result?.start ? (es ? "Desde " : "Since ") + result.start + " UTC" : period,
  ]
    .filter(Boolean)
    .join(" · ");

  useEffect(() => {
    if (!active || cta) return;
    paste.current?.focus();
    paste.current?.select();
  }, [active, cta]);

  useEffect(() => {
    if (!active || cta) return;
    function onPaste(event: ClipboardEvent) {
      if (
        event.target instanceof HTMLInputElement ||
        event.target === paste.current
      )
        return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text?.trim()) return;
      event.preventDefault();
      if (text !== raw) {
        setResult(undefined);
        setRaw(text);
      }
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, cta, raw]);

  useEffect(() => {
    if (!active || invalidTime || (!cta && !hasLog)) return;
    let cancelled = false;
    async function check() {
      let parsed: ChestParseResult;
      let start: number;
      if (cta) {
        const latest = rows.reduce(
          (n, row) => Math.max(n, Date.parse(row.timestamp_utc) || 0),
          0,
        );
        start = ctaStart(filter, latest);
        parsed = {
          entries: [],
          warnings: [],
          detected_language: language,
          total_deposits: 0,
          total_withdrawals: 0,
        };
      } else {
        parsed = await parseAuditLog(raw, filter);
        if (cancelled) return;
        if (!parsed.entries.length) {
          setResult({
            message: es
              ? "No hay movimientos válidos en este periodo."
              : "No valid movements in this period.",
          });
          return;
        }
        const stamp = parsed.time_filter?.window_start_utc;
        start = stamp ? Date.parse(stamp.replace(" ", "T") + "Z") : NaN;
      }
      const members =
        filter.period === "session" || filter.period === "all"
          ? chest.members
          : pickupsSince(chest.members, chest.feed, start);
      const report = await reviewPartyChest(
        parsed,
        {
          ...chest,
          members,
          deaths: cta ? [] : deaths,
          resolutions: cta ? [] : chest.resolutions,
        },
        language,
      );
      if (cancelled) return;
      setResult({
        report,
        start: Number.isFinite(start)
          ? new Date(start).toISOString().slice(0, 16).replace("T", " ")
          : undefined,
        message:
          parsed.warnings.length || parsed.time_filter?.undated_entries
            ? es
              ? "Algunas líneas no se pudieron fechar o comprobar."
              : "Some entries could not be dated or verified."
            : undefined,
      });
    }
    const timer = setTimeout(
      () =>
        check().catch(() => {
          if (!cancelled)
            setResult({
              message: es
                ? "No se pudo completar la revisión."
                : "Could not complete the review.",
            });
        }),
      150,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    active,
    cta,
    hasLog,
    raw,
    filter,
    invalidTime,
    chest,
    deaths,
    rows,
    language,
    es,
  ]);

  // A standalone chest log has localized names, not canonical IDs. Resolve only exact matches.
  useEffect(() => {
    if (!active || !report) return;
    let cancelled = false;
    const names = [
      ...new Set(
        [
          ...report.items.filter((i) => !i.item_id),
          ...report.suspicious_withdrawals,
        ].map((i) => i.item_name),
      ),
    ];
    async function resolve() {
      for (let i = 0; i < names.length && !cancelled; i += 6) {
        const pairs = await Promise.all(
          names.slice(i, i + 6).map(async (name) => {
            const hits = await api
              .searchMarketCatalog(name, null, 6)
              .catch(() => []);
            const hit = hits.find((item) =>
              [item.name_es, item.name_en].some(
                (n) => n.toLowerCase() === name.toLowerCase(),
              ),
            );
            return [name, hit?.item_id ?? ""];
          }),
        );
        if (!cancelled)
          setCatalog((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
      }
    }
    void resolve();
    return () => {
      cancelled = true;
    };
  }, [active, report]);

  const groups = useMemo(() => {
    if (!report) return [];
    const names = new Map<string, string>();
    // CTA coverage includes only the detected roster, including players with zero pickups.
    if (cta)
      for (const member of chest.members)
        names.set(member.player_name.toLowerCase(), member.player_name);
    for (const entry of [...report.players, ...report.suspicious_withdrawals])
      names.set(entry.player_name.toLowerCase(), entry.player_name);
    const players = new Map(
      report.players.map((p) => [p.player_name.toLowerCase(), p]),
    );
    const itemsByPlayer = byPlayer(report.items);
    // Standalone logs already contain each net withdrawal as an item.
    const withdrawalsByPlayer = byPlayer(
      report.merge_summary.total_raw_events
        ? report.suspicious_withdrawals
        : [],
    );
    const grouped = Array.from(names, ([key, name]) => {
      const player = players.get(key);
      const withdrawals = withdrawalsByPlayer.get(key) ?? [];
      const items = itemsByPlayer.get(key) ?? [];
      const pending = cta ? player?.total_looted : player?.total_missing;
      const status =
        pending || withdrawals.length ? 0 : player?.total_lost_on_death ? 1 : 2;
      return { name, player, items, withdrawals, status };
    });
    return statuses.map((_, i) => grouped.filter((row) => row.status === i));
  }, [report, chest, cta]);

  async function share(card: AuditCardData, png: boolean) {
    try {
      const ok = await (png ? downloadAuditCard(card) : copyAuditCard(card));
      if (!ok) throw new Error();
      setNotice(
        png
          ? es
            ? "Tarjeta descargada"
            : "Card downloaded"
          : es
            ? "Aviso copiado"
            : "Copied",
      );
    } catch {
      setNotice(
        es ? "No se pudo exportar la tarjeta." : "Could not export the card.",
      );
    }
  }

  function changeWindow(patch: Partial<AuditWindow>) {
    setResult(undefined);
    setFilter({ ...filter, ...patch });
  }
  const input = "wl-input h-11 min-w-0 w-full rounded-lg px-3";
  const empty =
    "flex flex-1 flex-col items-center justify-center gap-3 text-center text-[13px] text-zinc-400";
  const field =
    "flex min-w-0 flex-col gap-1.5 text-xs font-medium text-zinc-400";
  return (
    <div
      hidden={!active}
      id="studio-panel-1"
      role="tabpanel"
      aria-labelledby="studio-tab-1"
      className="grid min-h-0 flex-1 grid-cols-[minmax(0,42fr)_minmax(0,58fr)]"
    >
      <section className="flex min-h-0 flex-col gap-4 overflow-y-auto border-r border-white/[0.08] bg-[#111114] p-5 2xl:gap-6 2xl:p-7">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.55fr)] gap-3">
          <label className={field}>
            {es ? "Actividad" : "Activity"}
            <select
              className={input}
              value={activity}
              onChange={(e) => setActivity(e.target.value as typeof activity)}
            >
              {activities.map(([key, sp, en]) => (
                <option key={key} value={key}>
                  {es ? sp : en}
                </option>
              ))}
            </select>
          </label>
          <label className={field}>
            {es ? "Periodo" : "Period"}
            <select
              className={input}
              value={filter.period}
              onChange={(e) =>
                changeWindow({
                  period: e.target.value as AuditWindow["period"],
                })
              }
            >
              {auditPeriods.map(([key, sp, en]) => (
                <option
                  key={key}
                  value={key}
                  disabled={key === "session" && filter.first === null}
                >
                  {es ? sp : en}
                </option>
              ))}
            </select>
          </label>
          {activity === "custom" && (
            <input
              className={input}
              placeholder={es ? "Actividad" : "Activity"}
              aria-label={es ? "Nombre de actividad" : "Activity name"}
              maxLength={70}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          )}
          {filter.period === "manual" && (
            <label className="col-start-2 flex items-center gap-3 text-xs text-zinc-300">
              UTC
              <input
                type="text"
                placeholder="HH:MM"
                maxLength={5}
                aria-label="HH:MM UTC"
                className={input}
                value={filter.time}
                onChange={(e) => changeWindow({ time: e.target.value })}
              />
            </label>
          )}
        </div>
        {!cta && (
          <label className={field}>
            {es ? "Registro del cofre" : "Chest log"}
            <textarea
              ref={paste}
              value={raw}
              aria-label={es ? "Registro del cofre" : "Chest log"}
              className="wl-input h-[clamp(84px,13vh,140px)] resize-none rounded-lg p-3"
              placeholder={
                es
                  ? "Pega aquí el registro de Albion con Ctrl+V"
                  : "Paste your Albion log here with Ctrl+V"
              }
              onChange={(e) => {
                if (e.target.value !== raw) {
                  setResult(undefined);
                  setRaw(e.target.value);
                }
              }}
            />
          </label>
        )}
        <header className="flex items-center justify-between border-t border-white/[0.08] pt-4">
          <h2 className="text-[17px] font-semibold">
            {es ? "Botín del grupo" : "Party loot"}
          </h2>
          {!!rows.length && (
            <span className="font-display text-lg font-semibold text-[#D4B475]">
              {formatSilver(
                rows.reduce((sum, row) => sum + row.silver, 0),
                language,
              )}{" "}
              <span className="text-xs text-zinc-400">
                {es ? "plata" : "silver"}
              </span>
            </span>
          )}
        </header>
        {!rows.length ? (
          <div className={empty}>
            <PackageOpen size={32} strokeWidth={1.4} />
            <strong className="text-base text-zinc-200">
              {es ? "Sin botín registrado" : "No recorded loot"}
            </strong>
            <p className="max-w-80">
              {es
                ? "Abre el reparto desde una sesión de grupo para comparar lo recogido."
                : "Start a split from a party session to compare pickups."}
            </p>
          </div>
        ) : (
          <ul className="min-h-24 flex-1 divide-y divide-white/[0.08] overflow-y-auto">
            {active &&
              rows.map((row, i) => (
                <li
                  className="wl-defer flex items-center gap-3 py-2 text-[13px] [contain-intrinsic-block-size:auto_56px]"
                  key={i}
                >
                  <AlbionItemIcon
                    itemId={row.item_id}
                    quality={row.quality}
                    size={36}
                  />
                  <div className="min-w-0 flex-1">
                    <div
                      className="truncate font-semibold"
                      title={es ? row.name_es : row.name_en}
                    >
                      {itemName({
                        ...row,
                        item_name: es ? row.name_es : row.name_en,
                      })}
                    </div>
                    <span className="text-xs text-zinc-400">{row.player}</span>
                  </div>
                  <span className="text-zinc-300">×{row.quantity}</span>
                  <strong className="font-display w-24 text-right">
                    {row.silver ? formatSilver(row.silver, language) : "—"}
                  </strong>
                </li>
              ))}
          </ul>
        )}
      </section>
      <section className="flex min-h-0 flex-col gap-4 p-5 2xl:gap-5 2xl:p-7">
        <div className="grid shrink-0 grid-cols-2 rounded-lg border border-white/[0.08] bg-[#111114] p-1">
          {[
            es ? "Revisión de depósito (Split)" : "Deposit review (Split)",
            es ? "Control sin loot (CTA)" : "No-loot check (CTA)",
          ].map((text, i) => (
            <button
              type="button"
              className="rounded-md py-2.5 text-[13px] font-semibold text-zinc-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white"
              key={text}
              aria-pressed={cta === !!i}
              onClick={() => {
                if (cta !== !!i) {
                  setCta(!!i);
                  setResult(undefined);
                  setNotice("");
                }
              }}
            >
              {text}
            </button>
          ))}
        </div>
        {invalidTime ? (
          <p role="status" className={empty}>
            {es ? "Indica una hora UTC válida." : "Enter a valid UTC time."}
          </p>
        ) : !cta && !hasLog ? (
          <div className={empty}>
            <ClipboardList size={34} strokeWidth={1.4} />
            <h3 className="text-lg font-semibold text-white">
              {es ? "Esperando el registro" : "Waiting for the log"}
            </h3>
            <p className="max-w-80">
              {es
                ? "Pega los movimientos del cofre que usó el grupo para revisar cada depósito."
                : "Paste the party chest log to review each deposit."}
            </p>
          </div>
        ) : cta && !chest.members.length ? (
          <p className={empty}>
            {es
              ? "El control sin loot requiere una sesión de grupo."
              : "No-loot checks require a party session."}
          </p>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto pr-2">
            <p role="status" className="mb-3 text-xs text-zinc-400">
              {!result
                ? es
                  ? "Comprobando…"
                  : "Checking…"
                : (result.message ?? context)}
            </p>
            {active &&
              groups.map((group, index) => {
                if (!group.length) return null;
                const status = statuses[index][es ? 0 : 1],
                  tone = statuses[index][2];
                return (
                  <section key={status} className="mb-5 space-y-3">
                    <h3 className="flex items-baseline gap-2 text-base font-semibold">
                      {status}
                      <span className="text-xs text-zinc-400">
                        {group.length}
                      </span>
                      {index === 0 &&
                        !!report?.total_estimated_missing_silver && (
                          <span className="font-display ml-auto text-sm text-[#D4B475]">
                            {formatSilver(
                              report.total_estimated_missing_silver,
                              language,
                            )}{" "}
                            {es ? "plata" : "silver"}
                          </span>
                        )}
                    </h3>
                    {group.map(({ name, player, items, withdrawals }) => {
                      const summary = cta
                        ? (es ? "Recogido" : "Picked up") +
                          " ×" +
                          (player?.total_looted ?? 0)
                        : [
                            (es ? "Depositado" : "Deposited") +
                              " ×" +
                              (player?.total_deposited ?? 0),
                            player?.total_missing &&
                              (es ? "Pendiente" : "Missing") +
                                " ×" +
                                player.total_missing,
                            player?.total_lost_on_death &&
                              (es ? "Perdido" : "Lost") +
                                " ×" +
                                player.total_lost_on_death,
                            player?.total_resolved &&
                              (es ? "Devuelto" : "Returned") +
                                " ×" +
                                player.total_resolved,
                            withdrawals.length &&
                              (es ? "Retiradas netas" : "Net withdrawals") +
                                " ×" +
                                withdrawals.reduce(
                                  (n, w) => n + w.net_withdrawn,
                                  0,
                                ),
                          ]
                            .filter(Boolean)
                            .join(" · ");
                      const card: AuditCardData = {
                        player: name,
                        status,
                        tone,
                        context,
                        summary,
                        items: [
                          ...items.map((item) => {
                            return {
                              name: itemName(item),
                              detail: itemSummary(item, es, cta),
                              id:
                                item.item_id ||
                                buildEnchantedItemId(
                                  catalog[item.item_name] ?? "",
                                  item.enchantment,
                                ),
                              quality:
                                qualities.get(
                                  name.toLowerCase() + ":" + item.item_id,
                                ) ?? 1,
                            };
                          }),
                          ...withdrawals.map((w) => ({
                            name: itemName(w),
                            detail:
                              (es ? "Retirada neta" : "Net withdrawal") +
                              " ×" +
                              w.net_withdrawn,
                            id: buildEnchantedItemId(
                              catalog[w.item_name] ?? "",
                              w.enchantment,
                            ),
                            quality: 1,
                          })),
                        ],
                      };
                      return (
                        <article
                          key={name}
                          className="wl-defer rounded-xl border bg-[#111114] px-4 py-3 [contain-intrinsic-block-size:auto_160px] 2xl:px-5 2xl:py-4"
                          style={{ borderColor: tone + "47" }}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <strong className="text-[15px] wrap-anywhere">
                              {name}
                            </strong>
                            <span
                              className="rounded-full px-2 py-1 text-[11px] font-semibold"
                              style={{ color: tone, background: tone + "15" }}
                            >
                              {status}
                            </span>
                            <span className="ml-auto text-xs text-zinc-300">
                              {summary}
                            </span>
                          </div>
                          {card.items.map((row, i) => {
                            const item = items[i];
                            return (
                              <div
                                key={i}
                                className="mt-3 flex items-center gap-3"
                              >
                                <AlbionItemIcon
                                  itemId={row.id}
                                  quality={row.quality}
                                  size={40}
                                  alt={row.name}
                                />
                                <div className="min-w-0 flex-1">
                                  <p className="text-[13px] font-semibold wrap-anywhere">
                                    {row.name}
                                  </p>
                                  <p className="mt-0.5 text-xs text-zinc-400">
                                    {row.detail}
                                  </p>
                                </div>
                                {!cta &&
                                  !!rows.length &&
                                  !!item?.quantity_missing && (
                                    <button
                                      type="button"
                                      className="wl-btn-secondary rounded-md px-2.5 py-1.5 text-[11px]"
                                      onClick={() => {
                                        setResult(undefined);
                                        setDeaths([
                                          ...deaths,
                                          {
                                            player: item.player_name,
                                            item_id: item.item_id,
                                            item_name: item.item_name,
                                            enchantment: item.enchantment,
                                            quantity: item.quantity_missing,
                                            kill_event_id: null,
                                          },
                                        ]);
                                      }}
                                    >
                                      {es
                                        ? "Marcar pérdida al morir"
                                        : "Mark lost on death"}
                                    </button>
                                  )}
                              </div>
                            );
                          })}
                          <div className="mt-3 flex flex-wrap items-center gap-5 border-t border-white/[0.08] pt-2.5 text-xs font-medium text-zinc-300">
                            <button
                              type="button"
                              onClick={() => void share(card, true)}
                              className="flex items-center gap-2 hover:text-white"
                            >
                              <Download size={14} />
                              {es
                                ? "Descargar tarjeta PNG"
                                : "Download PNG card"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void share(card, false)}
                              className="flex items-center gap-2 hover:text-white"
                            >
                              <Copy size={14} />
                              {es
                                ? "Copiar aviso Discord"
                                : "Copy Discord notice"}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </section>
                );
              })}
          </div>
        )}
        <footer className="mt-auto flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] pt-4 text-xs text-zinc-400">
          <span role="status">
            {notice ||
              (cta
                ? es
                  ? "Se revisan las recogidas, sin descontar depósitos."
                  : "Checks pickups regardless of deposits."
                : es
                  ? "Solo se sincronizan los pendientes."
                  : "Only pending items sync.")}
          </span>
          {!cta && deaths.length > chest.deaths.length && (
            <button
              type="button"
              className="shrink-0 hover:text-white"
              onClick={() => {
                setResult(undefined);
                setDeaths(deaths.slice(0, -1));
              }}
            >
              {es ? "Deshacer pérdida" : "Undo loss"}
            </button>
          )}
          <button
            type="button"
            className="wl-gold-action flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5"
            disabled={!cta && hasLog && !report}
            onClick={() =>
              onReturn(
                !cta && report
                  ? auditPendingReturns(report, chest.members)
                  : undefined,
              )
            }
          >
            <ArrowLeft size={15} />
            {!cta && report
              ? es
                ? "Sincronizar y volver al reparto"
                : "Sync and return to split"
              : es
                ? "Volver al reparto"
                : "Back to split"}
          </button>
        </footer>
      </section>
    </div>
  );
});

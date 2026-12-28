import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ClipboardList,
  PackageOpen,
  ShieldCheck,
} from "lucide-react";
import { formatSilver } from "../lib/i18n";
import { api } from "../lib/tauri";
import type { ReceiptMissingPlayer } from "../lib/splitReceipt";
import type { AuditReport, ChestTimeFilter, Language } from "../types/pandora";
import {
  auditPendingReturns,
  reviewPartyChest,
  type PartyAuditSource,
} from "../lib/partyAudit";
import { AlbionItemIcon } from "./AlbionItemIcon";

export interface SplitChestSnapshot extends PartyAuditSource {
  raw: string;
  filter: ChestTimeFilter;
}

export function SplitChest({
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
  const [filter, setFilter] = useState<ChestTimeFilter>(
    chest.raw ? chest.filter : { mode: "all" },
  );
  const [deaths, setDeaths] = useState(chest.deaths);
  const [result, setResult] = useState<{
    report?: AuditReport;
    message?: string;
  }>();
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
  const hasLog = !!raw.trim();
  const report = result?.report;
  const itemsByPlayer = useMemo(() => {
    const groups = new Map<string, AuditReport["items"]>();
    for (const item of report?.items ?? []) {
      if (rows.length && !item.quantity_missing && !item.quantity_lost_on_death)
        continue;
      const list = groups.get(item.player_name);
      if (list) list.push(item);
      else groups.set(item.player_name, [item]);
    }
    return groups;
  }, [report, rows.length]);

  useEffect(() => {
    if (!active) return;
    paste.current?.focus();
    paste.current?.select();
    function onPaste(event: ClipboardEvent) {
      if (event.target === paste.current) return;
      const text = event.clipboardData?.getData("text/plain");
      if (!text?.trim()) return;
      event.preventDefault();
      setResult(undefined);
      setRaw(text);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active]);

  useEffect(() => {
    if (!active || !hasLog) return;
    let cancelled = false;
    async function check() {
      const parsed = await api.parseChestLog(raw, filter);
      if (cancelled) return;
      if (!parsed.entries.length) {
        setResult({
          message: es
            ? "No hay movimientos válidos. Revisa el registro y el periodo."
            : "No valid entries. Check the log and time range.",
        });
        return;
      }
      const report = await reviewPartyChest(
        parsed,
        { ...chest, deaths },
        language,
      );
      if (!cancelled)
        setResult({
          report,
          message: parsed.warnings.length
            ? es
              ? "Hay líneas que no se pudieron comprobar."
              : "Some lines could not be verified."
            : undefined,
        });
    }
    const timer = setTimeout(() => {
      check().catch(() => {
        if (!cancelled)
          setResult({
            message: es
              ? "No se pudo revisar el cofre. Vuelve a pegar el registro."
              : "Could not check the chest. Paste the log again.",
          });
      });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, hasLog, raw, filter, deaths, chest, language, es]);

  const heading = "text-[17px] font-semibold 2xl:text-[20px]";
  const empty =
    "flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center text-[13px] text-zinc-400";
  const columns =
    "grid grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_65px_110px] items-center gap-3 px-3 2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_90px_130px]";
  return (
    <div
      hidden={!active}
      id="studio-panel-1"
      role="tabpanel"
      aria-labelledby="studio-tab-1"
      className="wl-animate-fade grid min-h-0 flex-1 grid-cols-[minmax(0,53fr)_minmax(0,47fr)]"
    >
      <section className="flex min-h-0 flex-col px-5 py-5 2xl:p-7">
        <div className="mb-5 flex items-center justify-between">
          <h2 className={heading}>{es ? "Botín del grupo" : "Party loot"}</h2>
          {!!rows.length && (
            <span className="font-display text-xl font-semibold text-[#D4B475]">
              {formatSilver(
                rows.reduce((sum, row) => sum + row.silver, 0),
                language,
              )}{" "}
              <span className="text-xs text-zinc-400">
                {es ? "plata" : "silver"}
              </span>
            </span>
          )}
        </div>
        {!rows.length ? (
          <div className={empty}>
            <PackageOpen size={36} strokeWidth={1.4} />
            <h3 className="text-lg font-semibold text-white">
              {es ? "Sin botín registrado" : "No recorded loot"}
            </h3>
            <p className="max-w-80">
              {es
                ? "Puedes revisar depósitos y retiradas. Para comparar lo recogido, abre el reparto desde una sesión de grupo."
                : "You can review deposits and withdrawals. Start a split from a party session to compare pickups."}
            </p>
          </div>
        ) : (
          <>
            <div
              className={
                columns +
                " rounded-md bg-[#16161A] py-2 text-[11px] text-zinc-400"
              }
            >
              <span>{es ? "Objeto" : "Item"}</span>
              <span>{es ? "Jugador" : "Player"}</span>
              <span className="text-right">{es ? "Cantidad" : "Quantity"}</span>
              <span className="text-right">
                {es ? "Valor en plata" : "Silver value"}
              </span>
            </div>
            <ul className="min-h-0 overflow-y-auto divide-y divide-white/[0.08]">
              {active &&
                rows.map((row, i) => {
                  const name = es ? row.name_es : row.name_en;
                  return (
                    <li
                      key={i}
                      className={
                        columns + " py-2 text-[13px] 2xl:py-3 2xl:text-sm"
                      }
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <AlbionItemIcon
                          itemId={row.item_id}
                          quality={row.quality}
                          alt={name}
                          size={36}
                        />
                        <span
                          title={name}
                          className="font-semibold leading-snug wrap-anywhere"
                        >
                          {name}
                          {row.enchantment > 0 &&
                            !name.endsWith("." + row.enchantment) &&
                            " ." + row.enchantment}
                        </span>
                      </div>
                      <span className="truncate text-zinc-300">
                        {row.player}
                      </span>
                      <span className="text-right text-zinc-400">
                        ×{row.quantity}
                      </span>
                      <span className="font-display text-right font-semibold">
                        {row.silver ? formatSilver(row.silver, language) : "—"}
                      </span>
                    </li>
                  );
                })}
            </ul>
          </>
        )}
      </section>
      <section className="flex min-h-0 flex-col gap-4 border-l border-white/[0.08] bg-[#111114] p-5 2xl:gap-6 2xl:p-7">
        <div className="flex items-center justify-between gap-2">
          <h2 className={heading}>{es ? "Registro del cofre" : "Chest log"}</h2>
          <select
            className="wl-input rounded-md px-2 py-1"
            aria-label={es ? "Periodo" : "Period"}
            value={filter.mode === "last_hours" ? filter.hours : filter.mode}
            onChange={(e) => {
              setResult(undefined);
              setFilter(
                e.target.value === "all"
                  ? { mode: "all" }
                  : e.target.value === "since_utc"
                    ? chest.filter
                    : { mode: "last_hours", hours: +e.target.value },
              );
            }}
          >
            <option value="all">{es ? "Todo el registro" : "Full log"}</option>
            {[2, 4, 8].map((n) => (
              <option key={n} value={n}>
                {es ? "Últimas" : "Last"} {n} h
              </option>
            ))}
            {chest.filter.mode === "since_utc" && (
              <option value="since_utc">
                {es ? "Desde" : "Since"} {chest.filter.time} UTC
              </option>
            )}
          </select>
        </div>
        <textarea
          ref={paste}
          aria-label={es ? "Registro del cofre" : "Chest log"}
          value={raw}
          className="wl-input h-[clamp(86px,14vh,165px)] shrink-0 resize-none rounded-lg p-3"
          placeholder={
            es
              ? "Pega aquí el registro de Albion con Ctrl+V"
              : "Paste your Albion log here with Ctrl+V"
          }
          onChange={(e) => {
            setResult(undefined);
            setRaw(e.target.value);
          }}
        />
        {!hasLog ? (
          <div className={empty}>
            <ClipboardList size={34} strokeWidth={1.4} />
            <h3 className="text-lg font-semibold text-white">
              {es ? "Esperando el registro" : "Waiting for the log"}
            </h3>
            <p className="max-w-80">
              {es
                ? "Copia los movimientos de la pestaña del cofre que usó el grupo. La revisión empieza al pegar."
                : "Copy the activity from your party’s chest tab. Paste to start checking."}
            </p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto pr-2">
            {(!result || result.message) && (
              <p role="status" className="mb-3 text-xs text-zinc-400">
                {result?.message ?? (es ? "Comprobando…" : "Checking…")}
              </p>
            )}
            {report && (
              <>
                <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
                  <ShieldCheck size={16} />
                  {es ? "Revisión por jugador" : "Player breakdown"} ·{" "}
                  {report.players.length}
                  {report.total_estimated_missing_silver > 0 && (
                    <span className="ml-auto text-[#D9535F]">
                      {formatSilver(
                        report.total_estimated_missing_silver,
                        language,
                      )}{" "}
                      {es ? "plata pendiente" : "silver missing"}
                    </span>
                  )}
                </div>
                {report.suspicious_withdrawals.map((w, i) => (
                  <p key={i} className="py-1 text-xs text-[#D9535F]">
                    {w.player_name} · {es ? "Retirada neta" : "Net withdrawal"}{" "}
                    · {w.item_name}
                    {w.enchantment > 0 && " ." + w.enchantment} ×
                    {w.net_withdrawn}
                  </p>
                ))}
                {report.players.map((player) => (
                  <div
                    key={player.player_name}
                    className="border-b border-white/[0.08] py-3 text-[12px] text-zinc-400 2xl:py-4 2xl:text-[13px]"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <strong className="mr-auto text-sm wrap-anywhere text-zinc-100">
                        {player.player_name}
                      </strong>
                      <span>
                        {es ? "Depositado" : "Deposited"} ·{" "}
                        {player.total_deposited}
                        {player.total_looted > 0 && " / " + player.total_looted}
                      </span>
                      {!!player.total_resolved && (
                        <span>
                          {es ? "Devuelto" : "Returned"} ·{" "}
                          {player.total_resolved}
                        </span>
                      )}
                      {player.total_missing ? (
                        <span className="text-[#D9535F]">
                          {es ? "Pendiente" : "Missing"} ·{" "}
                          {player.total_missing}
                        </span>
                      ) : player.total_lost_on_death ? (
                        <span>
                          {es ? "Perdido" : "Lost"} ·{" "}
                          {player.total_lost_on_death}
                        </span>
                      ) : (
                        !!player.total_looted &&
                        !player.suspicious_withdrawals_count && (
                          <span className="text-[#52B788]">
                            {es ? "Al día" : "All clear"}
                          </span>
                        )
                      )}
                    </div>
                    {itemsByPlayer.get(player.player_name)?.map((item) => (
                      <div
                        key={item.item_key}
                        className="mt-2 flex items-center gap-2"
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          {item.item_name}
                          {item.enchantment > 0 &&
                            !item.item_name.endsWith("." + item.enchantment) &&
                            " ." + item.enchantment}
                          {!!item.quantity_missing && (
                            <span className="text-[#D9535F]">
                              {" "}
                              ×{item.quantity_missing}
                            </span>
                          )}
                          {!!item.quantity_lost_on_death && (
                            <>
                              {" "}
                              · {es ? "Perdido al morir" : "Lost on death"} ×
                              {item.quantity_lost_on_death}
                            </>
                          )}
                          {!rows.length && !!item.quantity_deposited && (
                            <> ×{item.quantity_deposited}</>
                          )}
                        </span>
                        {!!rows.length && !!item.quantity_missing && (
                          <button
                            className="wl-btn-secondary rounded-md px-2 py-1 text-[11px]"
                            type="button"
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
                    ))}
                  </div>
                ))}
              </>
            )}
          </div>
        )}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] pt-4">
          <div className="text-xs text-zinc-400">
            {deaths.length > chest.deaths.length ? (
              <button
                className="hover:text-white"
                type="button"
                onClick={() => {
                  setResult(undefined);
                  setDeaths(deaths.slice(0, -1));
                }}
              >
                {es ? "Deshacer pérdida" : "Undo loss"}
              </button>
            ) : (
              report &&
              (es
                ? "Solo se actualizan los pendientes del comprobante."
                : "Only pending returns on the receipt will change.")
            )}
          </div>
          <button
            type="button"
            className="wl-gold-action flex shrink-0 items-center gap-2 rounded-lg px-4 py-2.5 text-xs"
            disabled={hasLog && !report}
            onClick={() =>
              onReturn(
                report ? auditPendingReturns(report, chest.members) : undefined,
              )
            }
          >
            <ArrowLeft size={15} />
            {report
              ? es
                ? "Sincronizar y volver al reparto"
                : "Sync and return to split"
              : es
                ? "Volver al reparto"
                : "Back to split"}
          </button>
        </div>
      </section>
    </div>
  );
}

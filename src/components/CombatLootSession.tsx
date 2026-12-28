import { useId, useRef, useState } from "react";
import { Clock, MapPin, PackageOpen, Swords } from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { ChestIcon } from "./ChestIcon";
import { FameIcon } from "./icons/FameIcon";
import { SilverIcon } from "./icons/SilverIcon";
import { api } from "../lib/tauri";
import { formatSilver } from "../lib/i18n";
import {
  computeHourlyRate,
  normalizeLiveSession,
  saveLiveSession,
  formatDurationHms,
  type LiveSessionState,
} from "../lib/session";
import type { Language } from "../types/pandora";

const chests = [
  ["green", "Verde", "Green"],
  ["blue", "Azul", "Blue"],
  ["purple", "Morado", "Purple"],
  ["gold", "Dorado", "Gold"],
] as const;

interface SessionProps {
  session: LiveSessionState;
  elapsedMs: number;
  language: Language;
}

export function CombatLootSession({
  session,
  elapsedMs,
  language,
}: SessionProps) {
  const [byValue, setByValue] = useState(false);
  const es = language === "es";
  const number = (value: number) => formatSilver(value, language);
  const items = byValue ? session.highlightedLoot : session.recentPickups;
  const bags = session.lootBags;
  const sources = es
    ? { bag: "Bolsa", chest: "Cofre", pickup: "Recogida" }
    : { bag: "Bag", chest: "Chest", pickup: "Pickup" };
  const time = formatDurationHms(elapsedMs);
  // Keep the rates moving between Photon snapshots, including the first minute boundary.
  const fameRate =
    elapsedMs === session.elapsedMs && session.famePerHour !== null
      ? session.famePerHour
      : computeHourlyRate(session.totalFame, elapsedMs);
  const dps =
    elapsedMs === session.elapsedMs
      ? session.dps
      : Math.round((session.damageDealt * 1000) / Math.max(1, elapsedMs));
  const metrics = [
    {
      label: es ? "Tiempo" : "Time",
      icon: <Clock size={16} />,
      value: time,
      zone: session.zoneName,
      playerFallback: session.detectedPlayerName,
    },
    {
      label: es ? "Plata estimada" : "Estimated silver",
      icon: <SilverIcon />,
      value: number(session.estimatedSilver),
      detail: es ? "Plata/h" : "Silver/h",
      rate: computeHourlyRate(session.estimatedSilver, elapsedMs),
    },
    {
      label: es ? "Fama" : "Fame",
      icon: <FameIcon />,
      value: number(session.totalFame),
      detail: es ? "Fama/h" : "Fame/h",
      rate: fameRate,
    },
    {
      label: es ? "Daño" : "Damage",
      icon: <Swords size={16} />,
      value: number(session.damageDealt),
      detail: "DPS",
      combat: true,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <dl className="grid shrink-0 grid-cols-2 gap-y-4 divide-white/[0.08] border-b border-white/[0.08] py-4 md:grid-cols-[0.88fr_1.08fr_0.96fr_1.22fr] md:divide-x xl:py-5">
        {metrics.map(
          ({
            label,
            icon,
            value,
            detail,
            rate,
            combat,
            zone,
            playerFallback,
          }) => (
            <div
              key={label}
              className="min-w-0 px-4 first:pl-1 last:pr-0 xl:px-7"
            >
              <dt className="flex h-5 items-center gap-2 text-[13px] font-medium text-zinc-400">
                {icon}
                {label}
              </dt>
              <dd
                className={`font-display my-2 text-2xl font-semibold leading-none xl:text-3xl ${rate !== undefined ? "text-[#D4B475]" : "text-zinc-100"}`}
              >
                {value}
              </dd>
              <dd className="flex min-h-5 flex-wrap items-baseline gap-x-1.5 text-xs text-zinc-400">
                {zone ? (
                  <span
                    className="inline-flex min-w-0 max-w-full items-center gap-1 text-zinc-400"
                    title={zone}
                  >
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate">{zone}</span>
                  </span>
                ) : playerFallback ? (
                  <span className="truncate text-zinc-500">
                    {playerFallback}
                  </span>
                ) : (
                  detail
                )}
                {rate !== undefined && (
                  <span className="font-display text-[13px] font-medium text-zinc-200">
                    {rate === null ? "—" : number(rate)}
                  </span>
                )}
                {combat && (
                  <>
                    <span className="font-display text-[13px] font-medium text-zinc-200">
                      {number(dps)}
                    </span>
                    <span aria-hidden="true" className="text-zinc-600">
                      ·
                    </span>
                    <span>{es ? "Curación" : "Healing"}</span>
                    <span className="font-display text-[13px] font-medium text-zinc-200">
                      {number(session.healingDone)}
                    </span>
                  </>
                )}
              </dd>
            </div>
          ),
        )}
      </dl>

      <section
        aria-labelledby="loot-heading"
        className="flex min-h-0 flex-1 flex-col"
      >
        <header className="flex shrink-0 items-center justify-between py-3">
          <h2
            id="loot-heading"
            className="text-[17px] font-semibold tracking-tight"
          >
            {es ? "Botín de la sesión" : "Session loot"}
          </h2>
          <div className="flex rounded-lg border border-white/[0.08] bg-[#0D0D10] p-0.5">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                aria-pressed={byValue === value}
                onClick={() => setByValue(value)}
                className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-100 aria-pressed:bg-[#252529] aria-pressed:text-zinc-100"
              >
                {value
                  ? es
                    ? "Mayor valor"
                    : "Highest value"
                  : es
                    ? "Reciente"
                    : "Recent"}
              </button>
            ))}
          </div>
        </header>
        <div
          key={byValue ? "value" : "recent"}
          className="min-h-[180px] flex-1 overflow-y-auto border-y border-white/[0.08]"
        >
          <table className="w-full table-fixed text-left text-[13px]">
            <thead className="sticky top-0 z-10 bg-[#0D0D10] text-xs text-zinc-400">
              <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:font-medium">
                <th className="w-28">{es ? "Hora" : "Time"}</th>
                <th>{es ? "Objeto" : "Item"}</th>
                <th className="w-[14%] text-right">
                  {es ? "Cantidad" : "Quantity"}
                </th>
                <th className="w-[20%]">{es ? "Origen" : "Source"}</th>
                <th className="w-[18%] text-right">
                  {es ? "Valor en plata" : "Silver value"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.08]">
              {items.map((item) => {
                const name = es ? item.nameEs : item.nameEn;
                const rarity = chests.find(([key]) => key === item.chestRarity);
                return (
                  <tr
                    key={item.id}
                    className="hover:bg-[#161619] [&>td]:px-4 [&>td]:py-2"
                  >
                    <td className="font-display text-zinc-500">
                      {item.pickedAtMs
                        ? new Date(item.pickedAtMs).toTimeString().slice(0, 8)
                        : "—"}
                    </td>
                    <td>
                      <div className="flex items-center gap-3">
                        <AlbionItemIcon
                          itemId={item.itemId}
                          quality={item.quality}
                          size={34}
                          alt=""
                        />
                        <span
                          className="truncate font-medium text-zinc-100"
                          title={name}
                        >
                          {name}
                        </span>
                      </div>
                    </td>
                    <td className="font-display text-right text-sm text-zinc-200">
                      {number(item.quantity)}
                    </td>
                    <td className="text-zinc-400">
                      {sources[item.source]}
                      {rarity && ` · ${rarity[es ? 1 : 2]}`}
                    </td>
                    <td className="font-display text-right text-sm font-medium text-[#D4B475]">
                      {item.estimatedSilver > 0
                        ? number(item.estimatedSilver)
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!items.length && (
            <div className="flex h-[calc(100%-38px)] min-h-[160px] flex-col items-center justify-center gap-2 text-[13px] text-zinc-400">
              <PackageOpen
                className="mb-1 text-zinc-500"
                size={26}
                strokeWidth={1.5}
              />
              <p className="text-sm font-semibold text-zinc-200">
                {es ? "Aún no hay botín" : "No loot yet"}
              </p>
              <p>
                {es
                  ? "Los objetos aparecerán aquí cuando los recojas en Albion."
                  : "Items will appear here as you pick them up in Albion."}
              </p>
            </div>
          )}
        </div>
      </section>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-b border-white/[0.08] py-3.5 text-xs text-zinc-400">
        <div className="flex items-center gap-2.5 xl:gap-4">
          <span>{es ? "Cofres abiertos" : "Chests opened"}</span>
          {chests.map(([key, spanish, english]) => (
            <span
              key={key}
              className="flex items-center gap-1.5"
              title={es ? spanish : english}
            >
              <ChestIcon
                rarity={key}
                size={24}
                framed={false}
                alt={es ? spanish : english}
                className="!filter-none"
              />
              <span className="hidden xl:inline">{es ? spanish : english}</span>
              <strong className="font-display text-sm font-medium text-zinc-200">
                {number(session.chests[key])}
              </strong>
            </span>
          ))}
        </div>
        <dl className="flex divide-x divide-white/[0.08]">
          {(
            [
              [es ? "Bolsas de botín" : "Loot bags", bags.bagsOpened],
              [es ? "Runas" : "Runes", bags.runes],
              [es ? "Almas" : "Souls", bags.souls],
              [es ? "Reliquias" : "Relics", bags.relics],
              [es ? "Mazmorras" : "Dungeons", session.dungeonsCompleted],
            ] as const
          ).map(([label, count]) => (
            <div
              key={label}
              className="flex items-baseline gap-1.5 px-2.5 first:pl-0 last:pr-0.5 xl:gap-2 xl:px-4"
            >
              <dt>{label}</dt>
              <dd className="font-display text-sm font-medium text-zinc-200">
                {number(count)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

type SessionSnapshot = Awaited<ReturnType<typeof api.resetLiveSession>>;

export function EndSessionButton({
  session,
  elapsedMs,
  language,
  disabled,
  clearAudit,
  onEnded,
  onNotify,
}: {
  session?: LiveSessionState;
  elapsedMs?: number;
  language: Language;
  disabled?: boolean;
  clearAudit?: boolean;
  onEnded: (snapshot: SessionSnapshot) => void;
  onNotify: (message: string) => void;
}) {
  const es = language === "es";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<LiveSessionState | null>(null);
  const [busy, setBusy] = useState(false);
  const summary = session ?? snapshot;
  const label = es ? "Terminar sesión" : "End session";

  async function openConfirmation() {
    if (!session) {
      setBusy(true);
      try {
        setSnapshot(normalizeLiveSession(await api.getLiveSessionState()));
      } catch {
        onNotify(
          es ? "No se pudo leer la sesión." : "Could not load the session.",
        );
        return;
      } finally {
        setBusy(false);
      }
    }
    dialog.current?.showModal();
  }

  async function confirm() {
    if (busy || !summary) return;
    setBusy(true);
    try {
      const result = await api.resetLiveSession();
      saveLiveSession(normalizeLiveSession(result.session));
      onEnded(result);
      dialog.current?.close();
      onNotify(es ? "Sesión terminada." : "Session ended.");
    } catch {
      dialog.current?.close();
      onNotify(
        es ? "No se pudo terminar la sesión." : "Could not end the session.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => void openConfirmation()}
        className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
      >
        {label}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        className="m-auto w-[min(420px,92vw)] rounded-xl border border-white/[0.08] bg-[#111113] p-5 text-zinc-100 backdrop:bg-black/75"
      >
        <h2 id={titleId} className="text-lg font-semibold tracking-tight">
          {es ? "¿Terminar sesión?" : "End session?"}
        </h2>
        <p className="mt-2 text-[13px] text-zinc-400">
          {es
            ? "Se pondrán a cero los contadores individuales y del grupo. La detección seguirá como está."
            : "Personal and party counters will reset. Detection settings will stay the same."}
          {clearAudit &&
            (es
              ? " También se borrarán los datos del cofre y las notas."
              : " Chest data and notes will also be cleared.")}
        </p>
        {summary && (
          <dl className="my-4 divide-y divide-white/[0.08] text-[13px] tabular-nums">
            {[
              [
                es ? "Duración" : "Elapsed time",
                formatDurationHms(elapsedMs ?? summary.elapsedMs),
              ],
              [
                es ? "Plata estimada" : "Estimated silver",
                formatSilver(summary.estimatedSilver, language),
              ],
              [es ? "Fama" : "Fame", formatSilver(summary.totalFame, language)],
            ].map(([name, value]) => (
              <div key={name} className="flex justify-between gap-4 py-2">
                <dt className="text-zinc-400">{name}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex justify-end gap-2 text-[13px]">
          <button
            type="button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
            className="wl-btn-secondary rounded-md px-3 py-2"
          >
            {es ? "Cancelar" : "Cancel"}
          </button>
          <button
            type="button"
            disabled={busy || !summary}
            onClick={() => void confirm()}
            className="wl-btn-primary rounded-md px-3 py-2"
          >
            {label}
          </button>
        </div>
      </dialog>
    </>
  );
}

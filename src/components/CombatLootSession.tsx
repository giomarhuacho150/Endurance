import { useId, useRef, useState } from "react";
import {
  Backpack,
  Castle,
  Gem,
  Clock,
  MapPin,
  PackageOpen,
  Swords,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { ChestIcon } from "./ChestIcon";
import { FameIcon } from "./icons/FameIcon";
import { SilverIcon } from "./icons/SilverIcon";
import { api } from "../lib/tauri";
import { formatCompactFame, formatSilver } from "../lib/i18n";
import {
  computeHourlyRate,
  normalizeLiveSession,
  saveLiveSession,
  sessionPace,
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

// Both lines share the same scale. Only observed session rates enter the series.
function Pace({ session, elapsedMs, language }: SessionProps) {
  const es = language === "es";
  const history = sessionPace(session, elapsedMs);
  const silver = computeHourlyRate(session.estimatedSilver, elapsedMs);
  const fame = computeHourlyRate(session.totalFame, elapsedMs);
  const max = Math.max(1, ...history.flatMap((p) => [p.silver, p.fame]));
  return (
    <section className="flex items-center gap-6 rounded-xl border border-white/[0.08] bg-[#111114] px-4 py-2 2xl:px-6 2xl:py-5">
      <dl className="min-w-[136px] space-y-2 text-xs">
        {(["silver", "fame"] as const).map((metric, i) => {
          const value = i ? fame : silver;
          return (
            <div
              key={metric}
              className="flex items-center justify-between gap-3"
            >
              <dt className="flex items-center gap-2 text-zinc-300">
                <span
                  className={
                    "size-2 rounded-full " +
                    (i ? "bg-[#9CB6CF]" : "bg-[#D4B475]")
                  }
                />
                {i ? (es ? "Fama/h" : "Fame/h") : es ? "Plata/h" : "Silver/h"}
              </dt>
              <dd
                className="font-display text-sm font-semibold"
                title={
                  value === null ? undefined : formatSilver(value, language)
                }
              >
                {value === null ? "—" : formatCompactFame(value)}
              </dd>
            </div>
          );
        })}
      </dl>
      <div className="relative min-w-0 flex-1">
        <svg
          viewBox="0 0 300 60"
          preserveAspectRatio="none"
          className="h-12 w-full 2xl:h-20"
          aria-hidden="true"
        >
          <path
            d="M0 5H300 M0 30H300 M0 55H300"
            stroke="white"
            opacity=".09"
            strokeDasharray="3 4"
          />
          {(["silver", "fame"] as const).map((metric, i) => (
            <polyline
              key={metric}
              points={history
                .map(
                  (p, j) =>
                    `${(j * 300) / Math.max(1, history.length - 1)},${55 - (50 * p[metric]) / max}`,
                )
                .join(" ")}
              fill="none"
              stroke={i ? "#9CB6CF" : "#D4B475"}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
          ))}
        </svg>
        {history.length < 2 && (
          <span className="absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
            {es ? "Esperando muestras" : "Waiting for samples"}
          </span>
        )}
      </div>
    </section>
  );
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
  const counters = [
    { icon: Backpack, values: [[es ? "Bolsas" : "Bags", bags.bagsOpened]] },
    {
      icon: null,
      values: [
        [es ? "Runas" : "Runes", bags.runes],
        [es ? "Almas" : "Souls", bags.souls],
        [es ? "Reliquias" : "Relics", bags.relics],
      ],
    },
    {
      icon: Castle,
      values: [[es ? "Mazmorras" : "Dungeons", session.dungeonsCompleted]],
    },
  ] as const;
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
      currency: true,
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
      <dl className="grid shrink-0 grid-cols-2 gap-y-4 divide-white/[0.08] border-b border-white/[0.08] py-3 md:grid-cols-[0.88fr_1.08fr_0.96fr_1.22fr] md:divide-x 2xl:py-5">
        {metrics.map(
          ({
            label,
            icon,
            value,
            detail,
            rate,
            combat,
            currency,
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
                className={`font-display my-2 text-2xl font-semibold leading-none xl:text-3xl ${currency ? "text-[#D4B475]" : "text-zinc-100"}`}
              >
                {value}
              </dd>
              <dd className="flex min-h-5 flex-wrap items-baseline gap-x-1.5 text-xs text-zinc-400">
                {zone ? (
                  <span
                    className="inline-flex min-w-0 max-w-full items-center gap-1 text-zinc-400"
                    title={zone}
                  >
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span className="truncate">{zone}</span>
                  </span>
                ) : playerFallback ? (
                  <span className="truncate text-zinc-400">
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
                    <span aria-hidden="true" className="text-zinc-400">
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

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-5 pt-4 2xl:gap-6 2xl:pt-6">
        <section
          aria-labelledby="loot-heading"
          className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#111114]"
        >
          <header className="flex shrink-0 items-center justify-between px-5 py-3">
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
            className="min-h-0 flex-1 overflow-y-auto border-t border-white/[0.08]"
          >
            {!!items.length && (
              <table className="w-full table-fixed text-left text-[13px]">
                <thead className="sticky top-0 z-10 bg-[#0D0D10] text-xs text-zinc-400">
                  <tr className="[&>th]:px-3 [&>th]:py-2.5 [&>th]:font-medium">
                    <th className="w-24">{es ? "Hora" : "Time"}</th>
                    <th>{es ? "Objeto" : "Item"}</th>
                    <th className="w-[14%] text-right">
                      {es ? "Cantidad" : "Quantity"}
                    </th>
                    <th className="w-[18%]">{es ? "Origen" : "Source"}</th>
                    <th className="w-[20%] text-right">
                      {es ? "Valor en plata" : "Silver value"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.08]">
                  {items.map((item) => {
                    const name = es ? item.nameEs : item.nameEn;
                    const rarity = chests.find(
                      ([key]) => key === item.chestRarity,
                    );
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-[#161619] [&>td]:px-3 [&>td]:py-2"
                      >
                        <td className="font-display text-zinc-400">
                          {item.pickedAtMs
                            ? new Date(item.pickedAtMs)
                                .toTimeString()
                                .slice(0, 8)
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
            )}
            {!items.length && (
              <div className="relative isolate flex h-full flex-col items-start justify-end overflow-hidden p-[clamp(28px,3vw,60px)]">
                <img
                  src="/assets/banners/banner-26.jpg"
                  className="absolute inset-0 -z-20 h-full w-full object-cover object-[30%_center] opacity-70 grayscale-[85%]"
                  alt=""
                  decoding="async"
                />
                <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_55%_30%,transparent,#09090B65_80%),linear-gradient(180deg,#09090B33,transparent_25%,#111114_93%)]" />
                <PackageOpen
                  className="mb-4 text-zinc-300"
                  size={32}
                  strokeWidth={1.5}
                />
                <h3 className="text-[clamp(26px,2.1vw,38px)] font-semibold tracking-tight">
                  {es ? "Aún no hay botín" : "No loot yet"}
                </h3>
                <p className="mt-2 text-[13px] text-zinc-300 2xl:text-[15px]">
                  {es
                    ? "Los objetos aparecerán aquí cuando los recojas en Albion."
                    : "Items will appear here as you pick them up in Albion."}
                </p>
              </div>
            )}
          </div>
        </section>

        <aside className="flex min-h-0 flex-col gap-2.5 overflow-y-auto 2xl:gap-5">
          <Pace
            key={session.startedAt}
            session={session}
            elapsedMs={elapsedMs}
            language={language}
          />
          <section className="flex flex-1 flex-col rounded-xl border border-white/[0.08] bg-[#111114] px-4 py-2 2xl:px-6 2xl:py-5">
            <h3 className="mb-1 text-[15px] font-semibold tracking-tight 2xl:text-lg">
              {es ? "Los 3 objetos más valiosos" : "Top 3 drops"}
            </h3>
            {session.highlightedLoot.length ? (
              <ol className="flex flex-1 flex-col divide-y divide-white/[0.08]">
                {session.highlightedLoot.slice(0, 3).map((item, i) => (
                  <li
                    className="flex flex-1 items-center gap-3 py-1 text-[13px] 2xl:py-3 2xl:text-sm"
                    key={item.id}
                  >
                    <span className={i ? "text-zinc-400" : "text-[#D4B475]"}>
                      {i + 1}
                    </span>
                    <AlbionItemIcon
                      itemId={item.itemId}
                      quality={item.quality}
                      size={32}
                      alt=""
                    />
                    <span className="truncate">
                      {es ? item.nameEs : item.nameEn}
                    </span>
                    <span className="text-zinc-400">×{item.quantity}</span>
                    <strong className="font-display ml-auto text-sm font-semibold text-[#D4B475]">
                      {number(item.estimatedSilver)}
                    </strong>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="flex min-h-16 flex-1 flex-col items-center justify-center gap-3 text-[13px] text-zinc-400">
                <Gem size={24} strokeWidth={1.4} />
                {es ? "Sin objetos valorados todavía" : "No valued drops yet"}
              </div>
            )}
          </section>
          <section className="rounded-xl border border-white/[0.08] bg-[#111114] px-4 py-2 2xl:px-6 2xl:py-5">
            <h3 className="mb-2 text-[15px] font-semibold 2xl:mb-4 2xl:text-lg">
              {es ? "Cofres abiertos" : "Chests opened"}
            </h3>
            <dl className="grid grid-cols-4 divide-x divide-white/[0.08]">
              {chests.map(([key, spanish, english]) => (
                <div
                  key={key}
                  className="flex items-center justify-center gap-1.5 2xl:gap-3"
                >
                  <ChestIcon
                    rarity={key}
                    size={34}
                    framed={false}
                    alt=""
                    className="!filter-none 2xl:!size-11"
                  />
                  <div>
                    <dt className="text-xs text-zinc-400">
                      {es ? spanish : english}
                    </dt>
                    <dd className="font-display text-base font-semibold">
                      {number(session.chests[key])}
                    </dd>
                  </div>
                </div>
              ))}
            </dl>
          </section>
          <dl className="grid grid-cols-[1fr_2.7fr_1.2fr] gap-2 text-center text-xs text-zinc-400 2xl:gap-4">
            {counters.map(({ icon: Icon, values }) => (
              <div
                key={values[0][0]}
                className="flex items-center justify-evenly gap-1 rounded-xl border border-white/[0.08] bg-[#16161A] px-1 py-2 2xl:py-5"
              >
                {values.map(([title, n]) => (
                  <div key={title}>
                    <dt className="flex items-center justify-center gap-1">
                      {Icon && <Icon size={13} className="hidden 2xl:block" />}
                      {title}
                    </dt>
                    <dd className="font-display mt-1 text-base font-semibold text-zinc-100 2xl:text-xl">
                      {number(n)}
                    </dd>
                  </div>
                ))}
              </div>
            ))}
          </dl>
        </aside>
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

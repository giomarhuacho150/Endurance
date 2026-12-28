import { useState } from "react";
import { ChevronDown, Trophy, Swords, type LucideIcon } from "lucide-react";
import { formatCompactFame, formatSilver } from "../lib/i18n";
import { fallbackShortWeaponName, type TopWeaponStat } from "../lib/weapons";
import type { Language } from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";

// Personal milestones, independent of Albion Destiny Board levels. Continue
// through the 1–2–5 series so a multi-billion profile still has a next goal.
export function milestone(value: number) {
  if (!Number.isFinite(value)) value = 0;
  const targets = [
    0, 100_000, 500_000, 1_000_000, 5_000_000, 10_000_000, 50_000_000,
  ];
  for (
    let base = 100_000_000;
    base < Number.MAX_VALUE && base <= Math.max(value, 100_000_000) * 10;
    base *= 10
  ) {
    targets.push(base, base * 2, base * 5);
  }
  const level = targets.findIndex((t) => t > Math.max(0, value)) - 1;
  const goal = targets[level + 1];
  return { level, goal, progress: Math.max(0, value) / goal };
}

export function Meter({
  progress,
  tone = "var(--wl-silver)",
}: {
  progress: number;
  tone?: string;
}) {
  return (
    <span className="block h-1 overflow-hidden rounded-full bg-white/10">
      <span
        className="wl-slide block h-full origin-left rounded-full"
        style={{ background: tone, transform: `scaleX(${progress})` }}
      />
    </span>
  );
}

export function Weapons({
  weapons,
  labels,
  language,
  selected,
  onSelect,
  onRecent,
}: {
  weapons: TopWeaponStat[];
  labels: Record<string, { es: string; en: string }>;
  language: Language;
  selected: string | null;
  onSelect: (key: string | null) => void;
  onRecent?: (key: string) => void;
}) {
  const es = language === "es";
  const detail = weapons.find((w) => w.familyKey === selected);
  const weaponName = (w: TopWeaponStat) =>
    labels[w.baseItemId]?.[language] ||
    fallbackShortWeaponName(w.familyKey, language);
  return (
    <>
      <div className="grid grid-cols-5 gap-4 2xl:gap-5">
        {weapons.map((w, index) => {
          const name = weaponName(w);
          const active = selected === w.familyKey;
          return (
            <button
              key={w.familyKey}
              type="button"
              aria-expanded={active}
              onClick={() => onSelect(active ? null : w.familyKey)}
              className="show-card weapon-card group flex min-w-0 flex-col px-4 pb-4 text-left 2xl:px-6 2xl:pb-5"
            >
              <span className="font-display absolute top-3 left-4 text-[14px] font-bold text-zinc-300">
                {index === 0 ? (
                  <Trophy size={18} className="text-[#D4B475]" />
                ) : (
                  "0" + (index + 1)
                )}
              </span>
              <span className="relative grid w-full flex-1 place-items-center py-2">
                <AlbionItemIcon
                  itemId={w.sampleItemId}
                  size={128}
                  quality={w.quality}
                  fallbackIcon={Swords}
                  alt=""
                  className="weapon-sprite wl-slide !border-0 !bg-transparent drop-shadow-[0_8px_12px_#000a] motion-safe:group-hover:[transform:scale(1.05)]"
                />
              </span>
              <span
                title={name}
                className="font-display relative w-full truncate text-[17px] font-semibold 2xl:text-[19px]"
              >
                {name}
              </span>
              <span className="relative mb-2 flex w-full flex-wrap items-baseline justify-between gap-1 text-[11px] text-zinc-400 2xl:text-xs">
                <span>
                  <strong className="font-display mr-1 text-base text-zinc-100">
                    {w.winRate}%
                  </strong>{" "}
                  {es ? "victorias" : "wins"}
                </span>
                <span>
                  {w.uses}{" "}
                  {es
                    ? w.uses === 1
                      ? "combate"
                      : "combates"
                    : w.uses === 1
                      ? "fight"
                      : "fights"}
                </span>
              </span>
              <span className="relative w-full">
                <Meter progress={w.winRate / 100} tone="var(--wl-green)" />
              </span>
            </button>
          );
        })}
      </div>
      {detail && (
        <section
          key={detail.familyKey}
          className="wl-panel wl-animate-fade rounded-xl px-6 py-5"
        >
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-lg font-semibold">{weaponName(detail)}</h3>
            {onRecent && (
              <button
                type="button"
                className="wl-btn-secondary rounded-md px-3 py-1.5 text-xs"
                onClick={() => onRecent(detail.familyKey)}
              >
                {es ? "Ver combates recientes" : "View recent fights"}
              </button>
            )}
          </div>
          <dl className="mt-4 flex flex-wrap justify-between gap-4 border-t border-white/[0.08] pt-4">
            {(
              [
                [es ? "Usos" : "Uses", detail.uses],
                [es ? "Victorias" : "Win rate", `${detail.winRate}%`],
                [es ? "Bajas" : "Kills", detail.kills],
                [es ? "Muertes" : "Deaths", detail.deaths],
                [es ? "Asistencias" : "Assists", detail.assists],
                [es ? "Fama de bajas" : "Kill fame", detail.killFame],
                [es ? "Fama perdida" : "Death fame", detail.deathFame],
                [
                  es ? "Ratio de fama" : "Fame ratio",
                  detail.fameRatio?.toLocaleString(es ? "es-ES" : "en-US", {
                    maximumFractionDigits: 2,
                  }) ?? "—",
                ],
                [es ? "IP medio" : "Avg IP", detail.averageIp],
              ] as const
            ).map(
              ([label, value]) =>
                value !== null && (
                  <div key={label}>
                    <dt className="text-xs text-zinc-400">{label}</dt>
                    <dd className="font-display mt-1 text-xl font-semibold">
                      {typeof value === "number"
                        ? formatSilver(value, language)
                        : value}
                    </dd>
                  </div>
                ),
            )}
          </dl>
        </section>
      )}
    </>
  );
}

export interface Discipline {
  label: string;
  value: number;
  icon: LucideIcon;
  description?: string;
}

export function Progression({
  disciplines,
  language,
}: {
  disciplines: Discipline[];
  language: Language;
}) {
  const es = language === "es";
  const [selected, setSelected] = useState<number | null>(null);
  const current = selected === null ? null : disciplines[selected];
  const next = current && milestone(current.value);
  return (
    <section className="wl-animate-fade space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          {es ? "Dominio por disciplina" : "Discipline mastery"}
        </h2>
        <span className="text-xs text-zinc-400">
          {es
            ? "Rangos de Pandora según tu fama"
            : "Pandora ranks based on your fame"}
        </span>
      </div>
      <div className="grid grid-cols-5 items-start gap-3 2xl:gap-5">
        {disciplines.map(({ label, value, icon: Icon }, i) => {
          const { level, progress, goal } = milestone(value);
          const open = i === selected;
          return (
            <button
              key={label}
              type="button"
              aria-expanded={open}
              onClick={() => setSelected(open ? null : i)}
              className="show-card flex min-w-0 flex-col text-left"
            >
              <span className="flex items-center gap-2 px-4 pt-5 pb-3 text-sm font-bold 2xl:text-base">
                <Icon size={18} className="text-zinc-400" />
                {label}
              </span>
              <span className="block w-full px-4 pt-1 pb-3 2xl:pb-5">
                <span className="flex items-center justify-between text-[11px] font-semibold text-[#D4B475]">
                  {es ? "Rango" : "Rank"} {level}
                  <ChevronDown
                    size={16}
                    className="wl-slide text-zinc-400"
                    style={{ transform: open ? "rotate(180deg)" : "none" }}
                  />
                </span>
                <span className="mb-2 flex items-baseline gap-1.5">
                  <strong className="font-display text-2xl 2xl:text-[28px]">
                    {formatCompactFame(value)}
                  </strong>
                  <span className="text-xs text-zinc-400">
                    {es ? "de" : "of"} {formatCompactFame(goal)}
                  </span>
                </span>
                <Meter progress={progress} />
              </span>
            </button>
          );
        })}
      </div>
      {current && next && (
        <div
          key={current.label}
          className="wl-panel wl-animate-fade flex flex-wrap items-baseline gap-x-6 gap-y-2 rounded-xl px-6 py-5"
        >
          <h3 className="text-lg font-semibold">{current.label}</h3>
          <strong className="font-display text-lg text-[#D4B475]">
            {formatSilver(current.value, language)} {es ? "de fama" : "fame"}
          </strong>
          <span className="ml-auto text-[13px] text-zinc-300">
            {es
              ? `Faltan ${formatSilver(next.goal - current.value, language)} para el rango ${next.level + 1}.`
              : `${formatSilver(next.goal - current.value, language)} to rank ${next.level + 1}.`}
          </span>
          {current.description && (
            <p className="w-full text-[13px] text-zinc-400">
              {current.description}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

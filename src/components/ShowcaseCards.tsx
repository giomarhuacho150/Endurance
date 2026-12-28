import { useState } from "react";
import { ChevronDown, Trophy, Swords, type LucideIcon } from "lucide-react";
import { formatCompactFame, formatSilver } from "../lib/i18n";
import { BUILTIN_PROFILE_BANNERS } from "../lib/profileShowcase";
import { fallbackShortWeaponName, type TopWeaponStat } from "../lib/weapons";
import type { Language } from "../types/pandora";
import { CardArt } from "./BannerArt";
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
}: {
  weapons: TopWeaponStat[];
  labels: Record<string, { es: string; en: string }>;
  language: Language;
  selected: string | null;
  onSelect: (key: string | null) => void;
}) {
  const es = language === "es";
  return (
    <div className="grid grid-cols-5 gap-3 2xl:gap-5">
      {weapons.map((w, index) => {
        const name =
          labels[w.baseItemId]?.[language] ||
          fallbackShortWeaponName(w.familyKey, language);
        const active = selected === w.familyKey;
        return (
          <button
            key={w.familyKey}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(active ? null : w.familyKey)}
            className="show-card weapon-card group flex min-w-0 flex-col px-4 pb-4 text-left 2xl:px-6 2xl:pb-5"
          >
            <CardArt
              src={BUILTIN_PROFILE_BANNERS[[18, 4, 10, 17, 8][index]]}
              className="show-art opacity-55 grayscale-50"
            />
            <span className="absolute inset-0 bg-linear-to-t from-[#111114] from-30% via-[#111114]/50 to-transparent" />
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
                alt={name}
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
  );
}

export interface Discipline {
  label: string;
  value: number;
  icon: LucideIcon;
  scene: number;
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
  return (
    <section className="wl-animate-fade space-y-2 2xl:space-y-4">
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
        {disciplines.map(
          ({ label, value, scene, icon: Icon, description }, i) => {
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
                <span className="relative block w-full overflow-hidden">
                  <CardArt
                    src={BUILTIN_PROFILE_BANNERS[scene]}
                    className="show-art opacity-80"
                  />
                  <span className="absolute inset-0 bg-linear-to-t from-[#111114] via-[#111114]/25 to-black/20" />
                  <span className="relative flex h-[clamp(62px,calc(15vh-46px),118px)] items-end gap-2 px-4 pb-1 text-sm font-bold drop-shadow-md 2xl:text-base">
                    <Icon size={18} />
                    {label}
                  </span>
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
                  {open && (
                    <span className="wl-animate-card mt-3 block text-xs leading-relaxed text-zinc-400">
                      <span className="block text-zinc-200">
                        {formatSilver(value, language)}{" "}
                        {es ? "de fama" : "fame"}
                      </span>
                      {es
                        ? `Faltan ${formatSilver(goal - value, language)} para el rango ${level + 1}.`
                        : `${formatSilver(goal - value, language)} to rank ${level + 1}.`}
                      {description && (
                        <span className="mt-1 block">{description}</span>
                      )}
                    </span>
                  )}
                </span>
              </button>
            );
          },
        )}
      </div>
    </section>
  );
}

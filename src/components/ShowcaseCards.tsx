import { useState } from "react";
import { ChevronDown, Swords, X, type LucideIcon } from "lucide-react";
import { formatCompactFame, formatSilver } from "../lib/i18n";
import { fallbackShortWeaponName, type TopWeaponStat } from "../lib/weapons";
import type { Language } from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { CardArt } from "./BannerArt";
import { useDismissLayer } from "../lib/shortcuts";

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
    <div className="flex items-center gap-2.5 tabular-nums">
      {weapons.map((weapon) => {
        const name = labels[weapon.baseItemId]?.[language] ||
          fallbackShortWeaponName(weapon.familyKey, language);
        const active = selected === weapon.familyKey;
        const fights = es
          ? (weapon.uses === 1 ? "combate" : "combates")
          : (weapon.uses === 1 ? "fight" : "fights");
        const stats = `${weapon.uses} ${fights} · ${weapon.winRate}% ${es ? "victorias" : "wins"}`;
        return (
          <button
            key={weapon.familyKey}
            type="button"
            aria-label={`${name} · ${stats}`}
            aria-pressed={active}
            onClick={() => onSelect(active ? null : weapon.familyKey)}
            className="group relative grid size-12 place-items-center rounded-lg bg-white/[0.04] ring-1 ring-white/[0.08] hover:bg-white/[0.08] focus-visible:outline-white aria-pressed:ring-2 aria-pressed:ring-[#D4B475]"
          >
            <AlbionItemIcon
              itemId={weapon.sampleItemId}
              size={46}
              quality={weapon.quality}
              fallbackIcon={Swords}
              alt=""
              className="wl-slide !border-0 !bg-transparent motion-safe:group-hover:[transform:scale(1.05)]"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 -translate-x-1/2 rounded-lg border border-white/[0.08] bg-elevated px-3 py-2 text-left text-xs whitespace-nowrap text-zinc-300 opacity-0 shadow-lg group-hover:opacity-100 group-focus-visible:opacity-100 motion-safe:transition-opacity motion-safe:duration-150"
            >
              <strong className="mb-1 block text-zinc-100">{name}</strong>
              {stats}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export interface Discipline {
  label: string;
  value: number | null | undefined;
  icon: LucideIcon;
  art: string;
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
  useDismissLayer(current != null, () => setSelected(null), false);

  return (
    <section className="wl-animate-fade grid grid-cols-5 items-start gap-3 tabular-nums 2xl:gap-5">
      {disciplines.map(({ label, value, art, icon: Icon }, i) => {
        const open = i === selected;
        return (
          <button
            key={art}
            type="button"
            aria-expanded={open}
            onClick={() => setSelected(open ? null : i)}
            className="show-card flex h-[clamp(168px,14vw,236px)] min-w-0 flex-col justify-end p-4 text-left 2xl:p-5"
          >
            <CardArt src={art} className="show-art" />
            <span
              aria-hidden
              className="absolute inset-0 bg-linear-to-t from-[#161B26] via-[#161B26]/85 via-40% to-[#161B26]/5"
            />
            <span className="relative flex items-center gap-2 text-sm font-semibold text-zinc-100 2xl:text-base">
              <Icon size={17} className="shrink-0 text-zinc-300" />
              {label}
            </span>
            <span className="relative mt-2 flex w-full items-center justify-between">
              <strong className="font-display text-2xl font-semibold leading-none tracking-[-0.02em] text-white xl:text-3xl">
                {value == null ? "—" : formatCompactFame(value)}
              </strong>
              <ChevronDown
                size={16}
                className="wl-slide text-zinc-300"
                style={{ transform: open ? "rotate(180deg)" : "none" }}
              />
            </span>
          </button>
        );
      })}
      {current && selected !== null && (
        <div
          key={current.art}
          style={{ gridRow: Math.floor(selected / 5) + 2, gridColumn: "1 / -1" }}
          className="grid grid-cols-subgrid"
        >
          <div
            style={{ gridColumnStart: (selected % 5) + 1 }}
            className="wl-panel wl-animate-fade flex w-fit max-w-full items-center justify-self-center gap-2 rounded-xl py-2 pr-2 pl-3 xl:gap-3 xl:pl-4"
          >
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
              <h3 className="text-sm font-semibold text-zinc-200">
                {current.label}
              </h3>
              <strong className="font-display text-sm font-semibold tracking-[-0.02em] xl:text-base 2xl:text-lg text-[#D4B475] tabular-nums">
                {current.value == null
                  ? es ? "Sin datos de fama" : "No fame data"
                  : `${formatSilver(current.value, language)} ${es ? "de fama" : "fame"}`}
              </strong>
            </div>
            <button
              type="button"
              aria-label={es ? "Cerrar detalle" : "Close details"}
              onClick={() => setSelected(null)}
              className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.06] hover:text-white"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

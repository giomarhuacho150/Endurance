import { memo, useState } from "react";
import { formatCompactFame, formatSilver } from "../lib/i18n";
import type { Language } from "../types/endurance";
import { CardArt } from "./BannerArt";
import { useDismissLayer } from "../lib/shortcuts";

export interface Discipline {
  label: string;
  value: number | null | undefined;
  art: string;
  crop?: "dragon" | "castle";
}

export const Progression = memo(function Progression({
  disciplines,
  language,
}: {
  disciplines: Discipline[];
  language: Language;
}) {
  const es = language === "es";
  const [selected, setSelected] = useState<string | null>(null);
  useDismissLayer(selected !== null, () => setSelected(null), false);

  return (
    <section className="grid grid-cols-2 gap-4 tabular-nums lg:grid-cols-4 2xl:gap-5">
      {disciplines.map(({ label, value, art, crop }, i) => {
        const open = art === selected;
        const hero = i < 2;
        return (
          <button
            key={art}
            type="button"
            aria-expanded={open}
            onClick={() => setSelected(open ? null : art)}
            className={`endurance-glass endurance-sunlight-hover ${open ? "endurance-sunlight-active" : ""} show-card flex min-w-0 flex-col justify-end text-left ${
              hero
                ? "col-span-2 h-[clamp(224px,19vw,300px)] p-5 2xl:p-6"
                : "h-[clamp(192px,15vw,252px)] p-4 2xl:p-5"
            }`}
          >
            <CardArt src={art} crop={crop} className={crop ? "show-art origin-top opacity-80" : "show-art opacity-80"} />
            <span
              aria-hidden
              className="absolute inset-0 bg-linear-to-t from-[#0b101b]/75 via-[#0e1524]/25 via-45% to-transparent"
            />
            {open && (
              <span className="endurance-swap absolute inset-x-0 top-0 bg-linear-to-b from-[#0b101b]/70 via-[#0b101b]/30 to-transparent px-4 pt-4 pb-8 text-sm font-semibold text-ice">
                {value == null
                  ? es ? "Sin datos de fama" : "No fame data"
                  : `${formatSilver(value, language)} ${es ? "de fama" : "fame"}`}
              </span>
            )}
            <span
              className={`relative font-semibold text-zinc-100 ${
                hero ? "text-base 2xl:text-lg" : "text-sm 2xl:text-[15px]"
              }`}
            >
              {label}
            </span>
            <span className="relative mt-2">
              <strong
                className={`font-display leading-none tracking-[-0.02em] text-white ${
                  hero
                    ? "text-3xl font-bold xl:text-4xl"
                    : "text-2xl font-semibold xl:text-[30px]"
                }`}
              >
                {value == null ? "—" : formatCompactFame(value)}
              </strong>
            </span>
          </button>
        );
      })}
    </section>
  );
});

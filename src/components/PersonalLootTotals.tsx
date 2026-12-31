import { formatSilver, TEXT } from "../lib/i18n";
import type { Language, NontradableTotal } from "../types/endurance";

export function PersonalLootTotals({ totals, language }: {
  totals?: NontradableTotal[];
  language: Language;
}) {
  if (!totals?.length) return null;
  const t = TEXT[language];
  const fmt = (n: number) => formatSilver(n, language);
  const silver = totals.reduce((sum, p) => sum + p.silver, 0);
  return (
    <details className="shrink-0 border-b border-white/10 pb-3 text-xs tabular-nums text-zinc-300">
      <summary className="cursor-pointer py-1 hover:text-white">
        <span className="font-semibold">{t.nontradable} · {fmt(totals.length)}</span>
        {silver > 0 && <span className="float-right">{fmt(silver)} {t.presetTaxAmount}</span>}
      </summary>
      <p className="mt-1 mb-2 leading-relaxed text-zinc-400">{t.boundNote}</p>
      <dl className="max-h-48 divide-y divide-white/[0.06] overflow-y-auto">
        {totals.map((p) => (
          <div className="flex flex-wrap justify-between gap-2 py-2" key={p.player_name}>
            <dt className="font-medium text-zinc-100">{p.player_name}</dt>
            <dd className="flex flex-wrap gap-3">
              {p.bags > 0 && <span>{t.boundBags} ×{fmt(p.bags)} · {fmt(p.silver)}</span>}
              {p.tomes > 0 && <span>{t.boundTomes} ×{fmt(p.tomes)}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

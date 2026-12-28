import { useState } from "react";
import {
  Activity,
  Coins,
  Crown,
  HeartPulse,
  MapPin,
  PackageOpen,
  Swords,
  User,
  Users,
} from "lucide-react";
import { formatSilver } from "../lib/i18n";
import type {
  Language,
  LiveCombatPlayer,
  PartyLootFeedItem,
} from "../types/pandora";
import { AlbionItemIcon } from "./AlbionItemIcon";

type Metric = "damage" | "healing" | "silver";
interface PartyRow {
  member: LiveCombatPlayer;
  silver: number;
  quantity: number;
}

export function PartyWorkspace({
  language,
  rows,
  silver,
  zone,
  feed,
  onSplit,
}: {
  language: Language;
  rows: PartyRow[];
  silver: number;
  zone: string | null;
  feed: PartyLootFeedItem[];
  onSplit: () => void;
}) {
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  const [mode, setMode] = useState<Metric>("damage");
  const modes = [
    { key: "damage", label: es ? "Daño" : "Damage", icon: Swords },
    { key: "healing", label: es ? "Curación" : "Healing", icon: HeartPulse },
    { key: "silver", label: es ? "Botín" : "Loot", icon: Coins },
  ] as const;
  const ranking = rows
    .map((row) => ({
      ...row,
      value: mode === "silver" ? row.silver : row.member[mode],
    }))
    .sort((a, b) => b.value - a.value);
  const total = ranking.reduce((sum, row) => sum + row.value, 0);
  const first = ranking[0]?.value ?? 0;
  const selected = modes.findIndex((m) => m.key === mode);
  const header =
    "flex h-[clamp(54px,7vh,72px)] shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-4 2xl:px-6";
  const panel =
    "flex min-h-0 flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#111114]";
  const title = "font-display text-[17px] font-semibold 2xl:text-[19px]";
  const label = "flex items-center gap-1.5 text-xs font-medium text-zinc-400";
  const figure =
    "font-display mt-2 text-[clamp(32px,2.4vw,40px)] font-semibold leading-none";
  return (
    <>
      <section className="flex shrink-0 items-center gap-5 py-[clamp(16px,2.7vh,32px)]">
        <dl className="flex flex-1 items-center divide-x divide-white/[0.08] [&>div]:px-[clamp(18px,2.6vw,52px)] [&>div:first-child]:pl-1">
          <div>
            <dt className={label}>
              <Coins size={15} />
              {es ? "Botín total del grupo" : "Total party loot"}
            </dt>
            <dd className={figure + " text-[#D4B475]"}>{fmt(silver)}</dd>
          </div>
          <div>
            <dt className={label}>
              {es ? "Estimado por persona" : "Estimate per player"}
            </dt>
            <dd className={figure}>
              {rows.length ? fmt(silver / rows.length) : "—"}
            </dd>
          </div>
          <div>
            <dt className={label}>
              <Users size={14} />
              {es ? "Integrantes activos" : "Active members"}
            </dt>
            <dd className={figure}>{rows.length}</dd>
          </div>
        </dl>
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-zinc-300">
          <MapPin size={15} className="shrink-0 text-zinc-400" />
          <span className="truncate">
            {zone || (es ? "Sin zona" : "No zone")}
          </span>
        </span>
        <button
          type="button"
          onClick={onSplit}
          className="wl-gold-action inline-flex h-11 shrink-0 items-center gap-2 rounded-lg px-5 2xl:px-7"
        >
          <Coins size={17} />
          {es ? "Repartir botín" : "Split loot"}
        </button>
      </section>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,62fr)_minmax(0,38fr)] gap-4">
        <section className={panel}>
          <div className={header}>
            <h2 className={title}>{es ? "Rendimiento" : "Performance"}</h2>
            <div
              className="relative grid grid-cols-3 rounded-lg bg-[#09090B] p-1"
              role="group"
              aria-label={es ? "Métrica" : "Metric"}
            >
              <span
                aria-hidden
                className="wl-slide absolute inset-y-1 left-1 w-[calc((100%-8px)/3)] rounded-md border border-white/10 bg-white/10"
                style={{ transform: `translateX(${selected * 100}%)` }}
              />
              {modes.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={mode === key}
                  onClick={() => setMode(key)}
                  className="relative flex h-7 items-center justify-center gap-1.5 rounded px-2.5 text-xs font-semibold text-zinc-400 hover:text-white aria-pressed:text-white 2xl:h-8 2xl:px-4"
                >
                  <Icon size={14} />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <ol className="flex min-h-0 flex-1 flex-col gap-[3px] overflow-y-auto p-3 2xl:p-4">
            {ranking.map(({ member, value, quantity }, i) => {
              const leader = i === 0 && first > 0;
              const pct = (total ? (100 * value) / total : 0).toFixed(1);
              return (
                <li
                  key={member.player_id ?? member.player_name}
                  className="relative flex max-h-[64px] min-h-[clamp(39px,4.4vh,52px)] flex-1 items-center gap-3 overflow-hidden rounded-md bg-white/[0.025] pr-4 pl-2 2xl:gap-4"
                >
                  <span
                    aria-hidden
                    className={`wl-bar-smooth absolute inset-y-0 left-0 border-r transition-[width] duration-200 ${leader ? "border-[#D4B475]/50 bg-[#D4B475]/[0.13]" : "border-white/20 bg-white/[0.085]"}`}
                    style={{
                      width: first ? (100 * value) / first + "%" : 0,
                      borderRightWidth: value ? 1 : 0,
                    }}
                  />
                  <span
                    className={`font-display relative w-8 text-center text-sm font-bold ${leader ? "text-[#D4B475]" : "text-zinc-400"}`}
                  >
                    #{i + 1}
                  </span>
                  <AlbionItemIcon
                    itemId={member.weapon_id ?? ""}
                    alt=""
                    size={30}
                    fallbackIcon={User}
                    className="relative"
                  />
                  <span className="relative flex min-w-0 flex-1 items-center gap-2 text-[14px] font-semibold 2xl:text-[15px]">
                    <span className="truncate" title={member.player_name}>
                      {member.player_name}
                    </span>
                    {member.is_leader && (
                      <Crown
                        size={14}
                        aria-label={es ? "Líder" : "Leader"}
                        className="shrink-0 text-zinc-400"
                      />
                    )}
                  </span>
                  <span className="relative text-xs text-zinc-400">
                    {mode === "silver"
                      ? fmt(quantity) +
                        (es
                          ? quantity === 1
                            ? " objeto"
                            : " objetos"
                          : quantity === 1
                            ? " item"
                            : " items")
                      : mode === "damage"
                        ? fmt(member.healing) + (es ? " curación" : " healing")
                        : fmt(member.damage) + (es ? " daño" : " damage")}
                  </span>
                  <span className="relative w-16 text-right text-[13px] text-zinc-300">
                    {es ? pct.replace(".", ",") : pct}%
                  </span>
                  <strong className="font-display relative min-w-[105px] text-right text-[16px] 2xl:text-lg">
                    {fmt(value)}
                  </strong>
                </li>
              );
            })}
          </ol>
          <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#0D0D10] px-5 py-3 text-xs font-medium text-zinc-400 2xl:px-7">
            {es
              ? ["Daño total", "Curación total", "Botín total"][selected]
              : "Total"}
            <strong className="font-display text-base text-zinc-100">
              {fmt(total)}
            </strong>
          </div>
        </section>

        <section className={panel}>
          <div className={header}>
            <h2 className={title}>{es ? "Botín en vivo" : "Live loot"}</h2>
            <span className={label}>
              <Activity size={15} />
              UTC
            </span>
          </div>
          {!feed.length ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-zinc-400">
              <PackageOpen size={28} strokeWidth={1.5} />
              {es
                ? "Esperando el primer objeto del grupo"
                : "Waiting for the first party drop"}
            </div>
          ) : (
            <ol className="min-h-0 flex-1 divide-y divide-white/[0.08] overflow-y-auto">
              {feed.map((item) => {
                const name =
                  (es ? item.name_es : item.name_en) || item.item_name;
                const time =
                  item.timestamp.match(/\d{2}:\d{2}:\d{2}/)?.[0] ??
                  new Date(item.picked_at_ms).toISOString().slice(11, 19);
                return (
                  <li
                    key={item.id}
                    className="flex h-[clamp(60px,7.6vh,78px)] items-center gap-3 px-4 hover:bg-[#16161A] 2xl:px-6"
                  >
                    <AlbionItemIcon
                      itemId={item.item_id}
                      quality={item.quality}
                      size={40}
                      alt={name}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold 2xl:text-sm">
                        <span className="truncate" title={name}>
                          {name}
                        </span>
                        {item.tier > 0 && (
                          <span className="shrink-0 rounded border border-white/10 bg-white/[0.05] px-1 text-[11px] font-medium text-zinc-300">
                            T{item.tier}
                            {item.enchantment > 0 && `.${item.enchantment}`}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 truncate text-xs text-zinc-400">
                        {item.player_name}
                        {item.quantity > 1 && ` · ×${fmt(item.quantity)}`}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-display text-[15px] font-semibold text-[#D4B475]">
                        {fmt(item.total_price)}
                      </div>
                      <time
                        className="text-[11px] text-zinc-400"
                        dateTime={item.timestamp}
                      >
                        {time}
                      </time>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </>
  );
}

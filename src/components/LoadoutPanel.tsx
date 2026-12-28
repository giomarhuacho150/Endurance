import { AlbionItemIcon } from "./AlbionItemIcon";
import { parseEnchantmentFromItemId } from "../lib/albionItems";
import { formatSilver } from "../lib/i18n";
import type {
  EquipmentSlot,
  KillboardEquipment,
  Language,
} from "../types/pandora";

const borders = [
  "rgba(255,255,255,0.08)",
  "#458865",
  "#426EA7",
  "#9467BB",
  "#C57C51",
];

const FULL_LOADOUT_SLOTS: readonly {
  key: keyof KillboardEquipment;
  labelEs: string;
  labelEn: string;
}[] = [
  { key: "Head", labelEs: "Casco", labelEn: "Head" },
  { key: "Armor", labelEs: "Pecho", labelEn: "Armor" },
  { key: "Shoes", labelEs: "Botas", labelEn: "Shoes" },
  { key: "MainHand", labelEs: "Arma", labelEn: "Main" },
  { key: "OffHand", labelEs: "Sec.", labelEn: "Off-hand" },
  { key: "Cape", labelEs: "Capa", labelEn: "Cape" },
  { key: "Mount", labelEs: "Montura", labelEn: "Mount" },
  { key: "Bag", labelEs: "Bolsa", labelEn: "Bag" },
  { key: "Food", labelEs: "Comida", labelEn: "Food" },
  { key: "Potion", labelEs: "Poción", labelEn: "Potion" },
];

export function formatGuildAlliance(
  guild: string | null | undefined,
  alliance: string | null | undefined,
): string | null {
  const g = guild?.trim() ?? "";
  const a = alliance?.trim() ?? "";
  if (g && a) return `[${a}] ${g}`;
  if (g) return g;
  if (a) return `[${a}]`;
  return null;
}

export function LoadoutPanel({
  roleLabel,
  playerName,
  guildDisplay,
  equipment,
  itemPower,
  outcomeTone,
  isSelf,
  language,
}: {
  roleLabel: string;
  playerName: string;
  guildDisplay: string | null;
  equipment: KillboardEquipment | undefined;
  itemPower: number;
  outcomeTone: "killer" | "victim";
  isSelf: boolean;
  language: Language;
}) {
  const isEs = language === "es";
  const anySlotPresent = FULL_LOADOUT_SLOTS.some((s) =>
    Boolean(equipment?.[s.key]?.Type),
  );

  return (
    <div className="space-y-3.5 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div
            className={`text-[12px] font-semibold leading-none tracking-tight ${
              outcomeTone === "killer" ? "text-[#52B788]" : "text-[#D9535F]"
            }`}
          >
            {roleLabel}
          </div>
          <div
            className={`font-display mt-1 truncate text-[17px] font-bold leading-snug tracking-[-0.02em] ${
              isSelf ? "text-white" : "text-zinc-100"
            }`}
          >
            {playerName}
          </div>
          {guildDisplay && (
            <div className="mt-0.5 truncate text-[12.5px] text-zinc-400">
              {guildDisplay}
            </div>
          )}
        </div>

        {itemPower > 0 && (
          <div className="shrink-0 text-right">
            <div className="font-display tabular-nums text-[16px] font-bold leading-none text-zinc-100">
              {formatSilver(itemPower, language)}
            </div>
            <div className="mt-1 text-[11px] font-medium text-zinc-500">IP</div>
          </div>
        )}
      </div>

      {!anySlotPresent ? (
        <div className="rounded-lg border border-white/[0.06] bg-[#0D0D10]/70 px-4 py-5 text-center text-[12.5px] text-zinc-500">
          {isEs ? "Sin equipo registrado" : "No equipment recorded"}
        </div>
      ) : (
        <div className="grid grid-cols-5 gap-2.5">
          {FULL_LOADOUT_SLOTS.map(({ key, labelEs, labelEn }) => {
            const slot: EquipmentSlot | null | undefined = equipment?.[key];
            const label = isEs ? labelEs : labelEn;
            const enchantment = slot?.Type
              ? parseEnchantmentFromItemId(slot.Type)
              : 0;
            const hasItem = Boolean(slot?.Type);
            const showCount = hasItem && (slot?.Count ?? 1) > 1;

            return (
              <div
                key={key}
                title={
                  hasItem
                    ? `${label}${showCount ? ` (×${slot!.Count})` : ""}`
                    : `${label}: ${isEs ? "Vacío" : "Empty"}`
                }
                className="flex flex-col items-center gap-1.5"
              >
                <div
                  style={{ borderColor: borders[enchantment] }}
                  className="relative flex h-[58px] w-[58px] items-center justify-center rounded-lg border border-white/[0.07] bg-[#0D0D10]/85"
                >
                  {hasItem ? (
                    <>
                      <AlbionItemIcon
                        itemId={slot!.Type}
                        quality={slot!.Quality || 1}
                        size={54}
                        alt={label}
                        className="!h-[54px] !w-[54px] !border-0 !bg-transparent"
                      />
                      {showCount && (
                        <span className="tabular-nums absolute right-0.5 bottom-0.5 rounded border border-white/[0.16] bg-[#09090B]/92 px-1 py-0.5 text-[9.5px] font-bold leading-none text-zinc-100">
                          x{slot!.Count}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-[10px] font-medium text-zinc-700">
                      —
                    </span>
                  )}
                </div>
                <span className="max-w-full truncate text-[11px] text-zinc-400">
                  {label}
                  {enchantment > 0 && " ." + enchantment}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

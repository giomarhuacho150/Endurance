import { useEffect, useState } from "react";
import {
  Clock,
  Home,
  Settings,
  ShieldCheck,
  Skull,
  Swords,
  TrendingUp,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { playerInitials, resolvePlayerAvatar } from "../lib/avatar";
import { serverLabel, TEXT } from "../lib/i18n";
import type {
  AlbionServer,
  AppConfig,
  Language,
  PlayerProfileSnapshot,
} from "../types/pandora";

export type ActiveTab =
  | "home"
  | "combatloot"
  | "pvp"
  | "market"
  | "regears"
  | "settings";

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  language: Language;
  activeServer: AlbionServer;
  onChangeServer: (server: AlbionServer) => void;
  config: AppConfig;
  playerSnapshot: PlayerProfileSnapshot | null;
}

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: typeof Home;
}

const SERVERS: AlbionServer[] = ["americas", "europe", "asia"];

function formatUtcClock(now: Date): string {
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss} UTC`;
}

export function PandoraShieldMark({ size = 34 }: { size?: number }) {
  return (
    <div
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-xl border border-[#E2B866]/45 bg-gradient-to-br from-[#16161C] via-[#0B0B0F] to-[#050507] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_4px_14px_rgba(0,0,0,0.45)]"
    >
      <svg
        width={Math.round(size * 0.62)}
        height={Math.round(size * 0.62)}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M12 2.25L4.5 5.1V11.5C4.5 16.35 7.7 20.4 12 21.75C16.3 20.4 19.5 16.35 19.5 11.5V5.1L12 2.25Z"
          stroke="#E2B866"
          strokeOpacity="0.32"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path
          fill="#E2B866"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M8.4 6.2H13.3C15.7 6.2 17.3 7.7 17.3 10C17.3 12.3 15.7 13.8 13.3 13.8H10.9V17.4C10.9 17.85 10.55 18.2 10.1 18.2H8.8C8.35 18.2 8 17.85 8 17.4V6.6C8 6.38 8.18 6.2 8.4 6.2ZM10.9 8.5V11.5H13.1C14.05 11.5 14.65 10.95 14.65 10C14.65 9.05 14.05 8.5 13.1 8.5H10.9Z"
        />
      </svg>
    </div>
  );
}

export function Sidebar({
  activeTab,
  onSelectTab,
  language,
  activeServer,
  onChangeServer,
  config,
  playerSnapshot,
}: SidebarProps) {
  const t = TEXT[language];
  const [utcTime, setUtcTime] = useState(() => formatUtcClock(new Date()));

  useEffect(() => {
    const tick = () => setUtcTime(formatUtcClock(new Date()));
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, []);

  const navItems: NavItem[] = [
    { id: "home", label: t.navHome, icon: Home },
    { id: "combatloot", label: t.navCombatLoot, icon: Swords },
    { id: "pvp", label: t.navPvpHistory, icon: Skull },
    { id: "market", label: t.navMarket, icon: TrendingUp },
    { id: "regears", label: t.navRegears, icon: ShieldCheck },
  ];

  const playerName = playerSnapshot?.name ?? config.player_name ?? null;
  const playerGuild = playerSnapshot?.guild_name ?? null;
  const playerAlliance = playerSnapshot?.alliance_name ?? null;
  const mainWeaponId =
    playerSnapshot?.latest_equipment.MainHand?.Type ??
    config.player_main_weapon ??
    null;
  const mainWeaponQuality =
    playerSnapshot?.latest_equipment.MainHand?.Quality ?? 1;
  const avatarUrl = resolvePlayerAvatar(config, playerName);

  function renderNavButton(item: NavItem) {
    const Icon = item.icon;
    const active = activeTab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelectTab(item.id)}
        className={`group relative flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left text-[13.5px] font-medium transition-all duration-150 active:scale-[0.98] ${
          active
            ? "border-white/[0.12] bg-white/[0.09] text-[#FAFAFA] shadow-[0_4px_16px_rgba(0,0,0,0.28)]"
            : "border-transparent text-[#98989F] hover:border-white/[0.06] hover:bg-white/[0.04] hover:text-[#FAFAFA]"
        }`}
      >
        {active && (
          <span className="absolute top-2.5 bottom-2.5 left-0 w-[2.5px] rounded-r-full bg-[#E2B866]" />
        )}
        <Icon
          className={`h-[17px] w-[17px] shrink-0 transition-transform duration-150 group-hover:scale-110 ${
            active
              ? "text-[#FAFAFA]"
              : "text-[#8E8E93] group-hover:text-[#FAFAFA]"
          }`}
        />
        <span className="truncate">{item.label}</span>
      </button>
    );
  }

  const guildLine = playerGuild
    ? playerAlliance
      ? `[${playerAlliance}] ${playerGuild}`
      : playerGuild
    : playerName
      ? serverLabel(activeServer, language)
      : language === "es"
        ? "Empezar"
        : "Get started";

  return (
    <aside className="relative z-10 flex h-screen w-[244px] shrink-0 flex-col border-r border-white/[0.08] bg-[#050506]/78 text-[#FAFAFA] backdrop-blur-md">
      {/* Header: Shield + Brand + Live UTC Clock + Single Global Server Selector */}
      <div className="space-y-3 border-b border-white/[0.08] px-4 py-4">
        <div className="flex items-center gap-3">
          <PandoraShieldMark size={34} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[15px] font-semibold leading-tight tracking-tight text-[#FAFAFA]">
              Pandora
            </h1>
            <div className="tabular-nums mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[#98989F]">
              <Clock className="h-3 w-3 shrink-0 text-[#E2B866]/85" />
              <span>{utcTime}</span>
            </div>
          </div>
        </div>

        {/* Global Region Selector (shared across all views) */}
        <div
          role="radiogroup"
          aria-label={language === "es" ? "Servidor" : "Server"}
          className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.08] bg-[#08080A]/75 p-1"
        >
          {SERVERS.map((srv) => {
            const selected = activeServer === srv;
            return (
              <button
                key={srv}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChangeServer(srv)}
                className={`rounded-lg px-1.5 py-1.5 text-center text-[11.5px] font-semibold transition-all duration-150 active:scale-[0.96] ${
                  selected
                    ? "bg-[#FAFAFA] text-[#08080A] shadow-sm"
                    : "text-[#8E8E93] hover:bg-white/[0.05] hover:text-[#FAFAFA]"
                }`}
              >
                {serverLabel(srv, language)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Navigation: 5 Clean Sections */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {navItems.map(renderNavButton)}
      </nav>

      {/* Fixed Footer: Ajustes + Compact Player Card (read-only avatar; managed in Ajustes) */}
      <div className="space-y-2.5 border-t border-white/[0.08] p-3">
        {renderNavButton({
          id: "settings",
          label: t.navSettings,
          icon: Settings,
        })}

        <button
          type="button"
          onClick={() => onSelectTab("home")}
          className="flex w-full items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#111113]/75 p-2 text-left backdrop-blur-md transition-all duration-150 hover:border-white/[0.16] hover:bg-[#17171A]/85"
        >
          <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-white/[0.1] bg-[#17171A]">
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt={playerName ?? "Player"}
                className="h-full w-full object-cover"
              />
            ) : mainWeaponId ? (
              <AlbionItemIcon
                itemId={mainWeaponId}
                quality={mainWeaponQuality}
                size={36}
                alt={playerName ?? "Player"}
                className="!rounded-none !border-0 !bg-transparent"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-[12px] font-semibold tracking-tight text-[#FAFAFA]">
                {playerInitials(playerName)}
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold leading-tight text-[#FAFAFA]">
              {playerName ??
                (language === "es" ? "Tu personaje" : "Your character")}
            </div>
            <div className="mt-0.5 truncate text-[11.5px] text-[#98989F]">
              {guildLine}
            </div>
          </div>
        </button>
      </div>
    </aside>
  );
}

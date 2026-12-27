import { useEffect, useState } from "react";
import {
  Clock,
  Home,
  LogOut,
  QrCode,
  Settings,
  Store,
  Swords,
  TrendingUp,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import pandoraLogoWebp from "../assets/pandora-logo.webp";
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
  | "market"
  | "marketplace"
  | "mobileqr"
  | "settings";

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  language: Language;
  activeServer: AlbionServer;
  onChangeServer: (server: AlbionServer) => void;
  onLogoutRegion: () => void;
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

export function PandoraShieldMark({ size = 46 }: { size?: number }) {
  return (
    <div
      style={{ width: size, height: size }}
      className="shrink-0 overflow-hidden rounded-lg border border-white/[0.16] border-t-white/[0.24] bg-[#0B0B0F] shadow-[0_6px_18px_rgba(0,0,0,0.45)]"
    >
      <img
        src={pandoraLogoWebp}
        alt="Pandora"
        draggable={false}
        className="h-full w-full object-cover"
      />
    </div>
  );
}

export function Sidebar({
  activeTab,
  onSelectTab,
  language,
  activeServer,
  onChangeServer,
  onLogoutRegion,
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
    { id: "market", label: t.navMarket, icon: TrendingUp },
    { id: "marketplace", label: t.navMarketplace, icon: Store },
    { id: "mobileqr", label: t.navMobileQr, icon: QrCode },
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
        className={`group relative flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-[13.5px] font-medium transition-all duration-150 active:scale-[0.98] ${
          active
            ? "border-white/[0.14] bg-white/[0.1] text-zinc-50 shadow-[0_4px_14px_rgba(0,0,0,0.28)]"
            : "border-transparent text-zinc-300 hover:border-white/[0.08] hover:bg-white/[0.05] hover:text-zinc-50"
        }`}
      >
        {active && (
          <span className="absolute top-2 bottom-2 left-0 w-[2.5px] rounded-r-full bg-[#E2B866]" />
        )}
        <Icon
          className={`h-[17px] w-[17px] shrink-0 transition-colors ${
            active
              ? "text-zinc-50"
              : "text-zinc-400 group-hover:text-zinc-100"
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
    <aside className="relative z-10 flex h-screen w-[244px] shrink-0 flex-col border-r border-white/[0.09] bg-[#07070A]/80 text-zinc-50 backdrop-blur-xl">
      {/* Brand + UTC Clock + Region Selector */}
      <div className="space-y-3 border-b border-white/[0.09] px-3.5 py-3.5">
        <div className="flex items-center gap-3">
          <PandoraShieldMark size={44} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[18px] font-semibold leading-tight tracking-tight text-zinc-50">
              Pandora
            </h1>
            <div className="tabular-nums mt-0.5 flex items-center gap-1.5 text-[11.5px] text-zinc-300">
              <Clock className="h-3 w-3 shrink-0 text-[#E2B866]" />
              <span>{utcTime}</span>
            </div>
          </div>
        </div>

        {/* Region Selector */}
        <div
          role="radiogroup"
          aria-label={language === "es" ? "Servidor" : "Server"}
          className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.1] bg-[#08080C]/80 p-1"
        >
          {SERVERS.map((srv) => {
            const selected = activeServer === srv;
            const linkedName = config.region_sessions?.[srv]?.player_name;
            return (
              <button
                key={srv}
                type="button"
                role="radio"
                aria-checked={selected}
                title={
                  linkedName
                    ? `${serverLabel(srv, language)} · ${linkedName}`
                    : serverLabel(srv, language)
                }
                onClick={() => onChangeServer(srv)}
                className={`relative rounded-md px-1.5 py-1.5 text-center text-[11.5px] font-semibold transition-all duration-150 active:scale-[0.96] ${
                  selected
                    ? "bg-zinc-50 text-[#08080A] shadow-sm"
                    : "text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
                }`}
              >
                <span>{serverLabel(srv, language)}</span>
                {linkedName && !selected && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[#E2B866]"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Navigation: 5 Clean Sections */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-3.5">
        {navItems.map(renderNavButton)}
      </nav>

      {/* Footer: Settings + Compact Character Card */}
      <div className="space-y-2 border-t border-white/[0.09] p-3">
        {renderNavButton({
          id: "settings",
          label: t.navSettings,
          icon: Settings,
        })}

        <div className="overflow-hidden rounded-xl border border-white/[0.1] border-t-white/[0.14] bg-[#101015]/80 backdrop-blur-xl">
          <button
            type="button"
            onClick={() => onSelectTab("home")}
            className="flex w-full items-center gap-2.5 p-2.5 text-left transition-colors hover:bg-white/[0.04]"
          >
            <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-white/[0.12] bg-[#17171B]">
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
                <span className="flex h-full w-full items-center justify-center text-[12px] font-semibold tracking-tight text-zinc-50">
                  {playerInitials(playerName)}
                </span>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold leading-snug text-zinc-50">
                {playerName ??
                  (language === "es" ? "Tu personaje" : "Your character")}
              </div>
              <div className="truncate text-[11.5px] text-zinc-300">
                {guildLine}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onLogoutRegion}
            className="flex w-full items-center justify-center gap-1.5 border-t border-white/[0.07] px-2.5 py-2 text-[11.5px] font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-zinc-50"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span className="truncate">
              {language === "es"
                ? "Cambiar cuenta"
                : "Switch account"}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}

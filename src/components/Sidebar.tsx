import { useEffect, useState } from "react";
import {
  Clock,
  Home,
  LogOut,
  QrCode,
  Settings,
  Skull,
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
  | "pvp"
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

export function PandoraShieldMark({ size = 50 }: { size?: number }) {
  return (
    <div
      style={{ width: size, height: size }}
      className="shrink-0 overflow-hidden rounded-xl border border-white/[0.16] border-t-white/[0.24] bg-[#0B0B0F] shadow-[0_8px_22px_rgba(0,0,0,0.48)]"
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
    { id: "pvp", label: t.navPvpHistory, icon: Skull },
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
    <aside className="relative z-10 flex h-screen w-[252px] shrink-0 flex-col border-r border-white/[0.08] bg-[#07070A]/72 text-[#FAFAFA] backdrop-blur-xl">
      {/* Header: Enlarged Animated Zelda Brand Mark + Wordmark + Live UTC Clock + Region Selector */}
      <div className="space-y-3.5 border-b border-white/[0.08] px-4 py-4">
        <div className="flex items-center gap-3.5">
          <PandoraShieldMark size={50} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold leading-tight tracking-tight text-[#FAFAFA]">
              Pandora
            </h1>
            <div className="tabular-nums mt-1 flex items-center gap-1.5 text-[11.5px] text-[#98989F]">
              <Clock className="h-3 w-3 shrink-0 text-[#E2B866]/85" />
              <span>{utcTime}</span>
            </div>
          </div>
        </div>

        {/* Global Region Selector (per-region saved character sessions) */}
        <div
          role="radiogroup"
          aria-label={language === "es" ? "Servidor" : "Server"}
          className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.08] bg-[#08080A]/65 p-1"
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
                className={`relative rounded-lg px-1.5 py-1.5 text-center text-[11.5px] font-semibold transition-all duration-150 active:scale-[0.96] ${
                  selected
                    ? "bg-[#FAFAFA] text-[#08080A] shadow-sm"
                    : "text-[#8E8E93] hover:bg-white/[0.06] hover:text-[#FAFAFA]"
                }`}
              >
                <span>{serverLabel(srv, language)}</span>
                {linkedName && !selected && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[#E2B866]/80"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Navigation: 6 Clean Sections */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {navItems.map(renderNavButton)}
      </nav>

      {/* Fixed Footer: Ajustes + Compact Player Card + Switch Account / Sign Out */}
      <div className="space-y-2.5 border-t border-white/[0.08] p-3">
        {renderNavButton({
          id: "settings",
          label: t.navSettings,
          icon: Settings,
        })}

        <div className="overflow-hidden rounded-xl border border-white/[0.08] border-t-white/[0.12] bg-[#101014]/70 backdrop-blur-xl">
          <button
            type="button"
            onClick={() => onSelectTab("home")}
            className="flex w-full items-center gap-2.5 p-2.5 text-left transition-colors hover:bg-white/[0.04]"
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
              <div className="truncate text-[13px] font-semibold leading-snug text-[#FAFAFA]">
                {playerName ??
                  (language === "es" ? "Tu personaje" : "Your character")}
              </div>
              <div className="truncate text-[11.5px] text-[#98989F]">
                {guildLine}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onLogoutRegion}
            className="flex w-full items-center justify-center gap-1.5 border-t border-white/[0.06] px-2.5 py-2 text-[11.5px] font-medium text-[#98989F] transition-colors hover:bg-white/[0.05] hover:text-[#FAFAFA]"
          >
            <LogOut className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {language === "es"
                ? "Cambiar cuenta / Cerrar sesión"
                : "Switch account / Sign out"}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}

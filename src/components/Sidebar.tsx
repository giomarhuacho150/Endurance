import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Clock,
  Home,
  Settings,
  ShieldCheck,
  Swords,
  TrendingUp,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { playerInitials, processAvatarFile } from "../lib/avatar";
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
  onUploadAvatar: (dataUrl: string) => Promise<void>;
  onNotify: (msg: string) => void;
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
      className="flex shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-gradient-to-br from-white/[0.12] to-white/[0.03] shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]"
    >
      <svg
        width={Math.round(size * 0.54)}
        height={Math.round(size * 0.54)}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M12 2.75L4.5 5.75V11.6C4.5 16.45 7.68 20.52 12 21.75C16.32 20.52 19.5 16.45 19.5 11.6V5.75L12 2.75Z"
          stroke="#FAFAFA"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M9 9.5H15M9 13H13.2"
          stroke="#E2B866"
          strokeWidth="1.75"
          strokeLinecap="round"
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
  onUploadAvatar,
  onNotify,
}: SidebarProps) {
  const t = TEXT[language];
  const fileInputRef = useRef<HTMLInputElement>(null);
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
  const avatarUrl = config.player_avatar ?? null;

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await processAvatarFile(file);
      await onUploadAvatar(dataUrl);
      onNotify(
        language === "es" ? "Foto guardada." : "Photo saved.",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  }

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
      {/* Header: Shield + Brand + Live UTC Clock + Quick Server Selector */}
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

        {/* Quick Server Selector */}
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

      {/* Main Navigation: Exactly 4 Sections */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
        {navItems.map(renderNavButton)}
      </nav>

      {/* Fixed Footer: Ajustes + Compact Player Card */}
      <div className="space-y-2.5 border-t border-white/[0.08] p-3">
        {renderNavButton({
          id: "settings",
          label: t.navSettings,
          icon: Settings,
        })}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        <div className="flex items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#111113]/75 p-2 backdrop-blur-md transition-all duration-150 hover:border-white/[0.16] hover:bg-[#17171A]/85">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={language === "es" ? "Cambiar foto" : "Change photo"}
            className="group/avatar relative h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-white/[0.1] bg-[#17171A]"
          >
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt={playerName ?? "Player"}
                className="h-full w-full object-cover transition-transform duration-200 group-hover/avatar:scale-105"
              />
            ) : mainWeaponId ? (
              <AlbionItemIcon
                itemId={mainWeaponId}
                quality={mainWeaponQuality}
                size={36}
                alt={playerName ?? mainWeaponId}
                className="!rounded-none !border-0 !bg-transparent"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center text-[12px] font-semibold tracking-tight text-[#FAFAFA]">
                {playerInitials(playerName)}
              </span>
            )}
            <span className="absolute inset-0 flex items-center justify-center bg-black/65 opacity-0 transition-opacity group-hover/avatar:opacity-100">
              <Camera className="h-3.5 w-3.5 text-[#FAFAFA]" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab("home")}
            className="min-w-0 flex-1 text-left"
          >
            <div className="truncate text-[13px] font-semibold leading-tight text-[#FAFAFA]">
              {playerName ??
                (language === "es" ? "Tu personaje" : "Your character")}
            </div>
            <div className="mt-0.5 truncate text-[11.5px] text-[#98989F]">
              {guildLine}
            </div>
          </button>
        </div>
      </div>
    </aside>
  );
}

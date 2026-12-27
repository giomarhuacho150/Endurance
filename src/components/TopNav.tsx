import { useEffect, useRef, useState } from "react";
import {
  Bell,
  CheckCheck,
  ChevronDown,
  Coins,
  Globe,
  Home,
  Image as ImageIcon,
  LogOut,
  MessageSquare,
  QrCode,
  Radio,
  Settings,
  Store,
  Swords,
  Trash2,
  TrendingUp,
  User,
} from "lucide-react";
import pandoraLogoWebp from "../assets/pandora-logo.webp";
import { PlayerAvatar } from "./PlayerAvatar";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import { serverLabel, TEXT } from "../lib/i18n";
import {
  formatNotificationTime,
  type AppNotification,
  type NotificationCategory,
} from "../lib/notifications";
import type {
  AlbionServer,
  AllServersStatusResponse,
  AppConfig,
  Language,
  ListenerConnectionState,
  PlayerProfileSnapshot,
} from "../types/pandora";

export type ActiveTab =
  | "home"
  | "combatloot"
  | "market"
  | "marketplace"
  | "mobileqr"
  | "settings";

interface TopNavProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  language: Language;
  activeServer: AlbionServer;
  serverStatuses?: AllServersStatusResponse | null;
  config: AppConfig;
  playerSnapshot: PlayerProfileSnapshot | null;
  listenerState: ListenerConnectionState;
  notifications: AppNotification[];
  onMarkNotificationRead: (id: string) => void;
  onMarkAllNotificationsRead: () => void;
  onClearNotifications: () => void;
  onOpenServerSelector: () => void;
  onOpenAvatarPicker: () => void;
  onSwitchAccount: () => void;
}

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: typeof Home;
}

export function PandoraShieldMark({ size = 34 }: { size?: number }) {
  return (
    <div
      style={{ width: size, height: size }}
      className="shrink-0 overflow-hidden rounded-md border border-white/[0.1] bg-[#121721]"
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

function notificationCategoryMeta(category: NotificationCategory) {
  switch (category) {
    case "capture":
      return {
        icon: Radio,
        badgeCls: "border-emerald-400/25 bg-emerald-400/10 text-emerald-300",
      };
    case "loot":
      return {
        icon: Coins,
        badgeCls: "border-white/[0.1] bg-white/[0.05] text-zinc-200",
      };
    case "market":
      return {
        icon: TrendingUp,
        badgeCls: "border-sky-400/25 bg-sky-400/10 text-sky-300",
      };
    case "marketplace":
      return {
        icon: MessageSquare,
        badgeCls: "border-violet-400/25 bg-violet-400/10 text-violet-300",
      };
    default:
      return {
        icon: User,
        badgeCls: "border-white/[0.1] bg-white/[0.05] text-zinc-300",
      };
  }
}

export function TopNav({
  activeTab,
  onSelectTab,
  language,
  activeServer,
  serverStatuses,
  config,
  playerSnapshot,
  listenerState,
  notifications,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onClearNotifications,
  onOpenServerSelector,
  onOpenAvatarPicker,
  onSwitchAccount,
}: TopNavProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [bellOpen, setBellOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const bellRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!bellOpen && !profileMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (bellOpen && bellRef.current && !bellRef.current.contains(target)) {
        setBellOpen(false);
      }
      if (
        profileMenuOpen &&
        profileRef.current &&
        !profileRef.current.contains(target)
      ) {
        setProfileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBellOpen(false);
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [bellOpen, profileMenuOpen]);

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
  const avatarSrc = resolvePlayerAvatar(config, playerName);
  const avatarFrame = resolvePlayerAvatarFrame(config, playerName);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const activeRegionStatus = serverStatuses?.[activeServer] ?? null;
  const serverStatusDotCls =
    activeRegionStatus?.status === "online"
      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]"
      : activeRegionStatus?.status === "maintenance"
        ? "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]"
        : listenerState === "connected"
          ? "bg-emerald-400"
          : "bg-zinc-500";

  const serverStatusLabel =
    activeRegionStatus?.status === "online"
      ? isEs
        ? "En línea"
        : "Online"
      : activeRegionStatus?.status === "maintenance"
        ? isEs
          ? "Mantenimiento"
          : "Maintenance"
        : null;

  return (
    <header className="relative z-30 flex h-[54px] w-full shrink-0 items-stretch justify-between border-b border-white/[0.08] bg-[#0B0E14]/95 px-3 backdrop-blur-md lg:px-5">
      {/* LEFT: Clean Pandora Mark/Name + Title Case Navigation Tabs */}
      <div className="flex min-w-0 items-stretch gap-1 lg:gap-2">
        <button
          type="button"
          onClick={() => onSelectTab("home")}
          className="group mr-2 flex items-center gap-2.5 pr-2.5 text-left transition-opacity hover:opacity-90"
        >
          <PandoraShieldMark size={30} />
          <span className="hidden text-[15.5px] font-semibold tracking-tight text-zinc-100 sm:inline">
            Pandora
          </span>
        </button>

        <div className="my-3 hidden w-[1px] bg-white/[0.08] sm:block" />

        <nav
          aria-label="Primary"
          className="flex items-stretch overflow-x-auto"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`group relative flex items-center gap-2 whitespace-nowrap px-3.5 text-[13.5px] transition-colors lg:px-4 ${
                  active
                    ? "font-semibold text-white"
                    : "font-medium text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-100"
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 shrink-0 transition-colors ${
                    active
                      ? "text-zinc-100"
                      : "text-zinc-500 group-hover:text-zinc-300"
                  }`}
                />
                <span>{item.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute right-2.5 bottom-0 left-2.5 h-[2px] rounded-full bg-zinc-100"
                  />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* RIGHT UTILITY CLUSTER: Neutral Server Button + Bell + Profile Chip + Settings */}
      <div className="flex shrink-0 items-center gap-2">
        {/* Active Server Button with Official Albion Live Status */}
        <button
          type="button"
          onClick={onOpenServerSelector}
          title={
            activeRegionStatus?.message
              ? `${serverLabel(activeServer, language)} · ${activeRegionStatus.message}`
              : isEs
                ? "Cambiar de servidor"
                : "Switch server"
          }
          className="group inline-flex h-[34px] items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.05] px-2.5 text-[12.5px] font-medium text-zinc-200 transition-colors hover:border-white/[0.15] hover:bg-white/[0.1] hover:text-white"
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${serverStatusDotCls}`}
          />
          <Globe className="hidden h-3.5 w-3.5 text-zinc-400 sm:block" />
          <span>{serverLabel(activeServer, language)}</span>
          {serverStatusLabel && (
            <span
              className={`hidden text-[11px] font-medium lg:inline ${
                activeRegionStatus?.status === "online"
                  ? "text-emerald-300/90"
                  : "text-amber-300/95"
              }`}
            >
              · {serverStatusLabel}
            </span>
          )}
          <ChevronDown className="h-3 w-3 text-zinc-500 transition-colors group-hover:text-zinc-300" />
        </button>

        {/* Notifications Bell Dropdown */}
        <div ref={bellRef} className="relative">
          <button
            type="button"
            onClick={() => {
              setProfileMenuOpen(false);
              setBellOpen((prev) => !prev);
            }}
            aria-label={isEs ? "Notificaciones" : "Notifications"}
            aria-expanded={bellOpen}
            className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-md border transition-colors ${
              bellOpen
                ? "border-white/[0.2] bg-white/[0.12] text-white"
                : "border-white/[0.08] bg-white/[0.05] text-zinc-300 hover:border-white/[0.15] hover:bg-white/[0.1] hover:text-white"
            }`}
          >
            <Bell className="h-4 w-4" />
            {unreadCount > 0 && (
              <span className="tabular-nums absolute -top-1 -right-1 flex h-[16px] min-w-[16px] items-center justify-center rounded-full border border-[#0B0E14] bg-zinc-100 px-1 text-[10px] font-bold leading-none text-zinc-950">
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
          </button>

          {bellOpen && (
            <div className="wl-modal-surface wl-animate-card absolute top-[42px] right-0 z-50 w-[356px] max-w-[92vw] overflow-hidden rounded-xl">
              <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0F141D] px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-zinc-100">
                    {isEs ? "Notificaciones" : "Notifications"}
                  </span>
                  {unreadCount > 0 && (
                    <span className="tabular-nums rounded border border-white/[0.12] bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-semibold text-zinc-200">
                      {unreadCount}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={onMarkAllNotificationsRead}
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-300 transition-colors hover:text-white"
                    >
                      <CheckCheck className="h-3.5 w-3.5" />
                      <span>{isEs ? "Marcar leídas" : "Mark read"}</span>
                    </button>
                  )}
                  {notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearNotifications}
                      title={isEs ? "Limpiar historial" : "Clear all"}
                      className="rounded p-1 text-zinc-500 transition-colors hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-[380px] divide-y divide-white/[0.06] overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-5 py-8 text-center">
                    <Bell className="mx-auto mb-2 h-5 w-5 text-zinc-600" />
                    <div className="text-[12.5px] text-zinc-400">
                      {isEs
                        ? "Sin eventos recientes en esta sesión."
                        : "No recent events in this session."}
                    </div>
                  </div>
                ) : (
                  notifications.map((item) => {
                    const meta = notificationCategoryMeta(item.category);
                    const Icon = meta.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onMarkNotificationRead(item.id);
                          if (item.targetTab) {
                            onSelectTab(item.targetTab);
                            setBellOpen(false);
                          }
                        }}
                        className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.04] ${
                          item.read ? "opacity-65" : "bg-white/[0.025]"
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${meta.badgeCls}`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] font-semibold text-zinc-100">
                              {item.title}
                            </span>
                            {!item.read && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
                            )}
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-zinc-400">
                            {item.body}
                          </p>
                          <div className="tabular-nums mt-1 text-[11px] text-zinc-500">
                            {formatNotificationTime(item.timestampMs, language)}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Active Player Portrait Chip + Quick Account Menu */}
        <div ref={profileRef} className="relative">
          <button
            type="button"
            onClick={() => {
              setBellOpen(false);
              setProfileMenuOpen((prev) => !prev);
            }}
            aria-expanded={profileMenuOpen}
            className={`group flex h-[34px] items-center gap-2 rounded-md border pr-2.5 pl-1 transition-colors ${
              profileMenuOpen
                ? "border-white/[0.2] bg-white/[0.12]"
                : "border-white/[0.08] bg-white/[0.05] hover:border-white/[0.15] hover:bg-white/[0.1]"
            }`}
          >
            <PlayerAvatar
              src={avatarSrc}
              playerName={playerName}
              frame={avatarFrame}
              size={28}
            />
            <span className="hidden max-w-[120px] truncate text-[12.5px] font-medium text-zinc-100 md:inline">
              {playerName ?? (isEs ? "Jugador" : "Player")}
            </span>
            <ChevronDown className="h-3 w-3 text-zinc-500 transition-colors group-hover:text-zinc-300" />
          </button>

          {profileMenuOpen && (
            <div className="wl-modal-surface wl-animate-card absolute top-[42px] right-0 z-50 w-[236px] overflow-hidden rounded-xl">
              <div className="flex items-center gap-2.5 border-b border-white/[0.08] bg-[#0F141D] px-3.5 py-3">
                <PlayerAvatar
                  src={avatarSrc}
                  playerName={playerName}
                  frame={avatarFrame}
                  size={40}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-semibold text-zinc-100">
                    {playerName ?? (isEs ? "Jugador" : "Player")}
                  </div>
                  <div className="truncate text-[11.5px] text-zinc-400">
                    {playerGuild
                      ? playerAlliance
                        ? `[${playerAlliance}] ${playerGuild}`
                        : playerGuild
                      : serverLabel(activeServer, language)}
                  </div>
                </div>
              </div>

              <div className="p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    onSelectTab("home");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-zinc-200 transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <User className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Ver perfil" : "View profile"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    onOpenAvatarPicker();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-zinc-200 transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Elegir avatar" : "Choose avatar"}</span>
                </button>

                <div className="my-1 border-t border-white/[0.07]" />

                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    onSwitchAccount();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-zinc-200 transition-colors hover:bg-white/[0.06] hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Cambiar cuenta" : "Switch account"}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Settings Gear Button */}
        <button
          type="button"
          onClick={() => onSelectTab("settings")}
          title={t.navSettings}
          aria-label={t.navSettings}
          className={`flex h-[34px] w-[34px] items-center justify-center rounded-md border transition-colors ${
            activeTab === "settings"
              ? "border-white/[0.2] bg-white/[0.12] text-white"
              : "border-white/[0.08] bg-white/[0.05] text-zinc-300 hover:border-white/[0.15] hover:bg-white/[0.1] hover:text-white"
          }`}
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}

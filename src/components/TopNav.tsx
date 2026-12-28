import {
  memo,
  startTransition,
  useOptimistic,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Bell,
  CheckCheck,
  ChevronDown,
  Home,
  Image as ImageIcon,
  LogOut,
  Newspaper,
  QrCode,
  Settings,
  Shield,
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
} from "../lib/notifications";
import type {
  AlbionServer,
  AppConfig,
  Language,
  PlayerProfileSnapshot,
} from "../types/pandora";

export type ActiveTab =
  | "home"
  | "combatloot"
  | "battles"
  | "market"
  | "marketplace"
  | "news"
  | "mobileqr"
  | "settings";

interface TopNavProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  language: Language;
  activeServer: AlbionServer;
  config: AppConfig;
  playerSnapshot: PlayerProfileSnapshot | null;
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
      className="shrink-0 overflow-hidden rounded-md border border-white/[0.08] bg-[#111114]"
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

export const TopNav = memo(function TopNav({
  activeTab: currentTab,
  onSelectTab: navigate,
  language,
  activeServer,
  config,
  playerSnapshot,
  notifications,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onClearNotifications,
  onOpenServerSelector,
  onOpenAvatarPicker,
  onSwitchAccount,
}: TopNavProps) {
  const [activeTab, highlight] = useOptimistic(currentTab);
  function onSelectTab(tab: ActiveTab) {
    startTransition(() => {
      highlight(tab);
      navigate(tab);
    });
  }
  const t = TEXT[language];
  const isEs = language === "es";

  const [bellOpen, setBellOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const navRef = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const line = indicator.current;
    const current = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !line || !current) return;
    const align = () => {
      line.style.transform = `translateX(${current.offsetLeft + 8}px) scaleX(${current.offsetWidth - 16})`;
      if (nav.scrollWidth > nav.clientWidth) {
        current.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(nav);
    observer.observe(current);
    return () => observer.disconnect();
  }, [activeTab, language]);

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

  const navItems = useMemo<NavItem[]>(
    () => [
      { id: "home", label: t.navHome, icon: Home },
      { id: "combatloot", label: t.navCombatLoot, icon: Swords },
      { id: "battles", label: t.navBattles, icon: Shield },
      { id: "market", label: t.navMarket, icon: TrendingUp },
      { id: "marketplace", label: t.navMarketplace, icon: Store },
      { id: "news", label: t.navNews, icon: Newspaper },
      { id: "mobileqr", label: t.navMobileQr, icon: QrCode },
    ],
    [
      t.navHome,
      t.navCombatLoot,
      t.navBattles,
      t.navMarket,
      t.navMarketplace,
      t.navNews,
      t.navMobileQr,
    ],
  );

  const playerName = playerSnapshot?.name ?? config.player_name ?? null;
  const playerGuild = playerSnapshot?.guild_name ?? null;
  const playerAlliance = playerSnapshot?.alliance_name ?? null;
  const avatarSrc = resolvePlayerAvatar(config, playerName);
  const avatarFrame = resolvePlayerAvatarFrame(config, playerName);

  const unreadCount = useMemo(
    () => notifications.reduce((acc, n) => acc + (n.read ? 0 : 1), 0),
    [notifications],
  );

  return (
    <header className="relative z-30 flex h-[54px] overflow-visible w-full shrink-0 items-stretch justify-between gap-3 border-b border-white/[0.08] bg-[#09090B] px-5 xl:gap-4 xl:px-7">
      {/* LEFT: Pandora Mark + Primary Navigation Tabs */}
      <div className="flex min-w-0 flex-1 items-stretch gap-1 xl:gap-2">
        <button
          type="button"
          onClick={() => onSelectTab("home")}
          className="group mr-1 flex shrink-0 items-center gap-2 pr-1.5 text-left hover:opacity-90 xl:mr-2 xl:gap-2.5 xl:pr-2.5"
        >
          {/* The native frame owns the app icon. Keep just the wordmark here. */}
          <span className="font-display text-[18px] font-bold text-zinc-100 xl:text-[20px]">
            Pandora
          </span>
        </button>

        <div className="my-3 hidden w-[1px] shrink-0 bg-white/[0.08] sm:block" />

        <nav
          ref={navRef}
          aria-label={isEs ? "Principal" : "Primary"}
          className="relative flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                aria-current={active ? "page" : undefined}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`group relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-[12px] xl:gap-1.5 xl:px-2.5 xl:text-[13px] 2xl:px-3.5 2xl:text-[13.5px] ${
                  active
                    ? "font-semibold text-white"
                    : "font-medium text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-100"
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 shrink-0 ${
                    active
                      ? "text-zinc-100"
                      : "text-zinc-400 group-hover:text-zinc-300"
                  }`}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
          <span
            ref={indicator}
            aria-hidden="true"
            className={`wl-slide absolute bottom-0 left-0 h-0.5 w-px origin-left bg-zinc-100 ${activeTab === "settings" ? "invisible" : ""}`}
          />
        </nav>
      </div>

      {/* RIGHT UTILITY CLUSTER: Minimal Region Button + Bell + Profile Chip + Settings */}
      <div className="flex shrink-0 items-center gap-1.5 xl:gap-2">
        {/* Crisp Minimal Region Selector (Name + Chevron only) */}
        <button
          type="button"
          onClick={onOpenServerSelector}
          title={isEs ? "Cambiar de servidor" : "Switch server"}
          className="group inline-flex h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/[0.08] bg-white/[0.04] px-2.5 text-[12px] font-medium text-zinc-200 hover:border-white/[0.16] hover:bg-white/[0.09] hover:text-white xl:px-3 xl:text-[12.5px]"
        >
          <span>{serverLabel(activeServer, language)}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400 group-hover:text-zinc-300" />
        </button>

        {/* Clean Monochrome Notifications Bell Dropdown */}
        <div
          ref={bellRef}
          className="relative flex h-[46px] items-center overflow-visible pr-1.5"
        >
          <button
            type="button"
            onClick={() => {
              setProfileMenuOpen(false);
              setBellOpen((prev) => !prev);
            }}
            aria-label={isEs ? "Notificaciones" : "Notifications"}
            aria-expanded={bellOpen}
            className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-md border ${
              bellOpen
                ? "border-white/[0.2] bg-white/[0.12] text-white"
                : "border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.09] hover:text-white"
            }`}
          >
            <Bell className={unreadCount ? "mr-1 mt-1 h-4 w-4" : "h-4 w-4"} />
            {unreadCount > 0 && (
              <span className="tabular-nums absolute -right-[6px] -top-[2px] flex h-4 min-w-4 items-center justify-center rounded-full border border-[#09090B] bg-zinc-100 px-1 text-[10px] font-bold leading-none text-zinc-950">
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
          </button>

          {bellOpen && (
            <div className="wl-modal-surface wl-animate-card absolute top-[48px] right-0 z-50 w-[340px] max-w-[92vw] overflow-hidden rounded-xl">
              <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0D0D10] px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-zinc-100">
                    {isEs ? "Alertas" : "Alerts"}
                  </span>
                  {unreadCount > 0 && (
                    <span className="tabular-nums text-[11.5px] font-medium text-zinc-400">
                      ({unreadCount})
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={onMarkAllNotificationsRead}
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-400 hover:text-zinc-100"
                    >
                      <CheckCheck className="h-3.5 w-3.5" />
                      <span>{isEs ? "Leídas" : "Read all"}</span>
                    </button>
                  )}
                  {notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearNotifications}
                      title={isEs ? "Limpiar alertas" : "Clear alerts"}
                      className="rounded p-1 text-zinc-400 hover:text-zinc-200"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-[360px] divide-y divide-white/[0.06] overflow-y-auto">
                {notifications.length === 0 ? (
                  <div className="px-5 py-8 text-center">
                    <div className="text-[12.5px] text-zinc-400">
                      {isEs
                        ? "Sin alertas pendientes."
                        : "No alerts right now."}
                    </div>
                  </div>
                ) : (
                  notifications.map((item) => (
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
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-white/[0.035] ${
                        item.read ? "opacity-55" : ""
                      }`}
                    >
                      <span
                        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                          item.read ? "bg-transparent" : "bg-zinc-100"
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold text-zinc-100">
                            {item.title}
                          </span>
                          <span className="tabular-nums shrink-0 text-[11px] text-zinc-400">
                            {formatNotificationTime(item.timestampMs, language)}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-zinc-400">
                          {item.body}
                        </p>
                      </div>
                    </button>
                  ))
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
            className={`group flex h-[34px] shrink-0 items-center gap-1.5 rounded-md border pr-2 pl-1 xl:gap-2 xl:pr-2.5 ${
              profileMenuOpen
                ? "border-white/[0.2] bg-white/[0.12]"
                : "border-white/[0.08] bg-white/[0.04] hover:border-white/[0.16] hover:bg-white/[0.09]"
            }`}
          >
            <PlayerAvatar
              src={avatarSrc}
              playerName={playerName}
              frame={avatarFrame}
              size={28}
            />
            <span className="hidden max-w-[104px] truncate text-[12.5px] font-medium text-zinc-100 xl:inline 2xl:max-w-[132px]">
              {playerName ?? (isEs ? "Jugador" : "Player")}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0 text-zinc-400 group-hover:text-zinc-300" />
          </button>

          {profileMenuOpen && (
            <div className="wl-modal-surface wl-animate-card absolute top-[42px] right-0 z-50 w-[236px] overflow-hidden rounded-xl">
              <div className="flex items-center gap-2.5 border-b border-white/[0.08] bg-[#0D0D10] px-3.5 py-3">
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
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white"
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
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{isEs ? "Cambiar avatar" : "Change avatar"}</span>
                </button>

                <div className="my-1 border-t border-white/[0.07]" />

                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    onSwitchAccount();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-zinc-200 hover:bg-white/[0.06] hover:text-white"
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
          className={`flex h-[34px] w-[34px] items-center justify-center rounded-md border ${
            activeTab === "settings"
              ? "border-white/[0.2] bg-white/[0.12] text-white"
              : "border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.09] hover:text-white"
          }`}
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
});

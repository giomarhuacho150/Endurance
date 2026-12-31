import {
    Bell,
    CheckCheck,
    ChevronDown,
    Download,
    Image as ImageIcon,
    LogOut,
    Settings,
    Trash2,
    User,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import enduranceLogoWebp from "../assets/endurance-logo.webp";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import { serverLabel, TEXT } from "../lib/i18n";
import { formatNotificationTime, type AppNotification } from "../lib/notifications";
import { useDismissLayer } from "../lib/shortcuts";
import { DESKTOP_RELEASES_URL, isTauriRuntime } from "../lib/webAdapter.ts";
import type { AlbionServer, AppConfig, Language, PlayerProfileSnapshot } from "../types/endurance";
import { UpdatePill, type UpdateControls } from "./AppUpdates";
import { PlayerAvatar } from "./PlayerAvatar";

export type ActiveTab = "home" | "combatloot" | "battles" | "market" | "news" | "mobileqr" | "settings";

interface TopNavProps {
    updates: UpdateControls;
    activeTab: ActiveTab;
    onSelectTab: (tab: ActiveTab) => void;
    language: Language;
    activeServer: AlbionServer;
    config: AppConfig;
    syncingPlayer: boolean;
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
}

export function EnduranceShieldMark({ size = 34 }: { size?: number }) {
    return (
        <div
            style={{ width: size, height: size }}
            className="shrink-0 overflow-hidden rounded-md border border-white/[0.08] bg-surface"
        >
            <img src={enduranceLogoWebp} alt="Endurance" draggable={false} className="h-full w-full object-cover" />
        </div>
    );
}

// A 100px reference width lets the highlight resize without animating layout.
export function SlidingIndicator({ active, underline = false }: { active: string; underline?: boolean }) {
    const ref = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => {
        const pill = ref.current;
        const track = pill?.parentElement;
        if (!pill || !track) return;
        let disposed = false;
        const align = () => {
            if (disposed) return;
            const escapedActive =
                typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(active) : active;
            const current =
                track.querySelector<HTMLElement>(`button[data-tab="${escapedActive}"]`) ??
                track.querySelector<HTMLElement>(
                    'button[aria-current="page"], button[aria-pressed="true"], button[aria-selected="true"]',
                );
            const inset = underline ? 10 : 0;
            const width = current?.offsetWidth ?? 0;
            if (!current || width <= 2 * inset) {
                pill.hidden = true;
                return;
            }

            // Commit the first valid geometry before enabling slide transitions.
            const initial = pill.hidden || !pill.style.transform;
            if (initial) pill.style.transition = "none";
            pill.hidden = false;
            const left = current.offsetLeft;
            pill.style.transform = `translate3d(${left + inset}px, 0, 0) scaleX(${(width - 2 * inset) / 100})`;
            if (track.scrollWidth > track.clientWidth) {
                track.scrollLeft = Math.max(left + width - track.clientWidth, Math.min(left, track.scrollLeft));
            }
            if (initial) {
                void pill.offsetWidth;
                pill.style.removeProperty("transition");
            }
        };
        align();
        const observer = new ResizeObserver(align);
        observer.observe(track);
        // Previous siblings can change width independently when fonts or counts change.
        track.querySelectorAll("button").forEach(button => observer.observe(button));
        return () => {
            disposed = true;
            observer.disconnect();
        };
    }, [active, underline]);

    return <span ref={ref} aria-hidden className={`endurance-indicator ${underline ? "endurance-underline" : ""}`} />;
}

export const TopNav = memo(function TopNav({
    updates,
    activeTab,
    onSelectTab,
    language,
    activeServer,
    config,
    playerSnapshot,
    syncingPlayer,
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
    const isTauri = isTauriRuntime();

    const [bellOpen, setBellOpen] = useState(false);
    const [profileMenuOpen, setProfileMenuOpen] = useState(false);

    const bellRef = useRef<HTMLDivElement>(null);
    const profileRef = useRef<HTMLDivElement>(null);

    useDismissLayer(bellOpen, () => setBellOpen(false), false);
    useDismissLayer(profileMenuOpen, () => setProfileMenuOpen(false), false);

    useEffect(() => {
        if (!bellOpen && !profileMenuOpen) return;
        const onPointerDown = (e: MouseEvent) => {
            const target = e.target as Node;
            if (bellOpen && bellRef.current && !bellRef.current.contains(target)) {
                setBellOpen(false);
            }
            if (profileMenuOpen && profileRef.current && !profileRef.current.contains(target)) {
                setProfileMenuOpen(false);
            }
        };
        window.addEventListener("mousedown", onPointerDown);
        return () => {
            window.removeEventListener("mousedown", onPointerDown);
        };
    }, [bellOpen, profileMenuOpen]);

    const navItems = useMemo<NavItem[]>(
        () => [
            { id: "home", label: t.navHome },
            { id: "combatloot", label: t.navCombatLoot },
            { id: "battles", label: t.navBattles },
            { id: "market", label: t.navMarket },
            { id: "news", label: t.navNews },
            ...(isTauri ? [{ id: "mobileqr" as const, label: t.navMobileQr }] : []),
        ],
        [t.navHome, t.navCombatLoot, t.navBattles, t.navMarket, t.navNews, t.navMobileQr, isTauri],
    );

    const playerName = playerSnapshot?.name ?? config.player_name ?? null;
    const playerGuild = playerSnapshot?.guild_name ?? null;
    const playerAlliance = playerSnapshot?.alliance_name ?? null;
    const avatarSrc = resolvePlayerAvatar(config, playerName);
    const avatarFrame = resolvePlayerAvatarFrame(config, playerName);

    const unreadCount = useMemo(() => notifications.reduce((acc, n) => acc + (n.read ? 0 : 1), 0), [notifications]);

    return (
        <header className="endurance-topnav relative isolate z-30 flex h-[var(--endurance-nav)] w-full shrink-0 items-stretch justify-between gap-3 overflow-visible px-5 xl:gap-4 xl:px-7">
            {/* Isolated translucent obsidian-glass header wash without dynamic backdrop-filter thrashing. */}
            <div
                aria-hidden
                className="endurance-topwash pointer-events-none absolute inset-x-0 top-0 -z-10 h-[76px]"
            />
            {/* LEFT: Endurance Mark + Primary Navigation Tabs */}
            <div className="flex min-w-0 flex-1 items-stretch gap-1 xl:gap-2">
                <button
                    type="button"
                    onClick={() => onSelectTab("home")}
                    className="group -ml-2 mr-1 flex shrink-0 items-center gap-2 px-2.5 py-2 text-left hover:opacity-90 xl:mr-2 xl:gap-2.5"
                >
                    {/* The native frame owns the app icon. Keep just the wordmark here. */}
                    <span className="font-display text-[18px] font-bold text-white xl:text-[20px]">Endurance</span>
                </button>

                <div className="my-3 hidden w-[1px] shrink-0 bg-white/[0.08] sm:block" />

                <nav
                    aria-label={isEs ? "Principal" : "Primary"}
                    className="relative flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                    {navItems.map((item, index) => {
                        const active = activeTab === item.id;
                        return (
                            <button
                                key={item.id}
                                data-tab={item.id}
                                aria-current={active ? "page" : undefined}
                                aria-keyshortcuts={`Alt+${index + 1}`}
                                type="button"
                                onClick={() => onSelectTab(item.id)}
                                className="relative flex min-h-[44px] shrink-0 items-center whitespace-nowrap px-3.5 py-2 text-[13px] font-semibold text-zinc-300/90 transition-colors duration-200 hover:text-white aria-[current=page]:text-ice xl:px-4.5 xl:text-sm 2xl:px-5"
                            >
                                <span>{item.label}</span>
                            </button>
                        );
                    })}
                    <SlidingIndicator active={activeTab} underline />
                </nav>
            </div>

            {/* RIGHT UTILITY CLUSTER: Minimal Region Button + Bell + Profile Chip + Settings */}
            <div className="flex shrink-0 items-center gap-1.5 xl:gap-2">
                {!isTauri && (
                    <a
                        href={DESKTOP_RELEASES_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={isEs ? "Descargar App" : "Download App"}
                        title={isEs ? "Descargar App" : "Download App"}
                        className="hidden h-[34px] items-center gap-1.5 rounded-full border border-white/[0.10] bg-white/[0.05] px-2.5 text-[12px] font-medium text-zinc-200 hover:border-white/[0.18] hover:bg-white/[0.10] hover:text-white md:inline-flex"
                    >
                        <Download className="size-3.5" />
                        <span className="hidden xl:inline">{isEs ? "Descargar App" : "Download App"}</span>
                    </a>
                )}
                <UpdatePill updates={updates} language={language} />
                {/* Crisp Minimal Region Selector (Name + Chevron only) */}
                <button
                    type="button"
                    onClick={onOpenServerSelector}
                    title={isEs ? "Cambiar de servidor" : "Switch server"}
                    className="group inline-flex h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 text-[12px] font-medium text-zinc-200 hover:border-white/[0.14] hover:bg-white/[0.09] hover:text-white xl:px-3 xl:text-[12.5px]"
                >
                    <span>{serverLabel(activeServer, language)}</span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-300 group-hover:text-white" />
                </button>

                {/* Clean Monochrome Notifications Bell Dropdown */}
                <div
                    ref={bellRef}
                    className={`relative ${isTauri ? "flex" : "hidden sm:flex"} h-[46px] items-center overflow-visible pr-1.5`}
                >
                    <button
                        type="button"
                        onClick={() => {
                            setProfileMenuOpen(false);
                            setBellOpen(prev => !prev);
                        }}
                        aria-label={isEs ? "Notificaciones" : "Notifications"}
                        aria-expanded={bellOpen}
                        className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-full border ${
                            bellOpen
                                ? "border-white/[0.22] bg-white/[0.12] text-white"
                                : "border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.09] hover:text-white"
                        }`}
                    >
                        <Bell className={unreadCount ? "mr-1 mt-1 h-4 w-4" : "h-4 w-4"} />
                        {unreadCount > 0 && (
                            <span className="tabular-nums absolute -right-[6px] -top-[2px] flex h-4 min-w-4 items-center justify-center rounded-full border border-canvas bg-zinc-100 px-1 text-[10px] font-bold leading-none text-zinc-950">
                                {unreadCount > 9 ? "9+" : unreadCount}
                            </span>
                        )}
                    </button>

                    {bellOpen && (
                        <div className="endurance-glass-elevated absolute top-[48px] right-0 z-50 w-[340px] min-w-[300px] max-w-[92vw] overflow-hidden rounded-2xl border border-white/[0.15] bg-[rgba(14,18,28,0.78)] shadow-[inset_0_1px_0_rgba(255,255,255,0.20),0_20px_48px_rgba(6,8,14,0.48)]">
                            <div className="flex items-center justify-between border-b border-white/[0.10] bg-white/[0.04] px-4 py-3.5">
                                <div className="flex items-center gap-2">
                                    <span className="font-display text-[14.5px] font-semibold tracking-tight text-white">
                                        {isEs ? "Alertas" : "Alerts"}
                                    </span>
                                    {unreadCount > 0 && (
                                        <span className="tabular-nums rounded-full border border-white/[0.20] bg-white/[0.10] px-2 py-0.5 text-[11px] font-semibold leading-none text-zinc-100">
                                            {unreadCount}
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center gap-2">
                                    {unreadCount > 0 && (
                                        <button
                                            type="button"
                                            onClick={onMarkAllNotificationsRead}
                                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-zinc-200 hover:bg-white/[0.08] hover:text-white"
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
                                            aria-label={isEs ? "Limpiar alertas" : "Clear alerts"}
                                            className="rounded-md p-1.5 text-zinc-300 hover:bg-white/[0.06] hover:text-white"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="max-h-[360px] divide-y divide-white/[0.08] overflow-y-auto">
                                {notifications.length === 0 ? (
                                    <div className="flex flex-col items-center justify-center gap-3 px-6 py-9 text-center">
                                        <span
                                            aria-hidden
                                            className="grid size-11 place-items-center rounded-2xl border border-white/[0.14] bg-white/[0.06] text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
                                        >
                                            <Bell className="size-5" strokeWidth={1.6} />
                                        </span>
                                        <p className="text-[13px] font-medium text-zinc-100">
                                            {isEs
                                                ? "Todo tranquilo · Sin alertas pendientes"
                                                : "All quiet · No pending alerts"}
                                        </p>
                                    </div>
                                ) : (
                                    notifications.map(item => (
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
                                            className={`flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-white/[0.06] ${
                                                item.read ? "opacity-60" : ""
                                            }`}
                                        >
                                            <span
                                                className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                                                    item.read ? "bg-transparent" : "bg-zinc-100"
                                                }`}
                                            />
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-baseline justify-between gap-2">
                                                    <span className="truncate text-[13px] font-semibold text-white">
                                                        {item.title}
                                                    </span>
                                                    <span className="tabular-nums shrink-0 text-[11px] text-zinc-300">
                                                        {formatNotificationTime(item.timestampMs, language)}
                                                    </span>
                                                </div>
                                                <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-zinc-200">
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
                <div ref={profileRef} className={`relative ${isTauri ? "" : "hidden sm:block"}`}>
                    <button
                        type="button"
                        onClick={() => {
                            setBellOpen(false);
                            setProfileMenuOpen(prev => !prev);
                        }}
                        aria-expanded={profileMenuOpen}
                        className={`group relative flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border pr-2 pl-1 xl:gap-2 xl:pr-2.5 ${
                            profileMenuOpen
                                ? "border-white/[0.22] bg-white/[0.12]"
                                : "border-white/[0.08] bg-white/[0.04] hover:border-white/[0.16] hover:bg-white/[0.09]"
                        }`}
                    >
                        <PlayerAvatar src={avatarSrc} playerName={playerName} frame={avatarFrame} size={28} />
                        {syncingPlayer && (
                            <span
                                role="status"
                                aria-label={isEs ? "Sincronizando perfil" : "Syncing profile"}
                                className="absolute bottom-0 left-6 size-2 rounded-full bg-ice ring-2 ring-[#090C12] motion-safe:animate-pulse"
                            />
                        )}
                        <span className="hidden max-w-[104px] truncate text-[12.5px] font-medium text-white xl:inline 2xl:max-w-[132px]">
                            {playerName ?? (isEs ? "Jugador" : "Player")}
                        </span>
                        <ChevronDown className="wl-slide h-3 w-3 shrink-0 text-zinc-300 group-hover:text-white group-aria-expanded:[transform:rotate(180deg)]" />
                    </button>

                    {profileMenuOpen && (
                        <div className="wl-modal-surface absolute top-[42px] right-0 z-50 w-[236px] overflow-hidden rounded-xl">
                            <div className="flex items-center gap-2.5 border-b border-white/[0.08] bg-inset px-3.5 py-3">
                                <PlayerAvatar src={avatarSrc} playerName={playerName} frame={avatarFrame} size={40} />
                                <div className="min-w-0 flex-1">
                                    <div className="truncate text-[13.5px] font-semibold text-white">
                                        {playerName ?? (isEs ? "Jugador" : "Player")}
                                    </div>
                                    <div className="truncate text-[11.5px] text-zinc-300">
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
                                    <User className="h-3.5 w-3.5 text-zinc-300" />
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
                                    <ImageIcon className="h-3.5 w-3.5 text-zinc-300" />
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
                                    <LogOut className="h-3.5 w-3.5 text-zinc-300" />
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
                    aria-current={activeTab === "settings" ? "page" : undefined}
                    title={t.navSettings}
                    aria-label={t.navSettings}
                    className={`flex h-[34px] w-[34px] items-center justify-center rounded-full border ${
                        activeTab === "settings"
                            ? "border-white/[0.28] bg-white/[0.14] text-white"
                            : "border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.09] hover:text-white"
                    }`}
                >
                    <Settings className="wl-slide h-4 w-4" />
                </button>
            </div>
        </header>
    );
});

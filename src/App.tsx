import {
    Activity,
    lazy,
    memo,
    startTransition,
    Suspense,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { UpdateDialog, useAppUpdates } from "./components/AppUpdates";
import { AvatarPickerModal } from "./components/AvatarPickerModal";
import { BannerArt, CardArt, warmArtwork } from "./components/BannerArt";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { firstLaunchOfVersion, LaunchCurtain } from "./components/LaunchCurtain";
import { ServerSelectorModal } from "./components/ServerSelectorModal";
import { TopNav, type ActiveTab } from "./components/TopNav";
import { WelcomeGate } from "./components/WelcomeGate";
import {
    ALBION_BARE_AVATARS,
    DEFAULT_AVATAR_FRAME,
    normalizeAvatarKey,
    resolveCustomPlayerAvatar,
    resolvePlayerAvatar,
    resolvePlayerAvatarFrame,
    saveLocalAvatarFrame,
} from "./lib/avatar";
import { SERVER_ART, type BannerFrame } from "./lib/bannerCatalog";
import { formatCompactSilver, sanitizeUserMessage, serverLabel } from "./lib/i18n";
import { listenWithSnapshot } from "./lib/liveSnapshot";
import {
    loadNotifications,
    pushNotification,
    saveNotifications,
    type AppNotification,
    type NotificationCategory,
} from "./lib/notifications";
import { observeParty } from "./lib/partyHistory";
import { loadPlayerShowcase, subscribeShowcaseChange } from "./lib/profileShowcase";
import {
    loadSavedProfiles,
    mergeProfilesFromConfig,
    removeSavedProfile,
    upsertSavedProfile,
    type SavedPlayerProfile,
} from "./lib/savedProfiles";
import {
    recordSessionPace,
    sameProfileMismatch,
    subscribeCombatLootUpdates,
    subscribeListenerStatus,
    subscribeLiveSessionUpdates,
} from "./lib/session";
import { useShellShortcuts } from "./lib/shortcuts";
import { api } from "./lib/tauri";
import { isTauriRuntime } from "./lib/webAdapter.ts";
import type {
    AlbionServer,
    AppConfig,
    AvatarFrameId,
    GuildProfile,
    Language,
    ListenerConnectionState,
    ListenerStatusPayload,
    PlayerProfileSnapshot,
    RegionPlayerSession,
} from "./types/endurance";
import { DEFAULT_HOME_COVER, HERO_DIMENSIONS, HOME_ART, HomeView } from "./views/HomeView";
import { AMBIENT_THEMES, SettingsView, type AmbientTheme } from "./views/SettingsView";

// Reuse reconciled lists on return. Activity disconnects effects while hidden.
const HomeWorkspace = memo(HomeView);
const CombatWorkspace = lazy(() => import("./views/CombatLootView").then(m => ({ default: memo(m.CombatLootView) })));
const MobileWorkspace = lazy(() => import("./views/MobileQrView").then(m => ({ default: memo(m.MobileQrView) })));
const BattleWorkspace = lazy(() => import("./views/BattlesView").then(m => ({ default: memo(m.BattlesView) })));
const MarketWorkspace = lazy(() => import("./views/MarketView").then(m => ({ default: memo(m.MarketView) })));
const NewsWorkspace = lazy(() => import("./views/NewsView").then(m => ({ default: memo(m.NewsView) })));

// Hidden Activity trees still render in the background. Delay their first
// import until requested, then retain scroll, filters and list state on return.
function RetainedView({ active, children }: { active: boolean; children: ReactNode }) {
    const [visited, setVisited] = useState(active);
    useEffect(() => {
        if (active) setVisited(true);
    }, [active]);
    if (!active && !visited) return null;
    return <Activity mode={active ? "visible" : "hidden"}>{children}</Activity>;
}

const FALLBACK_CONFIG: AppConfig = {
    language: "es",
    active_server: "americas",
    active_profile_id: null,
    price_cache_ttl_secs: 900,
    cta_min_assists: 5,
    dedupe_window_secs: 5,
    player_name: null,
    player_id: null,
    player_main_weapon: null,
    player_avatar: null,
    player_avatars: {},
    player_avatar_frames: {},
    region_sessions: {},
    live_capture_enabled: true,
    capture_adapter: null,
    capture_debug_log: false,
};

const SILVER_MILESTONES = [500_000, 1_000_000, 5_000_000, 10_000_000] as const;

export interface SyncPlayerResult {
    ok: boolean;
    error?: string;
}

// Validate the fields read above view boundaries before committing any IPC result.
function usableConfig(config: AppConfig) {
    const optionalName = (value: unknown) => value == null || typeof value === "string";
    return (
        (config?.language === "es" || config?.language === "en") &&
        Object.keys(SERVER_ART).includes(config.active_server) &&
        optionalName(config.player_name) &&
        optionalName(config.player_id) &&
        Object.values(config.region_sessions ?? {}).every(
            session => typeof session?.player_name === "string" && typeof session.player_id === "string",
        )
    );
}

function usableProfile(snapshot: PlayerProfileSnapshot, server: string) {
    return (
        snapshot?.server === server &&
        typeof snapshot.name === "string" &&
        typeof snapshot.player_id === "string" &&
        !!snapshot.latest_equipment &&
        [snapshot.guild_name, snapshot.guild_id, snapshot.alliance_name].every(
            name => name == null || typeof name === "string",
        ) &&
        Array.isArray(snapshot.combats) &&
        snapshot.combats.every(combat => !!combat)
    );
}

// Keep legacy uploads out of every portrait, including saved character previews.
function withOfficialAvatars(config: AppConfig): AppConfig {
    return {
        ...config,
        player_avatar:
            config.player_avatar && ALBION_BARE_AVATARS.includes(config.player_avatar) ? config.player_avatar : null,
        player_avatars: Object.fromEntries(
            Object.entries(config.player_avatars ?? {}).filter(([, src]) => ALBION_BARE_AVATARS.includes(src)),
        ),
    };
}

const AMBIENT_KEY = "endurance.ambientTheme";

function readAmbientTheme() {
    const fallback = AMBIENT_THEMES.find(theme => theme.id === "keepers")!;
    try {
        const saved = localStorage.getItem(AMBIENT_KEY);
        return AMBIENT_THEMES.find(theme => theme.id === saved) ?? fallback;
    } catch {
        return fallback;
    }
}

const STARTUP_ART = [
    ...Object.values(SERVER_ART).map(art => art.src),
    DEFAULT_HOME_COVER,
    "/assets/banners/wallpaper-crystal-league.jpg",
    ...Object.values(HOME_ART),
    ...AMBIENT_THEMES.flatMap(theme => (theme.src ? [theme.src] : [])),
];

type Cover = { src: string; frame: BannerFrame };

function usePlayerCover(player: string): Cover {
    const [revision, setRevision] = useState(0);
    useLayoutEffect(
        () =>
            subscribeShowcaseChange(key => {
                if (key === normalizeAvatarKey(player)) setRevision(n => n + 1);
            }),
        [player],
    );
    return useMemo(() => {
        const cover = loadPlayerShowcase(player);
        return { src: cover.bannerUrl ?? DEFAULT_HOME_COVER, frame: cover.frame };
    }, [player, revision]);
}

const HomePainting = memo(function HomePainting({ cover }: { cover: Cover }) {
    return (
        <div className="endurance-cover absolute inset-0">
            <div className="endurance-afterlight absolute -inset-10">
                <BannerArt {...cover} />
            </div>
            <div className="endurance-horizon absolute inset-x-0 top-0">
                <div className="endurance-breathe absolute inset-0">
                    <BannerArt {...cover} />
                </div>
            </div>
        </div>
    );
});

const UnifiedStage = memo(function UnifiedStage({
    cover,
    isHome,
    ambient,
}: {
    cover: Cover;
    isHome: boolean;
    ambient: AmbientTheme;
}) {
    // Both opaque paintings stay mounted. CSS changes their stacking order.
    const active = AMBIENT_THEMES.findIndex(theme => theme.id === ambient.id);
    return (
        <div
            aria-hidden="true"
            data-home={isHome}
            className={`${HERO_DIMENSIONS} endurance-stage pointer-events-none fixed inset-0 -z-10 overflow-hidden`}
        >
            <HomePainting cover={cover} />
            <div className="endurance-ambient-scene absolute inset-0" data-ambient={ambient.id}>
                <div className="wl-ambient-layer">
                    {ambient.id === "cover" && <BannerArt {...cover} />}
                    {AMBIENT_THEMES.map(
                        ({ id, src }, index) =>
                            src && (
                                <CardArt key={id} src={src} className={index <= active ? "opacity-100" : "opacity-0"} />
                            ),
                    )}
                </div>
            </div>
        </div>
    );
});

export default function App() {
    return (
        <ErrorBoundary>
            <EnduranceClient />
        </ErrorBoundary>
    );
}

function EnduranceClient() {
    const [curtain, setCurtain] = useState(firstLaunchOfVersion);
    const finishCurtain = useCallback(() => setCurtain(false), []);
    const updates = useAppUpdates();
    const [ambient, setAmbient] = useState(readAmbientTheme);
    useEffect(() => {
        const timer = setTimeout(() => STARTUP_ART.forEach(warmArtwork), curtain ? 240 : 0);
        return () => clearTimeout(timer);
    }, [curtain]);
    useEffect(() => {
        // Persist the crystal fallback for retired IDs, including emerald, on first load.
        try {
            localStorage.setItem(AMBIENT_KEY, ambient.id);
        } catch {
            // Keep the session selection when storage is disabled.
        }
    }, [ambient]);
    const [bootstrapping, setBootstrapping] = useState(true);
    const [temporaryStorage, setTemporaryStorage] = useState(false);
    const profileRequest = useRef(0);
    const configRequest = useRef(0);
    const pendingWrite = useRef(Promise.resolve());
    const verifying = useRef(false);
    const enteringProfile = useRef(false);
    const [showProfileGate, setShowProfileGate] = useState(false);
    const [leavingGate, setLeavingGate] = useState(false);
    const [gateInitialStep, setGateInitialStep] = useState<"server" | "profiles">("server");
    const [activeTab, setActiveTab] = useState<ActiveTab>("home");
    const selectTab = useCallback((tab: ActiveTab) => {
        startTransition(() => setActiveTab(tab));
    }, []);
    const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
    const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
    const [regionSnapshots, setRegionSnapshots] = useState<Record<string, PlayerProfileSnapshot>>({});
    const [savedProfiles, setSavedProfiles] = useState<SavedPlayerProfile[]>(() => loadSavedProfiles());
    const [syncingPlayer, setSyncingPlayer] = useState(false);
    const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
    const toastSeqRef = useRef(0);

    // Global overlays
    const [serverModalOpen, setServerModalOpen] = useState(false);
    const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
    const [captureGuideNonce, setCaptureGuideNonce] = useState(0);

    // Meaningful player alerts bell feed
    const [notifications, setNotifications] = useState<AppNotification[]>(() => loadNotifications());

    const autoRefreshedKeysRef = useRef<Set<string>>(new Set());
    // Share the existing shell subscription across tabs. Packet counters alone
    // must not invalidate the shell or its retained views.
    const [listenerStatus, setListenerStatus] = useState<ListenerStatusPayload | null>(null);
    const acceptListenerStatus = useCallback((next: ListenerStatusPayload) => {
        setListenerStatus(prev =>
            prev?.state === next.state &&
            prev.adapter_id === next.adapter_id &&
            prev.debug_log_enabled === next.debug_log_enabled &&
            prev.diagnostic?.needs_permission === next.diagnostic?.needs_permission &&
            prev.diagnostic?.os === next.diagnostic?.os &&
            sameProfileMismatch(prev.profile_mismatch, next.profile_mismatch)
                ? prev
                : next,
        );
    }, []);
    const prevListenerStateRef = useRef<ListenerConnectionState | null>(null);
    const lastLootMilestoneRef = useRef<{
        silverMilestone: number;
        topHighlightId: string | null;
    }>({
        silverMilestone: 0,
        topHighlightId: null,
    });

    const addNotification = useCallback(
        (entry: {
            category: NotificationCategory;
            title: string;
            body: string;
            targetTab?: ActiveTab;
            dedupeKey?: string;
        }) => {
            setNotifications(prev => pushNotification(prev, entry));
        },
        [],
    );

    const pushToast = useCallback((clean: string) => {
        if (!clean) return;
        toastSeqRef.current += 1;
        setToast({ id: toastSeqRef.current, text: clean });
    }, []);

    const notify = useCallback(
        (msg: string) => {
            const clean = sanitizeUserMessage(msg, config.language);
            if (clean) pushToast(clean);
        },
        [config.language, pushToast],
    );

    useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => setToast(null), 3200);
        return () => clearTimeout(timer);
    }, [toast]);

    useEffect(() => {
        let active = true;
        const fallback = () => {
            if (!active) return;
            active = false;
            setCurtain(false);
            setTemporaryStorage(isTauriRuntime());
            setBootstrapping(false);
        };
        // Only local data is needed at startup. A late reply must not overwrite
        // a selection made after a stalled IPC call.
        const timer = window.setTimeout(fallback, 8000);
        void Promise.resolve()
            .then(() => api.bootstrapApp())
            .then(payload => {
                if (!active) return;
                if (!usableConfig(payload.config)) return fallback();
                const nextSnaps = { ...(payload.region_snapshots ?? {}) };
                if (payload.player_snapshot && !nextSnaps[payload.player_snapshot.server]) {
                    nextSnaps[payload.player_snapshot.server] = payload.player_snapshot;
                }
                for (const [server, snapshot] of Object.entries(nextSnaps)) {
                    if (!usableProfile(snapshot, server)) delete nextSnaps[server];
                }
                setTemporaryStorage(Boolean(payload.temporary_storage));
                setConfig(payload.config);
                setActiveProfile(payload.active_profile);
                setRegionSnapshots(nextSnaps);
                setSavedProfiles(prev => mergeProfilesFromConfig(prev, payload.config, nextSnaps));
                setBootstrapping(false);
            })
            .catch(fallback)
            .finally(() => window.clearTimeout(timer));
        return () => {
            active = false;
            window.clearTimeout(timer);
            profileRequest.current++;
            configRequest.current++;
        };
    }, []);

    const activeServer = config.active_server;
    const regionSessions = useMemo<Record<string, RegionPlayerSession>>(
        () => config.region_sessions ?? {},
        [config.region_sessions],
    );
    const hasRegionSessions = Object.keys(regionSessions).length > 0;
    const activeRegionSession = regionSessions[activeServer] ?? null;

    const activePlayerName = hasRegionSessions
        ? (activeRegionSession?.player_name ?? null)
        : (config.player_name ?? null);
    const activePlayerId = hasRegionSessions ? (activeRegionSession?.player_id ?? null) : (config.player_id ?? null);

    const hasVerifiedPlayer = Boolean(activePlayerName?.trim() && activePlayerId?.trim());

    const playerSnapshot = useMemo(() => {
        const snap = regionSnapshots[activeServer] ?? null;
        if (!snap || !activePlayerId) return null;
        return snap.player_id === activePlayerId ? snap : null;
    }, [regionSnapshots, activeServer, activePlayerId]);

    // Keep the party buffer alive even while CombatLoot is in recovery.
    // observeParty ignores duplicate events, without rerendering the shell.
    useEffect(() => {
        return listenWithSnapshot(subscribeCombatLootUpdates, api.getCombatLootLiveState, observeParty);
    }, []);

    // Subscribe to genuinely meaningful player alerts only:
    // Albion live session connected/disconnected & high-value loot drop milestones.
    useEffect(() => {
        let active = true;
        const isEs = config.language === "es";

        const unlistenStatus = listenWithSnapshot(subscribeListenerStatus, api.getListenerStatus, (st, isEvent) => {
            acceptListenerStatus(st);
            if (!isEvent) {
                prevListenerStateRef.current = st.state;
                return;
            }
            const prev = prevListenerStateRef.current;
            prevListenerStateRef.current = st.state;
            if (prev === null || prev === st.state) return;

            if (st.state === "connected") {
                addNotification({
                    category: "capture",
                    dedupeKey: "udp-connected",
                    title: isEs ? "Albion Online conectado" : "Albion Online connected",
                    body: isEs ? "Sesión en vivo detectada en CombatLoot." : "Live session detected in CombatLoot.",
                    targetTab: "combatloot",
                });
            } else if (prev === "connected" && st.state === "waiting") {
                addNotification({
                    category: "capture",
                    dedupeKey: "udp-disconnected",
                    title: isEs ? "Albion desconectado" : "Albion disconnected",
                    body: isEs ? "La sesión en vivo quedó en espera." : "Live session returned to standby.",
                    targetTab: "combatloot",
                });
            }
        });

        let unlistenSession = () => {};
        void subscribeLiveSessionUpdates(session => {
            if (!active) return;
            recordSessionPace(session);
            const tracker = lastLootMilestoneRef.current;

            for (const milestone of SILVER_MILESTONES) {
                if (session.estimatedSilver >= milestone && tracker.silverMilestone < milestone) {
                    tracker.silverMilestone = milestone;
                    addNotification({
                        category: "loot",
                        dedupeKey: `silver-${milestone}`,
                        title: isEs
                            ? `Hito de botín: ${formatCompactSilver(milestone, config.language)} plata`
                            : `Loot milestone: ${formatCompactSilver(milestone, config.language)} silver`,
                        body: isEs
                            ? "Tu sesión superó un nuevo umbral de plata estimada."
                            : "Your session crossed a new estimated silver milestone.",
                        targetTab: "combatloot",
                    });
                }
            }

            const topDrop = session.highlightedLoot[0];
            if (topDrop && topDrop.id !== tracker.topHighlightId && topDrop.estimatedSilver >= 500_000) {
                tracker.topHighlightId = topDrop.id;
                const dropName = isEs ? topDrop.nameEs : topDrop.nameEn;
                addNotification({
                    category: "loot",
                    dedupeKey: `drop-${topDrop.id}`,
                    title: isEs ? "Botín valioso recogido" : "High-value drop",
                    body: `${dropName} (~${formatCompactSilver(topDrop.estimatedSilver, config.language)})`,
                    targetTab: "combatloot",
                });
            }
        })
            .then(fn => {
                if (!active) {
                    fn();
                } else {
                    unlistenSession = fn;
                }
            })
            .catch(() => {});

        return () => {
            active = false;
            unlistenStatus();
            unlistenSession();
        };
    }, [config.language, addNotification, acceptListenerStatus]);

    const handlePartyAuditReady = useCallback(
        (summary: { totalPlayers: number; missingPlayers: number }) => {
            const isEs = config.language === "es";
            addNotification({
                category: "audit",
                dedupeKey: `party-audit-${summary.totalPlayers}-${summary.missingPlayers}`,
                title: isEs ? "Revisión de botín de grupo lista" : "Party loot audit ready",
                body:
                    summary.missingPlayers > 0
                        ? isEs
                            ? `${summary.missingPlayers} de ${summary.totalPlayers} jugadores con objetos pendientes.`
                            : `${summary.missingPlayers} of ${summary.totalPlayers} players have missing items.`
                        : isEs
                          ? `${summary.totalPlayers} jugadores al día en el cofre.`
                          : `All ${summary.totalPlayers} players accounted for in the chest.`,
                targetTab: "combatloot",
            });
        },
        [config.language, addNotification],
    );

    // Silently refresh cached player profile once per (server, player_id) if cache is missing or lacks PvE/PvP valuations.
    useEffect(() => {
        if (bootstrapping || showProfileGate || !hasVerifiedPlayer || !activePlayerId || !activePlayerName) {
            return;
        }
        const refreshKey = `${activeServer}:${activePlayerId}`;
        if (autoRefreshedKeysRef.current.has(refreshKey)) return;

        const missingPvpValuation = Boolean(
            playerSnapshot &&
            playerSnapshot.combats.length > 0 &&
            playerSnapshot.combats.every(
                c => typeof c.estimated_gear_value !== "number" || c.estimated_gear_value === 0,
            ),
        );
        const missingVictimInventoryField = Boolean(
            playerSnapshot &&
            playerSnapshot.combats.length > 0 &&
            playerSnapshot.combats.some(c => !Array.isArray(c.victim_inventory)),
        );
        const staleSchemaVersion = Boolean(playerSnapshot && (playerSnapshot.schema_version ?? 0) < 4);
        const needsRefresh =
            !playerSnapshot ||
            playerSnapshot.player_id !== activePlayerId ||
            typeof playerSnapshot.pve_fame !== "number" ||
            (playerSnapshot.pve_fame === 0 && playerSnapshot.kill_fame > 0) ||
            missingPvpValuation ||
            missingVictimInventoryField ||
            staleSchemaVersion;
        if (!needsRefresh) return;

        autoRefreshedKeysRef.current.add(refreshKey);
        const server = activeServer;
        const nick = activePlayerName;
        const pid = activePlayerId;

        const request = ++profileRequest.current;
        void pendingWrite.current
            .then(() => (request === profileRequest.current ? api.syncPlayerProfile(server, nick, pid) : null))
            .then(snap => {
                if (
                    !snap ||
                    request !== profileRequest.current ||
                    !usableProfile(snap, server) ||
                    snap.player_id !== pid
                )
                    return;
                setRegionSnapshots(prev => ({ ...prev, [server]: snap }));
                setSavedProfiles(prev =>
                    upsertSavedProfile(prev, {
                        server,
                        playerId: snap.player_id,
                        playerName: snap.name,
                        guildName: snap.guild_name,
                        allianceName: snap.alliance_name,
                        mainWeaponId: snap.latest_equipment.MainHand?.Type ?? null,
                        killFame: snap.kill_fame,
                        lastUsedAtMs: Date.now(),
                    }),
                );
                setConfig(prev => {
                    const nextSessions = { ...(prev.region_sessions ?? {}) };
                    const prevSession = nextSessions[server];
                    nextSessions[server] = {
                        player_name: snap.name,
                        player_id: snap.player_id,
                        player_main_weapon:
                            snap.latest_equipment.MainHand?.Type ?? prevSession?.player_main_weapon ?? null,
                    };
                    if (prev.active_server !== server) {
                        return { ...prev, region_sessions: nextSessions };
                    }
                    return {
                        ...prev,
                        region_sessions: nextSessions,
                        player_name: snap.name,
                        player_id: snap.player_id,
                        player_main_weapon: nextSessions[server].player_main_weapon ?? null,
                    };
                });
            })
            .catch(() => {
                /* stay quiet when offline */
            });
    }, [
        bootstrapping,
        showProfileGate,
        hasVerifiedPlayer,
        activeServer,
        activePlayerId,
        activePlayerName,
        playerSnapshot,
    ]);

    function invalidateProfileRequest() {
        profileRequest.current++;
        verifying.current = false;
        setSyncingPlayer(false);
    }

    async function handleSaveConfig(nextConfig: AppConfig) {
        invalidateProfileRequest();
        const request = ++configRequest.current;
        setConfig(nextConfig);
        // Keep disk writes ordered even if several controls fire before React paints.
        const write = pendingWrite.current.then(() => api.saveAppConfig(nextConfig));
        pendingWrite.current = write.then(
            () => {},
            () => {},
        );
        try {
            const saved = await write;
            if (!usableConfig(saved)) throw new Error();
            if (request === configRequest.current) setConfig(saved);
        } catch (err) {
            if (request !== configRequest.current) return;
            setTemporaryStorage(true);
            notify(String(err));
        }
    }

    function handleChangeLanguage(lang: Language) {
        void handleSaveConfig({ ...config, language: lang });
    }

    function handleSelectGateServer(server: AlbionServer) {
        if (server === config.active_server) return;
        const targetSession = (config.region_sessions ?? {})[server] ?? null;
        const nextAvatar = targetSession ? resolveCustomPlayerAvatar(config, targetSession.player_name) : null;
        const nextConfig: AppConfig = {
            ...config,
            active_server: server,
            player_name: targetSession?.player_name ?? null,
            player_id: targetSession?.player_id ?? null,
            player_main_weapon: targetSession?.player_main_weapon ?? null,
            player_avatar: nextAvatar,
        };
        void handleSaveConfig(nextConfig);
    }

    function handleChangeServer(server: AlbionServer) {
        if (server === config.active_server) return;
        const targetSession = (config.region_sessions ?? {})[server] ?? null;
        const nextAvatar = targetSession ? resolveCustomPlayerAvatar(config, targetSession.player_name) : null;
        const nextConfig: AppConfig = {
            ...config,
            active_server: server,
            player_name: targetSession?.player_name ?? null,
            player_id: targetSession?.player_id ?? null,
            player_main_weapon: targetSession?.player_main_weapon ?? null,
            player_avatar: nextAvatar,
        };
        void handleSaveConfig(nextConfig);

        // If inside the client and switching to a region with no linked character, open Profile Gate directly on that server's picker
        if (!showProfileGate && !targetSession) {
            setGateInitialStep("profiles");
            setShowProfileGate(true);
        }

        notify(
            config.language === "es"
                ? `Servidor activo: ${serverLabel(server, config.language)}`
                : `Active server: ${serverLabel(server, config.language)}`,
        );
    }

    async function handleUpdatePlayerAvatar(playerName: string, avatarValue: string | null) {
        const key = normalizeAvatarKey(playerName);
        if (!key) return;
        if (avatarValue !== null && !ALBION_BARE_AVATARS.includes(avatarValue)) return;
        const nextAvatars = { ...(config.player_avatars ?? {}) };
        if (avatarValue) {
            nextAvatars[key] = avatarValue;
        } else {
            delete nextAvatars[key];
        }
        const isCurrentActive = normalizeAvatarKey(activePlayerName) === key;
        if (avatarValue === null) saveLocalAvatarFrame(playerName, DEFAULT_AVATAR_FRAME);
        await handleSaveConfig({
            ...config,
            player_avatar_frames:
                avatarValue === null
                    ? { ...config.player_avatar_frames, [key]: DEFAULT_AVATAR_FRAME }
                    : config.player_avatar_frames,
            player_avatar: isCurrentActive ? avatarValue : config.player_avatar,
            player_avatars: nextAvatars,
        });
        notify(
            avatarValue
                ? config.language === "es"
                    ? "Avatar actualizado."
                    : "Avatar updated."
                : config.language === "es"
                  ? "Retrato por defecto restaurado."
                  : "Default portrait restored.",
        );
    }

    async function handleUpdatePlayerAvatarFrame(playerName: string, frame: AvatarFrameId) {
        const key = normalizeAvatarKey(playerName);
        if (!key) return;
        saveLocalAvatarFrame(playerName, frame);
        await handleSaveConfig({
            ...config,
            player_avatar_frames: { ...config.player_avatar_frames, [key]: frame },
        });
    }

    function enterClient() {
        setActiveTab("home");
        setLeavingGate(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
        setShowProfileGate(false);
    }

    async function handleEnterSavedProfile(profile: SavedPlayerProfile) {
        if (enteringProfile.current) return;
        enteringProfile.current = true;
        const nextSessions = { ...(config.region_sessions ?? {}) };
        nextSessions[profile.server] = {
            player_name: profile.playerName,
            player_id: profile.playerId,
            player_main_weapon: profile.mainWeaponId,
        };
        const scopedAvatar = resolveCustomPlayerAvatar(config, profile.playerName);
        const nextConfig: AppConfig = {
            ...config,
            active_server: profile.server,
            player_name: profile.playerName,
            player_id: profile.playerId,
            player_main_weapon: profile.mainWeaponId,
            player_avatar: scopedAvatar,
            region_sessions: nextSessions,
        };

        setSavedProfiles(prev =>
            upsertSavedProfile(prev, {
                ...profile,
                lastUsedAtMs: Date.now(),
            }),
        );

        try {
            const save = handleSaveConfig(nextConfig);
            const request = configRequest.current;
            await save;
            // The background effect above refreshes a missing snapshot exactly once.
            if (request === configRequest.current) enterClient();
        } finally {
            enteringProfile.current = false;
        }
    }

    function handleRemoveSavedProfile(profile: SavedPlayerProfile) {
        setSavedProfiles(prev => removeSavedProfile(prev, profile.key));
        const currentRegionSession = config.region_sessions?.[profile.server];
        if (currentRegionSession?.player_id === profile.playerId) {
            const nextSessions = { ...(config.region_sessions ?? {}) };
            delete nextSessions[profile.server];
            const nextConfig: AppConfig = {
                ...config,
                region_sessions: nextSessions,
                ...(config.active_server === profile.server
                    ? {
                          player_name: null,
                          player_id: null,
                          player_main_weapon: null,
                          player_avatar: null,
                      }
                    : {}),
            };
            invalidateProfileRequest();
            const request = ++configRequest.current;
            setConfig(nextConfig);
            autoRefreshedKeysRef.current.delete(profile.key);
            setRegionSnapshots(prev => {
                const next = { ...prev };
                delete next[profile.server];
                return next;
            });
            pendingWrite.current = pendingWrite.current
                .then(async () => {
                    const saved = await api.logoutRegion(profile.server);
                    if (request === configRequest.current && usableConfig(saved)) setConfig(saved);
                })
                .catch(() => setTemporaryStorage(true));
        }
    }

    async function handleSyncPlayer(
        server: AlbionServer,
        nick: string,
        playerId?: string | null,
        options?: { silentErrorToast?: boolean },
    ): Promise<SyncPlayerResult> {
        if (verifying.current) return { ok: false };
        verifying.current = true;
        const request = ++profileRequest.current;
        setSyncingPlayer(true);
        try {
            await pendingWrite.current;
            if (request !== profileRequest.current) return { ok: false };
            const snap = await api.syncPlayerProfile(server, nick, playerId);
            if (request !== profileRequest.current) return { ok: false };
            if (!usableProfile(snap, server)) return { ok: false };
            setRegionSnapshots(prev => ({ ...prev, [server]: snap }));
            setSavedProfiles(prev =>
                upsertSavedProfile(prev, {
                    server,
                    playerId: snap.player_id,
                    playerName: snap.name,
                    guildName: snap.guild_name,
                    allianceName: snap.alliance_name,
                    mainWeaponId: snap.latest_equipment.MainHand?.Type ?? null,
                    killFame: snap.kill_fame,
                    lastUsedAtMs: Date.now(),
                }),
            );
            setConfig(prev => {
                const nextAvatars = { ...(prev.player_avatars ?? {}) };
                const prevKey = normalizeAvatarKey(prev.player_name);
                if (prevKey && prev.player_avatar && !nextAvatars[prevKey]) {
                    nextAvatars[prevKey] = prev.player_avatar;
                }
                const nextKey = normalizeAvatarKey(snap.name);
                const scopedAvatar = nextKey ? (nextAvatars[nextKey] ?? null) : null;

                const nextSessions = { ...(prev.region_sessions ?? {}) };
                const prevRegionSession = nextSessions[server];
                const sameRegionPlayer = prevRegionSession?.player_id === snap.player_id;
                const nextWeapon =
                    snap.latest_equipment.MainHand?.Type ??
                    (sameRegionPlayer ? (prevRegionSession?.player_main_weapon ?? null) : null);

                nextSessions[server] = {
                    player_name: snap.name,
                    player_id: snap.player_id,
                    player_main_weapon: nextWeapon,
                };

                return {
                    ...prev,
                    active_server: server,
                    player_name: snap.name,
                    player_id: snap.player_id,
                    player_avatar: scopedAvatar,
                    player_avatars: nextAvatars,
                    player_main_weapon: nextWeapon,
                    region_sessions: nextSessions,
                };
            });
            notify(config.language === "es" ? `${snap.name} listo.` : `${snap.name} ready.`);
            return { ok: true };
        } catch (err) {
            if (request !== profileRequest.current) return { ok: false };
            const clean = sanitizeUserMessage(String(err), config.language);
            if (!options?.silentErrorToast && clean) {
                pushToast(clean);
            }
            return { ok: false, error: clean };
        } finally {
            if (request === profileRequest.current) {
                verifying.current = false;
                setSyncingPlayer(false);
            }
        }
    }

    async function handleVerifyNewWelcomePlayer(server: AlbionServer, nick: string): Promise<SyncPlayerResult> {
        const result = await handleSyncPlayer(server, nick, null, { silentErrorToast: true });
        if (result.ok) enterClient();
        return result;
    }

    async function handleSwitchToDetectedProfile(
        targetServer: AlbionServer,
        detectedName: string | null,
    ): Promise<boolean> {
        const cleanName = detectedName?.trim() || null;
        if (cleanName) {
            const matched = savedProfiles.find(
                profile =>
                    profile.server === targetServer && profile.playerName.toLowerCase() === cleanName.toLowerCase(),
            );
            if (matched) {
                const nextSessions = { ...(config.region_sessions ?? {}) };
                nextSessions[matched.server] = {
                    player_name: matched.playerName,
                    player_id: matched.playerId,
                    player_main_weapon: matched.mainWeaponId,
                };
                const scopedAvatar = resolveCustomPlayerAvatar(config, matched.playerName);
                setSavedProfiles(prev => upsertSavedProfile(prev, { ...matched, lastUsedAtMs: Date.now() }));
                await handleSaveConfig({
                    ...config,
                    active_server: matched.server,
                    player_name: matched.playerName,
                    player_id: matched.playerId,
                    player_main_weapon: matched.mainWeaponId,
                    player_avatar: scopedAvatar,
                    region_sessions: nextSessions,
                });
                return true;
            }
            const synced = await handleSyncPlayer(targetServer, cleanName, null, {
                silentErrorToast: true,
            });
            if (synced.ok) return true;
        }
        // Fallback when Killboard is offline / character not yet indexed or only server changed:
        // switch active server if no name or start isolated detected capture cleanly.
        if (!cleanName && targetServer !== config.active_server) {
            const targetSession = (config.region_sessions ?? {})[targetServer] ?? null;
            const nextAvatar = targetSession ? resolveCustomPlayerAvatar(config, targetSession.player_name) : null;
            await handleSaveConfig({
                ...config,
                active_server: targetServer,
                player_name: targetSession?.player_name ?? null,
                player_id: targetSession?.player_id ?? null,
                player_main_weapon: targetSession?.player_main_weapon ?? null,
                player_avatar: nextAvatar,
            });
            return true;
        }
        await api.adoptDetectedCapture();
        return false;
    }

    const handleMarkNotificationRead = useCallback((id: string) => {
        setNotifications(prev => {
            const next = prev.map(n => (n.id === id ? { ...n, read: true } : n));
            saveNotifications(next);
            return next;
        });
    }, []);

    const handleMarkAllNotificationsRead = useCallback(() => {
        setNotifications(prev => {
            const next = prev.map(n => ({ ...n, read: true }));
            saveNotifications(next);
            return next;
        });
    }, []);

    const handleClearNotifications = useCallback(() => {
        setNotifications([]);
        saveNotifications([]);
    }, []);

    const handleOpenServerSelector = useCallback(() => setServerModalOpen(true), []);
    const handleOpenAvatarPicker = useCallback(() => setAvatarPickerOpen(true), []);
    const handleSwitchAccount = useCallback(() => {
        setGateInitialStep("profiles");
        setShowProfileGate(true);
    }, []);
    const handleOpenCaptureSettings = useCallback(() => {
        setCaptureGuideNonce(n => n + 1);
        selectTab("settings");
    }, [selectTab]);

    // Filter only for display so unrelated settings saves preserve legacy data.
    const displayConfig = useMemo(() => withOfficialAvatars(config), [config]);
    const showcasePlayer = playerSnapshot?.name ?? activePlayerName ?? "";
    const cover = usePlayerCover(showcasePlayer);
    const gateVisible = showProfileGate || !hasVerifiedPlayer;
    useEffect(() => {
        if (!gateVisible || !showcasePlayer) return;
        const { bannerUrl } = loadPlayerShowcase(showcasePlayer);
        if (bannerUrl) warmArtwork(bannerUrl);
    }, [gateVisible, showcasePlayer]);
    useShellShortcuts(!curtain && !gateVisible && !bootstrapping, activeTab, selectTab);
    useEffect(() => {
        document.documentElement.lang = config.language;
    }, [config.language]);
    const recover = {
        language: config.language,
        resetKey: useMemo(() => Symbol(), [activeTab, activeServer, activePlayerId, config.language]),
        onHome: () => selectTab("home"),
    };
    const homeRoomClass = "endurance-room w-full flex-1 px-5 pt-5 pb-8 empty:hidden xl:px-7";
    const roomClass = homeRoomClass + " mx-auto min-w-0 max-w-[1680px]";
    const mainRef = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        if (bootstrapping || gateVisible) return;
        mainRef.current?.scrollTo({ top: 0, behavior: "instant" });
        window.scrollTo({ top: 0, behavior: "instant" });
    }, [activeTab, bootstrapping, gateVisible]);

    return (
        <>
            {curtain && <LaunchCurtain onFinish={finishCurtain} />}
            {!bootstrapping && (
                <div
                    inert={curtain}
                    className="relative isolate flex h-screen w-screen flex-col overflow-hidden bg-canvas text-white"
                >
                    {(gateVisible || leavingGate) && (
                        <div
                            className="wl-gate absolute inset-0 z-20"
                            inert={!gateVisible}
                            onAnimationEnd={event => {
                                if (event.animationName === "wl-exit") setLeavingGate(false);
                            }}
                        >
                            <ErrorBoundary language={config.language} resetKey={recover.resetKey}>
                                <WelcomeGate
                                    language={config.language}
                                    config={displayConfig}
                                    activeServer={activeServer}
                                    initialStep={gateInitialStep}
                                    savedProfiles={savedProfiles}
                                    verifying={syncingPlayer}
                                    onSelectServer={handleSelectGateServer}
                                    onEnterSavedProfile={handleEnterSavedProfile}
                                    onVerifyNewPlayer={handleVerifyNewWelcomePlayer}
                                    onRemoveSavedProfile={handleRemoveSavedProfile}
                                />
                            </ErrorBoundary>
                        </div>
                    )}
                    {!gateVisible && (
                        <div className="wl-shell relative isolate flex min-h-0 flex-1 flex-col">
                            <UnifiedStage
                                key={activeServer + ":" + activePlayerId}
                                cover={cover}
                                isHome={activeTab === "home"}
                                ambient={ambient}
                            />
                            <TopNav
                                updates={updates}
                                activeTab={activeTab}
                                onSelectTab={selectTab}
                                language={config.language}
                                activeServer={activeServer}
                                config={displayConfig}
                                playerSnapshot={playerSnapshot}
                                syncingPlayer={syncingPlayer}
                                notifications={notifications}
                                onMarkNotificationRead={handleMarkNotificationRead}
                                onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
                                onClearNotifications={handleClearNotifications}
                                onOpenServerSelector={handleOpenServerSelector}
                                onOpenAvatarPicker={handleOpenAvatarPicker}
                                onSwitchAccount={handleSwitchAccount}
                            />

                            <main
                                ref={mainRef}
                                className="relative z-10 flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-transparent"
                            >
                                {/* One already-visible boundary keeps the previous room and stage
                together until a first-visit lazy import is ready. */}
                                <Suspense fallback={null}>
                                    <RetainedView active={activeTab === "battles"}>
                                        <div className={roomClass}>
                                            <ErrorBoundary {...recover}>
                                                <BattleWorkspace
                                                    key={
                                                        activeServer +
                                                        ":" +
                                                        activePlayerId +
                                                        ":" +
                                                        playerSnapshot?.guild_id
                                                    }
                                                    language={config.language}
                                                    server={activeServer}
                                                    playerSnapshot={playerSnapshot}
                                                    onNotify={notify}
                                                />
                                            </ErrorBoundary>
                                        </div>
                                    </RetainedView>
                                    <RetainedView active={activeTab === "market"}>
                                        <div className={roomClass}>
                                            <ErrorBoundary {...recover}>
                                                <MarketWorkspace
                                                    key={activeServer}
                                                    language={config.language}
                                                    server={activeServer}
                                                    onNotify={notify}
                                                />
                                            </ErrorBoundary>
                                        </div>
                                    </RetainedView>
                                    <RetainedView active={activeTab === "news"}>
                                        <div className={roomClass}>
                                            <ErrorBoundary {...recover}>
                                                <NewsWorkspace
                                                    key={config.language}
                                                    language={config.language}
                                                    onNotify={notify}
                                                />
                                            </ErrorBoundary>
                                        </div>
                                    </RetainedView>
                                    <RetainedView active={activeTab === "home"}>
                                        <div className={homeRoomClass}>
                                            <ErrorBoundary {...recover}>
                                                <HomeWorkspace
                                                    key={activeServer + ":" + activePlayerId + ":" + showcasePlayer}
                                                    language={config.language}
                                                    config={displayConfig}
                                                    activeServer={activeServer}
                                                    isLiveRunning={listenerStatus?.state === "connected"}
                                                    playerSnapshot={playerSnapshot}
                                                    onOpenAvatarPicker={handleOpenAvatarPicker}
                                                    onNotify={notify}
                                                />
                                            </ErrorBoundary>
                                        </div>
                                    </RetainedView>
                                    <RetainedView active={activeTab === "combatloot"}>
                                        <div className={roomClass}>
                                            <ErrorBoundary {...recover}>
                                                <CombatWorkspace
                                                    key={activeServer + ":" + activePlayerId}
                                                    language={config.language}
                                                    server={activeServer}
                                                    activePlayerName={activePlayerName}
                                                    listenerStatus={listenerStatus}
                                                    onListenerStatus={acceptListenerStatus}
                                                    captureAdapter={config.capture_adapter ?? null}
                                                    activeProfile={activeProfile}
                                                    playerSnapshot={playerSnapshot}
                                                    onSwitchToDetectedProfile={handleSwitchToDetectedProfile}
                                                    onCaptureSaved={patch => setConfig(prev => ({ ...prev, ...patch }))}
                                                    onOpenSettings={handleOpenCaptureSettings}
                                                    onAuditReady={handlePartyAuditReady}
                                                    onNotify={notify}
                                                />
                                            </ErrorBoundary>
                                        </div>
                                    </RetainedView>
                                    <RetainedView active={activeTab === "mobileqr"}>
                                        <div className={roomClass}>
                                            <ErrorBoundary {...recover}>
                                                <MobileWorkspace language={config.language} onNotify={notify} />
                                            </ErrorBoundary>
                                        </div>
                                    </RetainedView>
                                    {activeTab === "settings" && (
                                        <div className={roomClass}>
                                            <ErrorBoundary {...recover}>
                                                <SettingsView
                                                    updates={updates}
                                                    ambient={ambient}
                                                    cover={cover}
                                                    onAmbientChange={setAmbient}
                                                    config={config}
                                                    playerSnapshot={playerSnapshot}
                                                    openCaptureGuideNonce={captureGuideNonce}
                                                    onChangeLanguage={handleChangeLanguage}
                                                    onSaveConfig={handleSaveConfig}
                                                    onCaptureSaved={patch => setConfig(prev => ({ ...prev, ...patch }))}
                                                    onNotify={notify}
                                                />
                                            </ErrorBoundary>
                                        </div>
                                    )}
                                </Suspense>
                            </main>
                        </div>
                    )}

                    {/* Slanted Server Selector Overlay (available in both Gate and Client) */}
                    {serverModalOpen && (
                        <ErrorBoundary {...recover} onClose={() => setServerModalOpen(false)}>
                            <ServerSelectorModal
                                open={serverModalOpen}
                                language={config.language}
                                activeServer={activeServer}
                                regionSessions={regionSessions}
                                onSelectServer={handleChangeServer}
                                onClose={() => setServerModalOpen(false)}
                            />
                        </ErrorBoundary>
                    )}

                    {/* Global Avatar Picker Modal for Active Player */}
                    {avatarPickerOpen && activePlayerName && (
                        <ErrorBoundary {...recover} onClose={() => setAvatarPickerOpen(false)}>
                            <AvatarPickerModal
                                open={avatarPickerOpen}
                                language={config.language}
                                playerName={activePlayerName}
                                currentAvatar={resolvePlayerAvatar(displayConfig, activePlayerName)}
                                currentFrame={resolvePlayerAvatarFrame(config, activePlayerName)}
                                hasSelectedPortrait={Boolean(
                                    resolveCustomPlayerAvatar(displayConfig, activePlayerName),
                                )}
                                onSelectAvatar={val => handleUpdatePlayerAvatar(activePlayerName, val)}
                                onSelectFrame={frame => handleUpdatePlayerAvatarFrame(activePlayerName, frame)}
                                onClose={() => setAvatarPickerOpen(false)}
                            />
                        </ErrorBoundary>
                    )}

                    {updates.open && updates.update && (
                        <ErrorBoundary {...recover} onClose={() => updates.setOpen(false)}>
                            <UpdateDialog
                                update={updates.update}
                                language={config.language}
                                onClose={() => updates.setOpen(false)}
                                onNotify={notify}
                            />
                        </ErrorBoundary>
                    )}
                    {temporaryStorage && (
                        <div
                            role="alert"
                            className="endurance-glass-elevated fixed inset-x-4 bottom-4 z-[80] mx-auto flex w-fit max-w-[90vw] items-center gap-4 rounded-xl px-4 py-3 text-sm"
                        >
                            {config.language === "es"
                                ? "Almacenamiento local no disponible. Los cambios de esta sesión pueden perderse al cerrar."
                                : "Local storage unavailable. Changes may be lost when Endurance closes."}
                            <button
                                type="button"
                                className="shrink-0 text-ice"
                                onClick={() => setTemporaryStorage(false)}
                            >
                                {config.language === "es" ? "Entendido" : "Dismiss"}
                            </button>
                        </div>
                    )}
                    {toast && <ToastBanner key={toast.id} text={toast.text} />}
                </div>
            )}
        </>
    );
}

function ToastBanner({ text }: { text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const supportsPopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el || !supportsPopover) return;
        try {
            el.showPopover();
        } catch {
            // Ignore if already promoted or unsupported in current runtime.
        }
        return () => {
            try {
                el.hidePopover();
            } catch {
                // Ignore on unmount.
            }
        };
    }, [supportsPopover]);

    return (
        <div
            ref={ref}
            role="status"
            aria-live="polite"
            popover={supportsPopover ? "manual" : undefined}
            className="wl-animate-toast pointer-events-none fixed inset-auto right-6 bottom-6 z-[100] m-0 overflow-visible rounded-lg border border-white/[0.12] bg-elevated/96 px-4 py-2.5 text-[13px] font-medium text-zinc-100 shadow-[0_14px_34px_rgba(0,0,0,0.7)]"
        >
            {text}
        </div>
    );
}

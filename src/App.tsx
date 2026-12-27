import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppFooter } from "./components/AppFooter";
import { AvatarPickerModal } from "./components/AvatarPickerModal";
import { MarketplaceBoard } from "./components/MarketplaceBoard";
import { ServerSelectorModal } from "./components/ServerSelectorModal";
import {
  PandoraShieldMark,
  TopNav,
  type ActiveTab,
} from "./components/TopNav";
import { WelcomeGate } from "./components/WelcomeGate";
import {
  normalizeAvatarKey,
  resolveCustomPlayerAvatar,
  resolvePlayerAvatar,
  resolvePlayerAvatarFrame,
  saveLocalAvatarFrame,
} from "./lib/avatar";
import { formatCompactSilver, sanitizeUserMessage, serverLabel } from "./lib/i18n";
import {
  loadNotifications,
  pushNotification,
  saveNotifications,
  type AppNotification,
  type NotificationCategory,
} from "./lib/notifications";
import {
  loadSavedProfiles,
  mergeProfilesFromConfig,
  removeSavedProfile,
  upsertSavedProfile,
  type SavedPlayerProfile,
} from "./lib/savedProfiles";
import {
  subscribeListenerStatus,
  subscribeLiveSessionUpdates,
} from "./lib/session";
import { api } from "./lib/tauri";
import type {
  AlbionServer,
  AllServersStatusResponse,
  AppConfig,
  AvatarFrameId,
  GuildProfile,
  Language,
  ListenerConnectionState,
  PlayerProfileSnapshot,
  RegionPlayerSession,
} from "./types/pandora";
import { CombatLootView } from "./views/CombatLootView";
import { HomeView } from "./views/HomeView";
import { MarketView } from "./views/MarketView";
import { MobileQrView } from "./views/MobileQrView";
import { SettingsView } from "./views/SettingsView";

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

const SILVER_MILESTONES = [100_000, 500_000, 1_000_000, 5_000_000, 10_000_000] as const;

export interface SyncPlayerResult {
  ok: boolean;
  error?: string;
}

export default function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [showProfileGate, setShowProfileGate] = useState(true);
  const [activeTab, setActiveTab] = useState<ActiveTab>("home");
  const [config, setConfig] = useState<AppConfig>(FALLBACK_CONFIG);
  const [activeProfile, setActiveProfile] = useState<GuildProfile | null>(null);
  const [regionSnapshots, setRegionSnapshots] = useState<
    Record<string, PlayerProfileSnapshot>
  >({});
  const [savedProfiles, setSavedProfiles] = useState<SavedPlayerProfile[]>(() =>
    loadSavedProfiles(),
  );
  const [syncingPlayer, setSyncingPlayer] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Global overlays
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);

  // Live official Albion server status (cached 60s in Rust)
  const [serverStatuses, setServerStatuses] =
    useState<AllServersStatusResponse | null>(null);

  // Live capture status & Dota 2-style notifications bell feed
  const [listenerState, setListenerState] =
    useState<ListenerConnectionState>("waiting");
  const [notifications, setNotifications] = useState<AppNotification[]>(() =>
    loadNotifications(),
  );

  const autoRefreshedKeysRef = useRef<Set<string>>(new Set());
  const prevListenerStateRef = useRef<ListenerConnectionState | null>(null);
  const lastLootMilestoneRef = useRef<{
    dungeons: number;
    chests: number;
    silverMilestone: number;
    topHighlightId: string | null;
  }>({
    dungeons: 0,
    chests: 0,
    silverMilestone: 0,
    topHighlightId: null,
  });
  const catalogNotifiedRef = useRef(false);
  const marketAlertsCheckedRef = useRef<string | null>(null);

  const addNotification = useCallback(
    (entry: {
      category: NotificationCategory;
      title: string;
      body: string;
      targetTab?: ActiveTab;
      dedupeKey?: string;
    }) => {
      setNotifications((prev) => pushNotification(prev, entry));
    },
    [],
  );

  const notify = useCallback(
    (msg: string) => {
      const clean = sanitizeUserMessage(msg, config.language);
      if (clean) setToast(clean);
    },
    [config.language],
  );

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const reloadBootstrap = useCallback(async () => {
    try {
      const payload = await api.bootstrapApp();
      setConfig(payload.config);
      setActiveProfile(payload.active_profile);
      const nextSnaps: Record<string, PlayerProfileSnapshot> = {
        ...(payload.region_snapshots ?? {}),
      };
      if (
        payload.player_snapshot &&
        !nextSnaps[payload.player_snapshot.server]
      ) {
        nextSnaps[payload.player_snapshot.server] = payload.player_snapshot;
      }
      setRegionSnapshots(nextSnaps);
      setSavedProfiles((prev) =>
        mergeProfilesFromConfig(prev, payload.config, nextSnaps),
      );
    } catch {
      /* gracefully allow preview outside Tauri runtime */
    } finally {
      setBootstrapping(false);
    }
  }, []);

  useEffect(() => {
    void reloadBootstrap();
  }, [reloadBootstrap]);

  // Fetch official live Albion server status on startup and refresh every 60 seconds
  useEffect(() => {
    let active = true;
    const poll = () => {
      api
        .fetchServerStatus(false)
        .then((res) => {
          if (active) setServerStatuses(res);
        })
        .catch(() => {
          /* graceful offline fallback */
        });
    };
    poll();
    const interval = setInterval(poll, 60_000);
    return () => {
      active = false;
      clearInterval(interval);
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
  const activePlayerId = hasRegionSessions
    ? (activeRegionSession?.player_id ?? null)
    : (config.player_id ?? null);

  const hasVerifiedPlayer = Boolean(
    activePlayerName?.trim() && activePlayerId?.trim(),
  );

  const playerSnapshot = useMemo(() => {
    const snap = regionSnapshots[activeServer] ?? null;
    if (!snap || !activePlayerId) return null;
    return snap.player_id === activePlayerId ? snap : null;
  }, [regionSnapshots, activeServer, activePlayerId]);

  // Subscribe to real live Albion UDP capture status + loot session milestones for the Notifications Bell
  useEffect(() => {
    let active = true;
    const isEs = config.language === "es";

    api
      .getListenerStatus()
      .then((st) => {
        if (!active) return;
        setListenerState(st.state);
        prevListenerStateRef.current = st.state;
      })
      .catch(() => {
        /* outside Tauri */
      });

    let unlistenStatus = () => {};
    void subscribeListenerStatus((st) => {
      if (!active) return;
      setListenerState(st.state);
      const prev = prevListenerStateRef.current;
      prevListenerStateRef.current = st.state;
      if (prev === null || prev === st.state) return;

      if (st.state === "connected") {
        addNotification({
          category: "capture",
          dedupeKey: "udp-connected",
          title: isEs ? "Albion Online conectado" : "Albion Online connected",
          body: isEs
            ? "Detección pasiva activa: registrando combates y botín en vivo."
            : "Passive detection active: tracking live combat & loot.",
          targetTab: "combatloot",
        });
      } else if (prev === "connected" && st.state === "waiting") {
        addNotification({
          category: "capture",
          dedupeKey: "udp-disconnected",
          title: isEs ? "Sesión de Albion pausada" : "Albion session paused",
          body: isEs
            ? "Sin paquetes UDP recientes. Esperando reconexión al juego."
            : "No recent UDP traffic. Waiting for game reconnection.",
          targetTab: "combatloot",
        });
      } else if (st.state === "permission_required") {
        addNotification({
          category: "capture",
          dedupeKey: "udp-permission",
          title: isEs ? "Permiso de red necesario" : "Network permission needed",
          body: isEs
            ? "Revisa Ajustes para activar la captura pasiva de CombatLoot."
            : "Check Settings to enable passive CombatLoot capture.",
          targetTab: "settings",
        });
      }
    }).then((fn) => {
      unlistenStatus = fn;
    });

    let unlistenSession = () => {};
    void subscribeLiveSessionUpdates((session) => {
      if (!active) return;
      const tracker = lastLootMilestoneRef.current;
      const totalChests =
        session.chests.green +
        session.chests.blue +
        session.chests.purple +
        session.chests.gold;

      if (session.dungeonsCompleted > tracker.dungeons) {
        tracker.dungeons = session.dungeonsCompleted;
        addNotification({
          category: "loot",
          dedupeKey: `dungeon-${session.dungeonsCompleted}`,
          title: isEs
            ? `Mazmorra #${session.dungeonsCompleted} completada`
            : `Dungeon #${session.dungeonsCompleted} completed`,
          body: isEs
            ? `Botín acumulado: ~${formatCompactSilver(session.estimatedSilver, config.language)} plata.`
            : `Session loot: ~${formatCompactSilver(session.estimatedSilver, config.language)} silver.`,
          targetTab: "combatloot",
        });
      }

      if (totalChests > tracker.chests && (tracker.chests === 0 || totalChests % 5 === 0)) {
        tracker.chests = totalChests;
        addNotification({
          category: "loot",
          dedupeKey: `chest-${totalChests}`,
          title: isEs
            ? `${totalChests} ${totalChests === 1 ? "cofre abierto" : "cofres abiertos"}`
            : `${totalChests} ${totalChests === 1 ? "chest opened" : "chests opened"}`,
          body: isEs
            ? "Hito registrado en tu sesión en vivo de CombatLoot."
            : "Milestone recorded in your live CombatLoot session.",
          targetTab: "combatloot",
        });
      } else if (totalChests < tracker.chests) {
        tracker.chests = totalChests;
      }

      for (const milestone of SILVER_MILESTONES) {
        if (
          session.estimatedSilver >= milestone &&
          tracker.silverMilestone < milestone
        ) {
          tracker.silverMilestone = milestone;
          addNotification({
            category: "loot",
            dedupeKey: `silver-${milestone}`,
            title: isEs
              ? `Hito de botín: ${formatCompactSilver(milestone, config.language)} plata`
              : `Loot milestone: ${formatCompactSilver(milestone, config.language)} silver`,
            body: isEs
              ? "Tu sesión actual superó un nuevo umbral de plata estimada."
              : "Your current session crossed a new estimated silver milestone.",
            targetTab: "combatloot",
          });
        }
      }

      const topDrop = session.highlightedLoot[0];
      if (
        topDrop &&
        topDrop.id !== tracker.topHighlightId &&
        topDrop.estimatedSilver >= 250_000
      ) {
        tracker.topHighlightId = topDrop.id;
        const dropName = isEs ? topDrop.nameEs : topDrop.nameEn;
        addNotification({
          category: "loot",
          dedupeKey: `drop-${topDrop.id}`,
          title: isEs ? "Botín destacado recogido" : "Notable drop picked up",
          body: `${dropName} (~${formatCompactSilver(topDrop.estimatedSilver, config.language)})`,
          targetTab: "combatloot",
        });
      }
    }).then((fn) => {
      unlistenSession = fn;
    });

    return () => {
      active = false;
      unlistenStatus();
      unlistenSession();
    };
  }, [config.language, addNotification]);

  // Check Market Catalog & Marketplace active trade offers once entering the client
  useEffect(() => {
    if (bootstrapping || showProfileGate || !hasVerifiedPlayer) return;
    const isEs = config.language === "es";

    if (!catalogNotifiedRef.current) {
      catalogNotifiedRef.current = true;
      api
        .getMarketCatalogStatus()
        .then((status) => {
          if (status.total_items > 0) {
            addNotification({
              category: "market",
              dedupeKey: `catalog-${status.total_items}`,
              title: isEs ? "Catálogo de mercado listo" : "Market catalog ready",
              body: isEs
                ? `${status.total_items.toLocaleString("es-ES")} objetos indexados para ${serverLabel(activeServer, config.language)}.`
                : `${status.total_items.toLocaleString("en-US")} items indexed for ${serverLabel(activeServer, config.language)}.`,
              targetTab: "market",
            });
          }
        })
        .catch(() => {
          /* outside Tauri */
        });
    }

    const checkKey = `${activeServer}:${activePlayerName ?? ""}`;
    if (marketAlertsCheckedRef.current !== checkKey && activePlayerName) {
      marketAlertsCheckedRef.current = checkKey;
      api
        .listMarketplaceListings(activeServer)
        .then((listings) => {
          const ownLower = activePlayerName.trim().toLowerCase();
          const ownWithComments = listings.filter(
            (l) =>
              l.seller_name.trim().toLowerCase() === ownLower &&
              l.comments.length > 0,
          );
          const totalOffers = ownWithComments.reduce(
            (sum, l) => sum + l.comments.length,
            0,
          );
          if (totalOffers > 0) {
            const latestListing = ownWithComments[0];
            const itemName = isEs
              ? latestListing.item_name_es
              : latestListing.item_name_en;
            addNotification({
              category: "marketplace",
              dedupeKey: `mp-offers-${activeServer}-${totalOffers}`,
              title: isEs
                ? `${totalOffers} ${totalOffers === 1 ? "oferta en Marketplace" : "ofertas en Marketplace"}`
                : `${totalOffers} Marketplace ${totalOffers === 1 ? "offer" : "offers"}`,
              body: isEs
                ? `Tienes mensajes activos en "${itemName}" (${latestListing.city}).`
                : `Active trade whispers on "${itemName}" (${latestListing.city}).`,
              targetTab: "marketplace",
            });
          }
        })
        .catch(() => {
          /* ignore */
        });
    }
  }, [
    bootstrapping,
    showProfileGate,
    hasVerifiedPlayer,
    activeServer,
    activePlayerName,
    config.language,
    addNotification,
  ]);

  // Silently refresh cached player profile once per (server, player_id) if cache is missing or lacks PvE/PvP valuations.
  useEffect(() => {
    if (
      bootstrapping ||
      showProfileGate ||
      !hasVerifiedPlayer ||
      !activePlayerId ||
      !activePlayerName
    ) {
      return;
    }
    const refreshKey = `${activeServer}:${activePlayerId}`;
    if (autoRefreshedKeysRef.current.has(refreshKey)) return;

    const missingPvpValuation = Boolean(
      playerSnapshot &&
        playerSnapshot.combats.length > 0 &&
        playerSnapshot.combats.every(
          (c) =>
            typeof c.estimated_gear_value !== "number" ||
            c.estimated_gear_value === 0,
        ),
    );
    const needsRefresh =
      !playerSnapshot ||
      playerSnapshot.player_id !== activePlayerId ||
      typeof playerSnapshot.pve_fame !== "number" ||
      (playerSnapshot.pve_fame === 0 && playerSnapshot.kill_fame > 0) ||
      missingPvpValuation;
    if (!needsRefresh) return;

    autoRefreshedKeysRef.current.add(refreshKey);
    const server = activeServer;
    const nick = activePlayerName;
    const pid = activePlayerId;

    api
      .syncPlayerProfile(server, nick, pid)
      .then((snap) => {
        setRegionSnapshots((prev) => ({ ...prev, [server]: snap }));
        setSavedProfiles((prev) =>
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
        setConfig((prev) => {
          const nextSessions = { ...(prev.region_sessions ?? {}) };
          const prevSession = nextSessions[server];
          nextSessions[server] = {
            player_name: snap.name,
            player_id: snap.player_id,
            player_main_weapon:
              snap.latest_equipment.MainHand?.Type ??
              prevSession?.player_main_weapon ??
              null,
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

  async function handleSaveConfig(nextConfig: AppConfig) {
    setConfig(nextConfig);
    try {
      const saved = await api.saveAppConfig(nextConfig);
      setConfig(saved);
    } catch (err) {
      if (String(err).trim()) {
        notify(String(err));
      }
    }
  }

  function handleChangeLanguage(lang: Language) {
    void handleSaveConfig({ ...config, language: lang });
  }

  function handleChangeServer(server: AlbionServer) {
    if (server === config.active_server) return;
    const targetSession = (config.region_sessions ?? {})[server] ?? null;
    const nextAvatar = targetSession
      ? resolveCustomPlayerAvatar(config, targetSession.player_name)
      : null;
    const nextConfig: AppConfig = {
      ...config,
      active_server: server,
      player_name: targetSession?.player_name ?? null,
      player_id: targetSession?.player_id ?? null,
      player_main_weapon: targetSession?.player_main_weapon ?? null,
      player_avatar: nextAvatar,
    };
    void handleSaveConfig(nextConfig);

    // If inside the client and switching to a region with no linked character, open Profile Gate
    if (!showProfileGate && !targetSession) {
      setShowProfileGate(true);
    }

    notify(
      config.language === "es"
        ? `Servidor activo: ${serverLabel(server, config.language)}`
        : `Active server: ${serverLabel(server, config.language)}`,
    );
  }

  async function handleUpdatePlayerAvatar(
    playerName: string,
    avatarValue: string | null,
  ) {
    const key = normalizeAvatarKey(playerName);
    if (!key) return;
    const nextAvatars = { ...(config.player_avatars ?? {}) };
    if (avatarValue) {
      nextAvatars[key] = avatarValue;
    } else {
      delete nextAvatars[key];
    }
    const isCurrentActive =
      normalizeAvatarKey(activePlayerName) === key;
    await handleSaveConfig({
      ...config,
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

  async function handleUpdatePlayerAvatarFrame(
    playerName: string,
    frame: AvatarFrameId,
  ) {
    const key = normalizeAvatarKey(playerName);
    if (!key) return;
    saveLocalAvatarFrame(playerName, frame);
    const nextFrames = { ...(config.player_avatar_frames ?? {}) };
    if (frame === "none") {
      delete nextFrames[key];
    } else {
      nextFrames[key] = frame;
    }
    await handleSaveConfig({
      ...config,
      player_avatar_frames: nextFrames,
    });
  }

  async function handleEnterSavedProfile(profile: SavedPlayerProfile) {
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

    setSavedProfiles((prev) =>
      upsertSavedProfile(prev, {
        ...profile,
        lastUsedAtMs: Date.now(),
      }),
    );

    await handleSaveConfig(nextConfig);
    setActiveTab("home");
    setShowProfileGate(false);

    // Trigger silent background sync if snapshot doesn't match this player yet
    const existingSnap = regionSnapshots[profile.server];
    if (!existingSnap || existingSnap.player_id !== profile.playerId) {
      void handleSyncPlayer(
        profile.server,
        profile.playerName,
        profile.playerId,
        { silentErrorToast: true },
      );
    }
  }

  function handleRemoveSavedProfile(profile: SavedPlayerProfile) {
    setSavedProfiles((prev) => removeSavedProfile(prev, profile.key));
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
      setConfig(nextConfig);
      void api.logoutRegion(profile.server).catch(() => {
        /* ignore */
      });
    }
  }

  async function handleSyncPlayer(
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
    options?: { silentErrorToast?: boolean },
  ): Promise<SyncPlayerResult> {
    setSyncingPlayer(true);
    try {
      const snap = await api.syncPlayerProfile(server, nick, playerId);
      setRegionSnapshots((prev) => ({ ...prev, [server]: snap }));
      setSavedProfiles((prev) =>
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
      setConfig((prev) => {
        const nextAvatars = { ...(prev.player_avatars ?? {}) };
        const prevKey = normalizeAvatarKey(prev.player_name);
        if (prevKey && prev.player_avatar && !nextAvatars[prevKey]) {
          nextAvatars[prevKey] = prev.player_avatar;
        }
        const nextKey = normalizeAvatarKey(snap.name);
        const scopedAvatar = nextKey ? (nextAvatars[nextKey] ?? null) : null;

        const nextSessions = { ...(prev.region_sessions ?? {}) };
        const prevRegionSession = nextSessions[server];
        const sameRegionPlayer =
          prevRegionSession?.player_id === snap.player_id;
        const nextWeapon =
          snap.latest_equipment.MainHand?.Type ??
          (sameRegionPlayer
            ? (prevRegionSession?.player_main_weapon ?? null)
            : null);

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
      setShowProfileGate(false);
      setActiveTab((prev) => (showProfileGate ? "home" : prev));
      notify(
        config.language === "es"
          ? `${snap.name} listo.`
          : `${snap.name} ready.`,
      );
      return { ok: true };
    } catch (err) {
      const clean = sanitizeUserMessage(String(err), config.language);
      if (!options?.silentErrorToast && clean) {
        setToast(clean);
      }
      return { ok: false, error: clean };
    } finally {
      setSyncingPlayer(false);
    }
  }

  async function handleVerifyNewWelcomePlayer(
    server: AlbionServer,
    nick: string,
  ): Promise<SyncPlayerResult> {
    return handleSyncPlayer(server, nick, null, { silentErrorToast: true });
  }

  function handleMarkNotificationRead(id: string) {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      saveNotifications(next);
      return next;
    });
  }

  function handleMarkAllNotificationsRead() {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      saveNotifications(next);
      return next;
    });
  }

  function handleClearNotifications() {
    setNotifications([]);
    saveNotifications([]);
  }

  function handleMarketplaceNotify(msg: string) {
    notify(msg);
    const lower = msg.toLowerCase();
    if (
      lower.includes("publicad") ||
      lower.includes("anuncio") ||
      lower.includes("oferta") ||
      lower.includes("offer") ||
      lower.includes("listed") ||
      lower.includes("whisper") ||
      lower.includes("susurro") ||
      lower.includes("copiad")
    ) {
      addNotification({
        category: "marketplace",
        title:
          config.language === "es"
            ? "Actividad en Marketplace"
            : "Marketplace alert",
        body: sanitizeUserMessage(msg, config.language) || msg,
        targetTab: "marketplace",
      });
    }
  }

  function handleMarketNotify(msg: string) {
    notify(msg);
    const lower = msg.toLowerCase();
    if (lower.includes("catálogo") || lower.includes("catalog")) {
      addNotification({
        category: "market",
        title:
          config.language === "es"
            ? "Catálogo actualizado"
            : "Catalog updated",
        body: sanitizeUserMessage(msg, config.language) || msg,
        targetTab: "market",
      });
    }
  }

  const gateVisible = showProfileGate || !hasVerifiedPlayer;

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-[#0B0E14] text-zinc-100">
      {/* Calm Obsidian-Slate Canvas Gradient */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            "radial-gradient(ellipse 80% 42% at 50% 0%, rgba(148, 163, 184, 0.045), transparent 65%), linear-gradient(180deg, #0D1119 0%, #0B0E14 45%, #090C12 100%)",
        }}
      />

      {bootstrapping ? (
        <div className="relative z-10 flex h-full w-full items-center justify-center">
          <div className="animate-pulse">
            <PandoraShieldMark size={56} />
          </div>
        </div>
      ) : gateVisible ? (
        <WelcomeGate
          language={config.language}
          config={config}
          activeServer={activeServer}
          savedProfiles={savedProfiles}
          verifying={syncingPlayer}
          onOpenServerSelector={() => setServerModalOpen(true)}
          onEnterSavedProfile={handleEnterSavedProfile}
          onVerifyNewPlayer={handleVerifyNewWelcomePlayer}
          onRemoveSavedProfile={handleRemoveSavedProfile}
        />
      ) : (
        <>
          <TopNav
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            language={config.language}
            activeServer={activeServer}
            serverStatuses={serverStatuses}
            config={config}
            playerSnapshot={playerSnapshot}
            listenerState={listenerState}
            notifications={notifications}
            onMarkNotificationRead={handleMarkNotificationRead}
            onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
            onClearNotifications={handleClearNotifications}
            onOpenServerSelector={() => setServerModalOpen(true)}
            onOpenAvatarPicker={() => setAvatarPickerOpen(true)}
            onSwitchAccount={() => setShowProfileGate(true)}
          />

          <main className="relative z-10 flex flex-1 flex-col overflow-y-auto">
            <div className="mx-auto w-full max-w-[1380px] flex-1 px-4 pt-5 pb-6 lg:px-8">
              {activeTab === "home" && (
                <HomeView
                  language={config.language}
                  config={config}
                  activeServer={activeServer}
                  playerSnapshot={playerSnapshot}
                  syncingPlayer={syncingPlayer}
                  onSyncPlayer={handleSyncPlayer}
                  onOpenAvatarPicker={() => setAvatarPickerOpen(true)}
                  onNotify={notify}
                />
              )}
              {activeTab === "combatloot" && (
                <CombatLootView
                  language={config.language}
                  activeProfile={activeProfile}
                  playerSnapshot={playerSnapshot}
                  onOpenSettings={() => setActiveTab("settings")}
                  onNotify={notify}
                />
              )}
              {activeTab === "market" && (
                <MarketView
                  language={config.language}
                  server={activeServer}
                  onNotify={handleMarketNotify}
                />
              )}
              {activeTab === "marketplace" && (
                <MarketplaceBoard
                  language={config.language}
                  server={activeServer}
                  playerName={playerSnapshot?.name ?? activePlayerName ?? null}
                  onNotify={handleMarketplaceNotify}
                />
              )}
              {activeTab === "mobileqr" && (
                <MobileQrView language={config.language} onNotify={notify} />
              )}
              {activeTab === "settings" && (
                <SettingsView
                  config={config}
                  playerSnapshot={playerSnapshot}
                  onChangeLanguage={handleChangeLanguage}
                  onSaveConfig={handleSaveConfig}
                  onNotify={handleMarketNotify}
                />
              )}
            </div>

            {activeTab === "home" && (
              <AppFooter
                language={config.language}
                onChangeLanguage={handleChangeLanguage}
                onOpenSettings={() => setActiveTab("settings")}
              />
            )}
          </main>
        </>
      )}

      {/* Slanted Server Selector Overlay (available in both Gate and Client) */}
      <ServerSelectorModal
        open={serverModalOpen}
        language={config.language}
        activeServer={activeServer}
        serverStatuses={serverStatuses}
        regionSessions={regionSessions}
        onSelectServer={handleChangeServer}
        onClose={() => setServerModalOpen(false)}
      />

      {/* Global Avatar Picker Modal for Active Player */}
      {activePlayerName && (
        <AvatarPickerModal
          open={avatarPickerOpen}
          language={config.language}
          playerName={activePlayerName}
          currentAvatar={resolvePlayerAvatar(config, activePlayerName)}
          currentFrame={resolvePlayerAvatarFrame(config, activePlayerName)}
          hasCustomSelection={Boolean(
            resolveCustomPlayerAvatar(config, activePlayerName),
          )}
          onSelectAvatar={(val) =>
            handleUpdatePlayerAvatar(activePlayerName, val)
          }
          onSelectFrame={(frame) =>
            handleUpdatePlayerAvatarFrame(activePlayerName, frame)
          }
          onClose={() => setAvatarPickerOpen(false)}
        />
      )}

      {toast && (
        <div className="wl-animate-toast fixed right-6 bottom-6 z-50 rounded-lg border border-white/[0.12] bg-[#181F2C]/96 px-4 py-2.5 text-[13px] font-medium text-zinc-100 shadow-[0_14px_34px_rgba(0,0,0,0.65)]">
          {toast}
        </div>
      )}
    </div>
  );
}

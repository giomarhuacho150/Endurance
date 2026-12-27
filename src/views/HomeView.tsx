import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AtSign,
  ChevronDown,
  ChevronUp,
  Coins,
  ExternalLink,
  Image as ImageIcon,
  MessageCircle,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  Swords,
  Trophy,
  Tv,
  Users,
  X,
} from "lucide-react";
import type { SyncPlayerResult } from "../App";
import { AlbionItemIcon } from "../components/AlbionItemIcon";
import { PlayerAvatar } from "../components/PlayerAvatar";
import { ProfileBannerEditorModal } from "../components/ProfileBannerEditorModal";
import { InlineEmptyState } from "../components/ui";
import { resolvePlayerAvatar, resolvePlayerAvatarFrame } from "../lib/avatar";
import {
  formatCompactFame,
  formatCompactSilver,
  formatHumanTimestamp,
  formatSilver,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import {
  loadPlayerShowcase,
  resolveBannerUrl,
  savePlayerShowcase,
  type PlayerShowcasePrefs,
} from "../lib/profileShowcase";
import { api, copyToClipboard } from "../lib/tauri";
import {
  computeTopWeapons,
  fallbackShortWeaponName,
  shortenWeaponName,
  weaponFamilyKey,
} from "../lib/weapons";
import type {
  AlbionNewsItem,
  AlbionServer,
  AppConfig,
  EquipmentSlot,
  KillboardEquipment,
  Language,
  PlayerCombatEntry,
  PlayerProfileSnapshot,
} from "../types/pandora";

interface HomeViewProps {
  language: Language;
  config: AppConfig;
  activeServer: AlbionServer;
  playerSnapshot: PlayerProfileSnapshot | null;
  syncingPlayer: boolean;
  onSyncPlayer: (
    server: AlbionServer,
    nick: string,
    playerId?: string | null,
    options?: { silentErrorToast?: boolean },
  ) => Promise<SyncPlayerResult>;
  onOpenAvatarPicker: () => void;
  onNotify: (msg: string) => void;
}

const INITIAL_PVP_VISIBLE = 10;
const PVP_PAGE_STEP = 10;

const BROWSER_FALLBACK_NEWS: readonly AlbionNewsItem[] = [
  {
    id: "fallback-albion-news",
    title: "Albion Online · Portal Oficial de Noticias",
    url: "https://albiononline.com/news",
    published_at_utc: "",
    summary:
      "Últimos anuncios, eventos de temporada y desafíos mensuales oficiales.",
    image_url: null,
    category: "Oficial",
    source: "albiononline.com",
  },
  {
    id: "fallback-albion-changelog",
    title: "Notas de Parche y Balance de Combate",
    url: "https://albiononline.com/changelog",
    published_at_utc: "",
    summary:
      "Cambios recientes de armas, armaduras, economía y ajustes por servidor.",
    image_url: null,
    category: "Parches",
    source: "albiononline.com",
  },
  {
    id: "fallback-albion-seasons",
    title: "Temporadas de Gremios e Invasiones",
    url: "https://albiononline.com/news",
    published_at_utc: "",
    summary:
      "Calendario de días de invasión, castillos, territorios y clasificaciones.",
    image_url: null,
    category: "Temporada",
    source: "albiononline.com",
  },
  {
    id: "fallback-albion-wiki",
    title: "Wiki Oficial y Guías de Albion Online",
    url: "https://wiki.albiononline.com",
    published_at_utc: "",
    summary:
      "Referencia comunitaria de builds, mazmorras avalonianas y caminos de Avalon.",
    image_url: null,
    category: "Comunidad",
    source: "wiki.albiononline.com",
  },
];

const GEAR_SLOTS: {
  key: keyof KillboardEquipment;
  labelEs: string;
  labelEn: string;
}[] = [
  { key: "MainHand", labelEs: "Arma", labelEn: "Weapon" },
  { key: "OffHand", labelEs: "Secundaria", labelEn: "Off-hand" },
  { key: "Head", labelEs: "Casco", labelEn: "Head" },
  { key: "Armor", labelEs: "Pecho", labelEn: "Armor" },
  { key: "Shoes", labelEs: "Botas", labelEn: "Shoes" },
  { key: "Cape", labelEs: "Capa", labelEn: "Cape" },
  { key: "Mount", labelEs: "Montura", labelEn: "Mount" },
];

const INLINE_SLOTS: (keyof KillboardEquipment)[] = [
  "MainHand",
  "OffHand",
  "Head",
  "Armor",
  "Shoes",
  "Cape",
];

function extractSlots(
  equipment: KillboardEquipment | undefined,
  keys: (keyof KillboardEquipment)[],
): EquipmentSlot[] {
  if (!equipment) return [];
  return keys
    .map((k) => equipment[k])
    .filter((s): s is EquipmentSlot => Boolean(s && s.Type));
}

function friendlyWeaponLabel(
  weaponId: string | null | undefined,
  lang: Language,
): string {
  if (!weaponId) return lang === "es" ? "Sin arma" : "No weapon";
  return fallbackShortWeaponName(weaponFamilyKey(weaponId), lang);
}

function EquipmentStrip({
  title,
  equipment,
  itemPower,
  language,
}: {
  title: string;
  equipment: KillboardEquipment | undefined;
  itemPower: number;
  language: Language;
}) {
  const isEs = language === "es";
  const presentSlots = GEAR_SLOTS.filter((slot) =>
    Boolean(equipment?.[slot.key]?.Type),
  );

  return (
    <div className="space-y-2.5 px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-zinc-300">
          {title}
        </span>
        {itemPower > 0 && (
          <span className="tabular-nums text-[12px] font-semibold text-zinc-200">
            {formatSilver(itemPower, language)} IP
          </span>
        )}
      </div>
      {presentSlots.length === 0 ? (
        <div className="text-[12.5px] text-zinc-500">
          {isEs ? "Sin equipo registrado" : "No equipment recorded"}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {presentSlots.map(({ key, labelEs, labelEn }) => {
            const slot = equipment![key]!;
            const label = isEs ? labelEs : labelEn;
            return (
              <div
                key={`${key}-${slot.Type}`}
                title={label}
                className="flex flex-col items-center gap-1"
              >
                <AlbionItemIcon
                  itemId={slot.Type}
                  quality={slot.Quality || 1}
                  size={34}
                  alt={label}
                />
                <span className="text-[10.5px] text-zinc-500">{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function isRealRemoteImageUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function NewsRow({
  item,
  language,
}: {
  item: AlbionNewsItem;
  language: Language;
}) {
  const remoteImage = isRealRemoteImageUrl(item.image_url);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [remoteImage]);

  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;

  const showThumbnail = Boolean(remoteImage && !imgFailed);

  return (
    <button
      type="button"
      onClick={() => void api.openExternalUrl(item.url)}
      className="group flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
    >
      {showThumbnail && remoteImage && (
        <div className="h-[44px] w-[74px] shrink-0 overflow-hidden rounded-md border border-white/[0.08] bg-[#0B0E14]">
          <img
            src={remoteImage}
            alt={item.title}
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-105"
          />
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-[13px] font-medium leading-snug text-zinc-200 transition-colors group-hover:text-white">
          {item.title}
        </div>
        <div
          title={dateInfo?.exactUtc}
          className="tabular-nums mt-0.5 truncate text-[11.5px] text-zinc-500"
        >
          {dateInfo && dateInfo.label !== "—" ? dateInfo.label : item.source}
        </div>
      </div>

      <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zinc-600 opacity-0 transition-opacity group-hover:text-zinc-300 group-hover:opacity-100" />
    </button>
  );
}

export function HomeView({
  language,
  config,
  activeServer,
  playerSnapshot,
  syncingPlayer,
  onSyncPlayer,
  onOpenAvatarPicker,
  onNotify,
}: HomeViewProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const displayName = playerSnapshot?.name ?? config.player_name ?? "";

  // Profile banner & optional contact links
  const [showcase, setShowcase] = useState<PlayerShowcasePrefs>(() =>
    loadPlayerShowcase(displayName),
  );
  const [bannerEditorOpen, setBannerEditorOpen] = useState(false);

  // Inline Character Switch
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [nickInput, setNickInput] = useState(displayName);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Official Albion News
  const [newsItems, setNewsItems] = useState<AlbionNewsItem[]>([]);
  const [loadingNews, setLoadingNews] = useState(true);

  // PvP history filters, pagination & row expansion
  const [pvpFilter, setPvpFilter] = useState<"all" | "kill" | "death">("all");
  const [pvpQuery, setPvpQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(INITIAL_PVP_VISIBLE);
  const [expandedCombatId, setExpandedCombatId] = useState<number | null>(null);

  // Catalog-resolved short weapon names
  const [resolvedWeaponNames, setResolvedWeaponNames] = useState<
    Record<string, { es: string; en: string }>
  >({});

  useEffect(() => {
    setNickInput(displayName);
    setSwitchError(null);
    setSyncError(null);
    setEditingIdentity(false);
    setVisibleCount(INITIAL_PVP_VISIBLE);
    setExpandedCombatId(null);
    setShowcase(loadPlayerShowcase(displayName));
  }, [displayName, activeServer]);

  useEffect(() => {
    setVisibleCount(INITIAL_PVP_VISIBLE);
  }, [pvpFilter, pvpQuery]);

  const loadAlbionNews = useCallback(
    async (forceRefresh = false) => {
      setLoadingNews(true);
      try {
        const resp = await api.fetchAlbionNews(language, forceRefresh, 4);
        setNewsItems(resp.items);
      } catch {
        setNewsItems([...BROWSER_FALLBACK_NEWS]);
      } finally {
        setLoadingNews(false);
      }
    },
    [language],
  );

  useEffect(() => {
    void loadAlbionNews(false);
  }, [loadAlbionNews]);

  const combats = useMemo(
    () => playerSnapshot?.combats ?? [],
    [playerSnapshot],
  );

  const topWeapons = useMemo(() => computeTopWeapons(combats, 4), [combats]);

  useEffect(() => {
    if (topWeapons.length === 0) return;
    let active = true;
    const unresolved = topWeapons.filter(
      (w) => !resolvedWeaponNames[w.baseItemId],
    );
    if (unresolved.length === 0) return;

    Promise.all(
      unresolved.map(async (w) => {
        try {
          const matches = await api.searchMarketCatalog(w.baseItemId, null, 3);
          const hit =
            matches.find(
              (m) => m.item_id.toUpperCase() === w.baseItemId.toUpperCase(),
            ) ?? matches[0];
          if (hit) {
            return [
              w.baseItemId,
              {
                es: shortenWeaponName(hit.name_es, "es"),
                en: shortenWeaponName(hit.name_en, "en"),
              },
            ] as const;
          }
        } catch {
          /* ignore outside Tauri */
        }
        return null;
      }),
    ).then((pairs) => {
      if (!active) return;
      const updates: Record<string, { es: string; en: string }> = {};
      for (const pair of pairs) {
        if (pair) updates[pair[0]] = pair[1];
      }
      if (Object.keys(updates).length > 0) {
        setResolvedWeaponNames((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      active = false;
    };
  }, [topWeapons, resolvedWeaponNames]);

  const filteredCombats = useMemo(() => {
    const q = pvpQuery.trim().toLowerCase();
    return combats.filter((c) => {
      if (pvpFilter !== "all" && c.outcome !== pvpFilter) return false;
      if (q) {
        const matchName = c.opponent_name.toLowerCase().includes(q);
        const matchGuild = c.opponent_guild.toLowerCase().includes(q);
        const matchAlliance = c.opponent_alliance.toLowerCase().includes(q);
        if (!matchName && !matchGuild && !matchAlliance) return false;
      }
      return true;
    });
  }, [combats, pvpFilter, pvpQuery]);

  const displayedCombats = useMemo(
    () => filteredCombats.slice(0, visibleCount),
    [filteredCombats, visibleCount],
  );

  const remainingCombats = Math.max(
    0,
    filteredCombats.length - displayedCombats.length,
  );

  function handleSaveShowcase(next: PlayerShowcasePrefs) {
    setShowcase(next);
    const saved = savePlayerShowcase(displayName, next);
    if (!saved) {
      onNotify(
        isEs
          ? "La portada era demasiado grande para el almacenamiento local."
          : "Banner was too large for local storage.",
      );
      return;
    }
    onNotify(isEs ? "Portada actualizada." : "Profile banner updated.");
  }

  async function handleSubmitIdentity(e: React.FormEvent) {
    e.preventDefault();
    const clean = nickInput.trim();
    if (!clean) return;
    setSwitchError(null);

    const sameIdentity =
      playerSnapshot &&
      playerSnapshot.server === activeServer &&
      playerSnapshot.name.toLowerCase() === clean.toLowerCase();

    const res = await onSyncPlayer(
      activeServer,
      clean,
      sameIdentity ? playerSnapshot.player_id : null,
      { silentErrorToast: true },
    );

    if (res.ok) {
      setEditingIdentity(false);
      setSwitchError(null);
      setSyncError(null);
    } else {
      setSwitchError(
        res.error ||
          (isEs
            ? `No encontramos ese personaje en ${serverLabel(activeServer, language)}.`
            : `We couldn't find that character on ${serverLabel(activeServer, language)}.`),
      );
    }
  }

  async function handleQuickRefresh() {
    setSyncError(null);
    const targetServer = playerSnapshot?.server ?? activeServer;
    const targetName = playerSnapshot?.name ?? displayName;
    const targetId = playerSnapshot?.player_id ?? config.player_id ?? null;
    if (!targetName) return;

    const res = await onSyncPlayer(targetServer, targetName, targetId, {
      silentErrorToast: true,
    });
    if (!res.ok) {
      setSyncError(
        res.error ||
          (isEs
            ? "No se pudo actualizar el perfil desde Albion."
            : "Could not refresh profile from Albion."),
      );
    }
  }

  async function handleCopyDiscord() {
    if (!showcase.discord) return;
    if (await copyToClipboard(showcase.discord)) {
      onNotify(isEs ? "Discord copiado." : "Discord copied.");
    }
  }

  function handleOpenTwitch() {
    if (!showcase.twitch) return;
    const clean = showcase.twitch.trim();
    const url = /^https?:\/\//i.test(clean)
      ? clean
      : `https://twitch.tv/${clean.replace(/^@/, "")}`;
    void api.openExternalUrl(url);
  }

  async function handleSocialAction() {
    if (!showcase.social) return;
    const clean = showcase.social.trim();
    if (/^https?:\/\//i.test(clean)) {
      void api.openExternalUrl(clean);
      return;
    }
    if (await copyToClipboard(clean)) {
      onNotify(t.copied);
    }
  }

  // Verified Albion profile metrics
  const killFame = playerSnapshot?.kill_fame ?? 0;
  const pveFame = playerSnapshot?.pve_fame ?? 0;
  const fameRatio = playerSnapshot?.fame_ratio ?? 0;

  const guildName = playerSnapshot?.guild_name ?? null;
  const allianceName = playerSnapshot?.alliance_name ?? null;
  const guildFullDisplay = guildName
    ? allianceName
      ? `[${allianceName}] ${guildName}`
      : guildName
    : t.homeNoGuild;

  const recentKills = playerSnapshot?.recent_kills ?? 0;
  const recentDeaths = playerSnapshot?.recent_deaths ?? 0;
  const recentTotal = recentKills + recentDeaths;
  const kdValue =
    recentTotal === 0
      ? "—"
      : recentDeaths === 0
        ? `${recentKills}.00`
        : (recentKills / recentDeaths).toFixed(2);

  const maxWeaponUses = topWeapons[0]?.uses ?? 1;
  const avatarSrc = resolvePlayerAvatar(config, displayName);
  const avatarFrame = resolvePlayerAvatarFrame(config, displayName);
  const bannerUrl = resolveBannerUrl(showcase);
  const hasContactLinks = Boolean(
    showcase.discord || showcase.twitch || showcase.social,
  );

  return (
    <div className="space-y-4">
      {/* ====================================================================
          COMPACT HERO PROFILE BANNER (~156px tall, inline 4 core stats)
         ==================================================================== */}
      <section className="wl-animate-card relative flex min-h-[154px] items-center overflow-hidden rounded-lg border border-white/[0.08] bg-[#121721]">
        <img
          src={bannerUrl}
          alt=""
          draggable={false}
          className="absolute inset-0 h-full w-full object-cover object-center"
        />

        {/* Clean neutral obsidian dark vignette (zero muddy yellow wash) */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(92deg, rgba(11,14,20,0.92) 0%, rgba(11,14,20,0.72) 45%, rgba(11,14,20,0.84) 100%)",
          }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(11,14,20,0.35) 0%, rgba(11,14,20,0.2) 45%, rgba(11,14,20,0.88) 100%)",
          }}
        />

        {/* Main Hero Row: Identity Left + Ghost Actions & Inline 4 Stats Right */}
        <div className="relative z-10 flex w-full flex-col justify-between gap-4 px-5 py-4 lg:flex-row lg:items-center lg:px-6">
          {/* Left: Clickable Avatar + Bold Name + [ALLY] GUILD */}
          <div className="flex min-w-0 items-center gap-4">
            <button
              type="button"
              onClick={onOpenAvatarPicker}
              title={isEs ? "Elegir avatar y marco" : "Choose avatar & frame"}
              className="group relative h-[84px] w-[84px] shrink-0 rounded-full bg-transparent transition-transform duration-200 hover:scale-[1.04] focus:outline-none sm:h-[92px] sm:w-[92px]"
            >
              <PlayerAvatar
                src={avatarSrc}
                playerName={displayName}
                frame={avatarFrame}
                className="h-full w-full"
              />
              <div className="absolute inset-1 flex items-center justify-center rounded-full bg-[#0B0E14]/65 opacity-0 transition-opacity group-hover:opacity-100">
                <ImageIcon className="h-5 w-5 text-zinc-100" />
              </div>
            </button>

            <div className="min-w-0 space-y-1.5">
              {editingIdentity ? (
                <div className="space-y-1.5">
                  <form
                    onSubmit={(e) => void handleSubmitIdentity(e)}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <input
                      value={nickInput}
                      onChange={(e) => {
                        setNickInput(e.target.value);
                        if (switchError) setSwitchError(null);
                      }}
                      placeholder={t.homeNickPlaceholder}
                      autoFocus
                      spellCheck={false}
                      className="wl-input w-48 rounded-md px-2.5 py-1.5 text-[13.5px] font-medium"
                    />
                    <button
                      type="submit"
                      disabled={syncingPlayer || !nickInput.trim()}
                      className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
                      />
                      <span>{t.homeStartBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingIdentity(false);
                        setSwitchError(null);
                        setNickInput(displayName);
                      }}
                      className="wl-btn-secondary rounded-md p-1.5"
                      aria-label={isEs ? "Cancelar" : "Cancel"}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                  {switchError && (
                    <div className="flex items-center gap-1.5 text-[12px] text-rose-300">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                      <span>{switchError}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <h1 className="truncate text-[24px] font-bold leading-tight tracking-tight text-white sm:text-[26px]">
                    {displayName}
                  </h1>
                  <button
                    type="button"
                    onClick={() => {
                      setNickInput(displayName);
                      setSwitchError(null);
                      setEditingIdentity(true);
                    }}
                    title={t.homeChangePlayer}
                    className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-zinc-300">
                <span className="inline-flex max-w-full items-center gap-1.5 font-medium">
                  <Shield className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="truncate">{guildFullDisplay}</span>
                </span>

                {playerSnapshot && playerSnapshot.latest_item_power > 0 && (
                  <span className="tabular-nums text-[12.5px] font-medium text-zinc-400">
                    {formatSilver(playerSnapshot.latest_item_power, language)}{" "}
                    IP
                  </span>
                )}
              </div>

              {hasContactLinks && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11.5px] text-zinc-400">
                  {showcase.discord && (
                    <button
                      type="button"
                      onClick={() => void handleCopyDiscord()}
                      title={isEs ? "Copiar Discord" : "Copy Discord"}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#0B0E14]/60 px-2 py-0.5 text-zinc-300 transition-colors hover:border-white/[0.18] hover:text-white"
                    >
                      <MessageCircle className="h-3 w-3 text-zinc-400" />
                      <span>{showcase.discord}</span>
                    </button>
                  )}
                  {showcase.twitch && (
                    <button
                      type="button"
                      onClick={handleOpenTwitch}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#0B0E14]/60 px-2 py-0.5 text-zinc-300 transition-colors hover:border-white/[0.18] hover:text-white"
                    >
                      <Tv className="h-3 w-3 text-zinc-400" />
                      <span>{showcase.twitch}</span>
                    </button>
                  )}
                  {showcase.social && (
                    <button
                      type="button"
                      onClick={() => void handleSocialAction()}
                      className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-[#0B0E14]/60 px-2 py-0.5 text-zinc-300 transition-colors hover:border-white/[0.18] hover:text-white"
                    >
                      <AtSign className="h-3 w-3 text-zinc-400" />
                      <span>{showcase.social}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right: Subtle Ghost Actions + 4 Core Stats Inline inside Banner */}
          <div className="flex shrink-0 flex-col items-start gap-2.5 lg:items-end">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setBannerEditorOpen(true)}
                title={isEs ? "Editar portada" : "Edit banner"}
                aria-label={isEs ? "Editar portada" : "Edit banner"}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0B0E14]/60 px-2.5 text-[12px] font-medium text-zinc-300 backdrop-blur-sm transition-colors hover:border-white/[0.18] hover:bg-[#181F2C]/90 hover:text-white"
              >
                <ImageIcon className="h-3.5 w-3.5" />
                <span>{isEs ? "Editar portada" : "Edit banner"}</span>
              </button>

              <button
                type="button"
                disabled={syncingPlayer}
                onClick={() => void handleQuickRefresh()}
                title={t.homeSyncBtn}
                aria-label={t.homeSyncBtn}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-[#0B0E14]/60 text-zinc-300 backdrop-blur-sm transition-colors hover:border-white/[0.18] hover:bg-[#181F2C]/90 hover:text-white disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            <div className="grid grid-cols-4 divide-x divide-white/[0.08] rounded-lg border border-white/[0.08] bg-[#0B0E14]/65 backdrop-blur-sm">
              <div
                title={formatSilver(killFame, language)}
                className="px-3.5 py-2 sm:px-4"
              >
                <div className="text-[11px] font-medium text-zinc-400">
                  {t.homePvpFame}
                </div>
                <div className="tabular-nums mt-0.5 text-[18px] font-bold leading-tight text-white sm:text-[19px]">
                  {formatCompactFame(killFame)}
                </div>
              </div>

              <div
                title={formatSilver(pveFame, language)}
                className="px-3.5 py-2 sm:px-4"
              >
                <div className="text-[11px] font-medium text-zinc-400">
                  {t.homePveFame}
                </div>
                <div className="tabular-nums mt-0.5 text-[18px] font-bold leading-tight text-white sm:text-[19px]">
                  {formatCompactFame(pveFame)}
                </div>
              </div>

              <div
                title={`${recentKills}K / ${recentDeaths}D`}
                className="px-3.5 py-2 sm:px-4"
              >
                <div className="text-[11px] font-medium text-zinc-400">
                  K/D
                </div>
                <div className="tabular-nums mt-0.5 text-[18px] font-bold leading-tight text-white sm:text-[19px]">
                  {kdValue}
                </div>
              </div>

              <div className="px-3.5 py-2 sm:px-4">
                <div className="text-[11px] font-medium text-zinc-400">
                  {isEs ? "Ratio" : "Ratio"}
                </div>
                <div className="tabular-nums mt-0.5 text-[18px] font-bold leading-tight text-white sm:text-[19px]">
                  {fameRatio.toFixed(2)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {syncError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-4 py-2.5 text-[13px] text-rose-300"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{syncError}</span>
          </div>
          <button
            type="button"
            disabled={syncingPlayer}
            onClick={() => void handleQuickRefresh()}
            className="wl-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1 text-[12px]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncingPlayer ? "animate-spin" : ""}`}
            />
            <span>{isEs ? "Reintentar" : "Retry"}</span>
          </button>
        </div>
      )}

      {/* ====================================================================
          2-COLUMN DESKTOP LAYOUT ABOVE THE FOLD (~66% PvP History | ~34% Side)
         ==================================================================== */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
        {/* LEFT MAIN COLUMN (~66%): Historial PvP immediately visible */}
        <section className="wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#121721] lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3 sm:px-5">
            <h2 className="text-[15px] font-semibold tracking-tight text-zinc-100">
              {t.navPvpHistory}
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-[#0B0E14] p-0.5">
                {(
                  [
                    ["all", `${t.combatsAll} (${combats.length})`],
                    ["kill", `${t.combatsKills} (${recentKills})`],
                    ["death", `${t.combatsDeaths} (${recentDeaths})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPvpFilter(key)}
                    className={`tabular-nums rounded px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      pvpFilter === key
                        ? key === "kill"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : key === "death"
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-zinc-100 font-semibold text-zinc-950"
                        : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-48 sm:w-52">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
                <input
                  value={pvpQuery}
                  onChange={(e) => setPvpQuery(e.target.value)}
                  placeholder={
                    isEs
                      ? "Rival, gremio o alianza..."
                      : "Opponent, guild or alliance..."
                  }
                  className="wl-input w-full rounded-md py-1.5 pr-2.5 pl-8 text-[12.5px]"
                />
              </div>
            </div>
          </div>

          {filteredCombats.length === 0 ? (
            <InlineEmptyState
              message={
                combats.length === 0
                  ? isEs
                    ? "Sin combates registrados."
                    : "No combats recorded."
                  : isEs
                    ? "Sin resultados para este filtro."
                    : "No matches for this filter."
              }
              action={
                combats.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPvpFilter("all");
                      setPvpQuery("");
                    }}
                    className="wl-btn-secondary rounded-md px-3 py-1 text-[12px]"
                  >
                    {isEs ? "Limpiar filtro" : "Clear filter"}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="divide-y divide-white/[0.06]">
                {displayedCombats.map((combat: PlayerCombatEntry) => {
                  const isKill = combat.outcome === "kill";
                  const isExpanded = expandedCombatId === combat.event_id;
                  const estGear = Math.max(0, combat.estimated_gear_value ?? 0);

                  const previewEquipment =
                    isKill &&
                    extractSlots(combat.opponent_equipment, INLINE_SLOTS)
                      .length > 0
                      ? combat.opponent_equipment
                      : combat.player_equipment;
                  const inlineGear = extractSlots(
                    previewEquipment,
                    INLINE_SLOTS,
                  );

                  const guildAllianceText = combat.opponent_guild
                    ? combat.opponent_alliance
                      ? `[${combat.opponent_alliance}] ${combat.opponent_guild}`
                      : combat.opponent_guild
                    : combat.opponent_alliance
                      ? `[${combat.opponent_alliance}]`
                      : null;

                  const playerWeaponName = friendlyWeaponLabel(
                    combat.player_weapon,
                    language,
                  );
                  const combatTime = formatHumanTimestamp(
                    combat.timestamp,
                    language,
                  );

                  return (
                    <div key={combat.event_id}>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCombatId(
                            isExpanded ? null : combat.event_id,
                          )
                        }
                        className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.03] sm:px-5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <div className="shrink-0">
                            <AlbionItemIcon
                              itemId={combat.player_weapon ?? ""}
                              quality={combat.player_weapon_quality}
                              size={36}
                              alt={playerWeaponName}
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                                  isKill
                                    ? "border-emerald-400/25 bg-emerald-500/12 text-emerald-300"
                                    : "border-rose-400/25 bg-rose-500/12 text-rose-300"
                                }`}
                              >
                                {isKill
                                  ? isEs
                                    ? "Baja"
                                    : "Kill"
                                  : isEs
                                    ? "Muerte"
                                    : "Death"}
                              </span>
                              <span className="truncate text-[13.5px] font-semibold text-zinc-100">
                                {combat.opponent_name}
                              </span>
                              {guildAllianceText && (
                                <span className="truncate text-[12px] text-zinc-400">
                                  {guildAllianceText}
                                </span>
                              )}
                              {combat.participants_count === 1 && (
                                <span className="rounded border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-zinc-300">
                                  1v1
                                </span>
                              )}
                            </div>

                            <div className="tabular-nums mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-500">
                              <span title={combatTime.exactUtc}>
                                {combatTime.label}
                              </span>
                              <span>·</span>
                              <span className="inline-flex items-center gap-1">
                                <Users className="h-3 w-3" />
                                {combat.participants_count}
                              </span>
                              <span>·</span>
                              <span>
                                <strong className="font-medium text-zinc-300">
                                  {combat.player_item_power}
                                </strong>{" "}
                                vs {combat.opponent_item_power} IP
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Inline Gear Strip + Estimated Silver Value + Fame */}
                        <div className="flex items-center gap-3">
                          {inlineGear.length > 0 && (
                            <div className="hidden items-center gap-1 xl:flex">
                              {inlineGear.map((slot, idx) => (
                                <AlbionItemIcon
                                  key={`${combat.event_id}-${idx}-${slot.Type}`}
                                  itemId={slot.Type}
                                  quality={slot.Quality || 1}
                                  size={24}
                                  alt={isEs ? "Equipo" : "Gear"}
                                />
                              ))}
                            </div>
                          )}

                          <div
                            title={
                              estGear > 0
                                ? `${formatSilver(estGear, language)} silver`
                                : undefined
                            }
                            className="tabular-nums w-20 text-right"
                          >
                            <div className="inline-flex items-center justify-end gap-1 text-[12.5px] font-semibold text-amber-300">
                              <Coins className="h-3 w-3 shrink-0 text-amber-300/80" />
                              <span>
                                {estGear > 0
                                  ? `~${formatCompactSilver(estGear, language)}`
                                  : "—"}
                              </span>
                            </div>
                          </div>

                          <div className="tabular-nums w-16 text-right">
                            <div
                              className={`text-[13px] font-semibold ${
                                isKill ? "text-emerald-400" : "text-rose-400"
                              }`}
                            >
                              {isKill ? "+" : "-"}
                              {formatCompactFame(combat.fame)}
                            </div>
                          </div>

                          <span className="text-zinc-500">
                            {isExpanded ? (
                              <ChevronUp className="h-4 w-4" />
                            ) : (
                              <ChevronDown className="h-4 w-4" />
                            )}
                          </span>
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="grid grid-cols-1 divide-y divide-white/[0.06] border-t border-white/[0.06] bg-[#0E131C] md:grid-cols-2 md:divide-y-0 md:divide-x">
                          <EquipmentStrip
                            title={
                              isEs
                                ? `Tu equipo (${displayName})`
                                : `Your gear (${displayName})`
                            }
                            equipment={combat.player_equipment}
                            itemPower={combat.player_item_power}
                            language={language}
                          />
                          <EquipmentStrip
                            title={
                              isEs
                                ? `Equipo rival (${combat.opponent_name})`
                                : `Opponent gear (${combat.opponent_name})`
                            }
                            equipment={combat.opponent_equipment}
                            itemPower={combat.opponent_item_power}
                            language={language}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {remainingCombats > 0 && (
                <div className="border-t border-white/[0.08] px-4 py-3 text-center">
                  <button
                    type="button"
                    onClick={() =>
                      setVisibleCount((prev) => prev + PVP_PAGE_STEP)
                    }
                    className="wl-btn-secondary inline-flex items-center gap-2 rounded-md px-4 py-1.5 text-[12.5px]"
                  >
                    <span>{isEs ? "Cargar más" : "Load more"}</span>
                    <span className="tabular-nums text-zinc-400">
                      ({remainingCombats})
                    </span>
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        {/* RIGHT COLUMN (~34%): Armas más usadas + Noticias de Albion */}
        <div className="space-y-4 lg:col-span-4">
          {/* Compact Armas más usadas */}
          <section className="wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#121721]">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
              <h2 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                {t.homeTopWeaponsTitle}
              </h2>
            </div>

            {topWeapons.length === 0 ? (
              <InlineEmptyState
                message={isEs ? "Sin combates recientes." : "No recent combats."}
              />
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {topWeapons.map((weapon, idx) => {
                  const resolved = resolvedWeaponNames[weapon.baseItemId];
                  const shortName = resolved
                    ? resolved[language]
                    : fallbackShortWeaponName(weapon.familyKey, language);
                  const usagePct = Math.max(
                    14,
                    Math.round((weapon.uses / maxWeaponUses) * 100),
                  );
                  const winPositive = weapon.winRate >= 50;

                  return (
                    <div
                      key={weapon.familyKey}
                      className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.025]"
                    >
                      <span
                        className={`tabular-nums w-4 shrink-0 text-center text-[12px] font-semibold ${
                          idx === 0 ? "text-zinc-100" : "text-zinc-500"
                        }`}
                      >
                        {idx + 1}
                      </span>

                      <AlbionItemIcon
                        itemId={weapon.sampleItemId}
                        quality={weapon.quality}
                        size={34}
                        alt={shortName}
                      />

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-medium text-zinc-100">
                            {shortName}
                          </span>

                          <div className="tabular-nums flex shrink-0 items-center gap-2.5 text-[11.5px] font-semibold">
                            <span className="inline-flex items-center gap-1 text-zinc-400">
                              <Swords className="h-3 w-3 text-zinc-500" />
                              {weapon.uses}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 ${
                                winPositive
                                  ? "text-emerald-400"
                                  : "text-rose-400"
                              }`}
                            >
                              <Trophy className="h-3 w-3" />
                              {weapon.winRate}%
                            </span>
                          </div>
                        </div>

                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                          <div
                            className="wl-animate-bar wl-bar-smooth flex h-full overflow-hidden rounded-full"
                            style={{ width: `${usagePct}%` }}
                          >
                            {weapon.winRate > 0 && (
                              <div
                                className="h-full bg-emerald-400"
                                style={{ width: `${weapon.winRate}%` }}
                              />
                            )}
                            {weapon.winRate < 100 && (
                              <div
                                className="h-full bg-rose-400/85"
                                style={{ width: `${100 - weapon.winRate}%` }}
                              />
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Compact Noticias de Albion */}
          <section className="wl-animate-card overflow-hidden rounded-lg border border-white/[0.08] bg-[#121721]">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-3">
              <h2 className="text-[14.5px] font-semibold tracking-tight text-zinc-100">
                {isEs ? "Noticias de Albion" : "Albion News"}
              </h2>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void api.openExternalUrl(
                      isEs
                        ? "https://albiononline.com/es/news"
                        : "https://albiononline.com/en/news",
                    )
                  }
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-zinc-400 transition-colors hover:text-zinc-100"
                >
                  <span>{isEs ? "Ver todas" : "View all"}</span>
                  <ExternalLink className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={loadingNews}
                  onClick={() => void loadAlbionNews(true)}
                  title={isEs ? "Actualizar noticias" : "Refresh news"}
                  className="flex h-7 w-7 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.04] text-zinc-400 transition-colors hover:bg-white/[0.1] hover:text-zinc-100 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loadingNews ? "animate-spin" : ""}`}
                  />
                </button>
              </div>
            </div>

            {loadingNews && newsItems.length === 0 ? (
              <div className="divide-y divide-white/[0.06]">
                {Array.from({ length: 3 }, (_, i) => (
                  <div key={`sk-${i}`} className="space-y-1.5 px-4 py-2.5">
                    <div className="h-3.5 w-4/5 animate-pulse rounded bg-white/[0.06]" />
                    <div className="h-3 w-2/5 animate-pulse rounded bg-white/[0.04]" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {newsItems.slice(0, 4).map((item) => (
                  <NewsRow
                    key={item.id}
                    item={item}
                    language={language}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Profile Banner & Contact Links Editor Modal */}
      <ProfileBannerEditorModal
        open={bannerEditorOpen}
        language={language}
        prefs={showcase}
        onSave={handleSaveShowcase}
        onClose={() => setBannerEditorOpen(false)}
      />
    </div>
  );
}

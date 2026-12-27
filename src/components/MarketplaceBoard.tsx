import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AtSign,
  Check,
  Copy,
  Lock,
  MapPin,
  MessageCircle,
  Plus,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { SilverInput } from "./SilverInput";
import { InlineEmptyState, PageHeader, Panel } from "./ui";
import {
  buildEnchantedItemId,
  itemSupportsEnchantment,
  itemSupportsQuality,
  parseEnchantmentFromItemId,
  stripEnchantmentFromItemId,
} from "../lib/albionItems";
import {
  formatHumanTimestamp,
  formatSilver,
  qualityLabel,
  qualityShortLabel,
  serverLabel,
  TEXT,
} from "../lib/i18n";
import { loadPlayerShowcase } from "../lib/profileShowcase";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  AlbionServer,
  CatalogItem,
  Language,
  MarketplaceListingRecord,
} from "../types/pandora";

interface MarketplaceBoardProps {
  language: Language;
  server: AlbionServer;
  playerName: string | null;
  onNotify: (msg: string) => void;
}

type ListingKind = "sell" | "buy";

interface DropdownRect {
  top: number;
  left: number;
  width: number;
}

interface ListingContactMeta {
  discord: string;
  social: string;
}

const LEGACY_STORAGE_KEY = "pandora_marketplace_listings_v1";
const FALLBACK_STORAGE_KEY = "pandora_marketplace_listings_v2";
const CONTACTS_STORAGE_KEY = "pandora_marketplace_contacts_v1";

const CITIES = [
  "Caerleon",
  "Bridgewatch",
  "Fort Sterling",
  "Lymhurst",
  "Martlock",
  "Thetford",
  "Brecilien",
] as const;

const TIER_FILTERS = [null, 4, 5, 6, 7, 8] as const;
const ENCHANTS = [0, 1, 2, 3, 4] as const;
const QUALITIES = [1, 2, 3, 4, 5] as const;

function loadFallbackListings(): MarketplaceListingRecord[] {
  try {
    const rawV2 = localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) return parsed as MarketplaceListingRecord[];
    }
    const rawV1 = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!rawV1) return [];
    const parsedV1 = JSON.parse(rawV1);
    if (!Array.isArray(parsedV1)) return [];
    return parsedV1.map((old) => ({
      id: String(old.id ?? `${Date.now()}`),
      server: (old.server ?? "americas") as AlbionServer,
      kind: old.kind === "buy" ? "buy" : "sell",
      item_id: String(old.itemId ?? ""),
      item_name_es: String(old.itemNameEs ?? ""),
      item_name_en: String(old.itemNameEn ?? ""),
      enchantment: Number(old.enchantment ?? 0),
      quality: Number(old.quality ?? 1),
      supports_quality: old.supportsQuality !== false,
      quantity: Math.max(1, Number(old.quantity ?? 1)),
      price_silver: Math.max(1, Number(old.priceSilver ?? 1)),
      city: String(old.city ?? "Caerleon"),
      seller_name: String(old.sellerName ?? "Jugador"),
      description: String(old.note ?? ""),
      created_at_utc: String(old.createdAtUtc ?? ""),
      comments: [],
    }));
  } catch {
    return [];
  }
}

function saveFallbackListings(listings: MarketplaceListingRecord[]): void {
  try {
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(listings));
  } catch {
    /* ignore storage quota issues */
  }
}

function loadContactsMap(): Record<string, ListingContactMeta> {
  try {
    const raw = localStorage.getItem(CONTACTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, ListingContactMeta> = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (entry && typeof entry === "object") {
        const obj = entry as Partial<ListingContactMeta>;
        out[id] = {
          discord: typeof obj.discord === "string" ? obj.discord.trim() : "",
          social: typeof obj.social === "string" ? obj.social.trim() : "",
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveContactsMap(map: Record<string, ListingContactMeta>): void {
  try {
    localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore storage quota issues */
  }
}

export function MarketplaceBoard({
  language,
  server,
  playerName,
  onNotify,
}: MarketplaceBoardProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [listings, setListings] = useState<MarketplaceListingRecord[]>([]);
  const [contactsById, setContactsById] = useState<
    Record<string, ListingContactMeta>
  >(() => loadContactsMap());
  const [kindFilter, setKindFilter] = useState<"all" | ListingKind>("all");
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Create Listing Modal State (Wide 2-column Matte Black Modal + Live Preview)
  const [createOpen, setCreateOpen] = useState(false);
  const [draftKind, setDraftKind] = useState<ListingKind>("sell");
  const [draftTier, setDraftTier] = useState<number | null>(null);
  const [draftSearch, setDraftSearch] = useState("");
  const [draftMatches, setDraftMatches] = useState<CatalogItem[]>([]);
  const [draftDropdown, setDraftDropdown] = useState(false);
  const [draftDropdownRect, setDraftDropdownRect] =
    useState<DropdownRect | null>(null);
  const [selectedCatalogItem, setSelectedCatalogItem] =
    useState<CatalogItem | null>(null);
  const [draftEnchant, setDraftEnchant] = useState<number>(0);
  const [draftQuality, setDraftQuality] = useState<number>(1);
  const [draftQty, setDraftQty] = useState<number>(1);
  const [draftPrice, setDraftPrice] = useState<number>(0);
  const [draftCity, setDraftCity] = useState<string>("Caerleon");
  const [draftDiscord, setDraftDiscord] = useState<string>("");
  const [draftSocial, setDraftSocial] = useState<string>("");
  const [draftDescription, setDraftDescription] = useState("");
  const [cachedRefPrice, setCachedRefPrice] = useState<{
    price: number;
    city: string;
  } | null>(null);

  const searchRef = useRef<HTMLDivElement>(null);
  const draftInputWrapRef = useRef<HTMLDivElement>(null);
  const draftPortalRef = useRef<HTMLDivElement>(null);

  // Load persisted listings from SQLite (migrating legacy localStorage once if needed)
  useEffect(() => {
    let active = true;
    api
      .listMarketplaceListings()
      .then(async (dbRows) => {
        if (!active) return;
        if (dbRows.length === 0) {
          const legacy = loadFallbackListings();
          if (legacy.length > 0) {
            const migrated: MarketplaceListingRecord[] = [];
            for (const item of legacy) {
              try {
                const saved = await api.createMarketplaceListing({
                  id: item.id,
                  server: item.server,
                  kind: item.kind,
                  item_id: item.item_id,
                  item_name_es: item.item_name_es,
                  item_name_en: item.item_name_en,
                  enchantment: item.enchantment,
                  quality: item.quality,
                  supports_quality: item.supports_quality,
                  quantity: item.quantity,
                  price_silver: item.price_silver,
                  city: item.city,
                  seller_name: item.seller_name,
                  description: item.description,
                  created_at_utc: item.created_at_utc,
                });
                migrated.push(saved);
              } catch {
                /* skip invalid legacy row */
              }
            }
            if (active && migrated.length > 0) {
              setListings(migrated);
              return;
            }
          }
        }
        setListings(dbRows);
      })
      .catch(() => {
        if (active) setListings(loadFallbackListings());
      });
    return () => {
      active = false;
    };
  }, []);

  // Pre-fill Discord & Social from player's profile when opening modal
  function openCreateModal() {
    const profilePrefs = loadPlayerShowcase(playerName);
    setDraftDiscord((prev) => prev || profilePrefs.discord);
    setDraftSocial((prev) => prev || profilePrefs.social);
    setCreateOpen(true);
  }

  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCreateOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen]);

  const draftSupportsEnchant = useMemo(() => {
    if (!selectedCatalogItem) return true;
    return (
      selectedCatalogItem.supports_enchantment !== false &&
      itemSupportsEnchantment(selectedCatalogItem.item_id)
    );
  }, [selectedCatalogItem]);

  const draftSupportsQuality = useMemo(() => {
    if (!selectedCatalogItem) return true;
    return (
      selectedCatalogItem.supports_quality !== false &&
      itemSupportsQuality(selectedCatalogItem.item_id)
    );
  }, [selectedCatalogItem]);

  const effectiveDraftEnchant = draftSupportsEnchant ? draftEnchant : 0;
  const effectiveDraftQuality = draftSupportsQuality ? draftQuality : 1;

  // Fetch cached market reference price hint when item/enchant/quality/city changes
  useEffect(() => {
    if (!createOpen || !selectedCatalogItem) {
      setCachedRefPrice(null);
      return;
    }
    let active = true;
    const effectiveId = buildEnchantedItemId(
      selectedCatalogItem.item_id,
      effectiveDraftEnchant,
    );
    api
      .fetchMarketPrices({
        server,
        item_ids: [effectiveId],
        locations: [draftCity, ...CITIES.filter((c) => c !== draftCity)],
        quality: effectiveDraftQuality,
        force_refresh: false,
        cache_only: true,
      })
      .then((res) => {
        if (!active) return;
        const item = res.items[0];
        if (!item) {
          setCachedRefPrice(null);
          return;
        }
        const cityQuote = item.quotes.find(
          (q) => q.city === draftCity && q.sell_price_min > 0,
        );
        if (cityQuote) {
          setCachedRefPrice({
            price: cityQuote.sell_price_min,
            city: cityQuote.city,
          });
          return;
        }
        if (item.cheapest_sell_price > 0 && item.cheapest_sell_city) {
          setCachedRefPrice({
            price: item.cheapest_sell_price,
            city: item.cheapest_sell_city,
          });
          return;
        }
        setCachedRefPrice(null);
      })
      .catch(() => {
        if (active) setCachedRefPrice(null);
      });
    return () => {
      active = false;
    };
  }, [
    createOpen,
    selectedCatalogItem,
    effectiveDraftEnchant,
    effectiveDraftQuality,
    draftCity,
    server,
  ]);

  useEffect(() => {
    if (!createOpen) return;
    let active = true;
    const timer = setTimeout(() => {
      if (!draftSearch.trim()) {
        setDraftMatches([]);
        return;
      }
      api
        .searchMarketCatalog(draftSearch, draftTier, 10)
        .then((hits) => {
          if (active) setDraftMatches(hits);
        })
        .catch(() => {
          if (active) setDraftMatches([]);
        });
    }, 80);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [draftSearch, draftTier, createOpen]);

  const showDraftPortal =
    createOpen &&
    !selectedCatalogItem &&
    draftDropdown &&
    draftMatches.length > 0;

  const updateDraftDropdownRect = useCallback(() => {
    const anchor = draftInputWrapRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    setDraftDropdownRect({
      top: rect.bottom + 6,
      left: rect.left,
      width: rect.width,
    });
  }, []);

  useLayoutEffect(() => {
    if (!showDraftPortal) return;
    updateDraftDropdownRect();
    window.addEventListener("resize", updateDraftDropdownRect);
    window.addEventListener("scroll", updateDraftDropdownRect, true);
    return () => {
      window.removeEventListener("resize", updateDraftDropdownRect);
      window.removeEventListener("scroll", updateDraftDropdownRect, true);
    };
  }, [showDraftPortal, updateDraftDropdownRect]);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node;
      const inSearch = searchRef.current?.contains(target);
      const inPortal = draftPortalRef.current?.contains(target);
      if (!inSearch && !inPortal) {
        setDraftDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const serverListings = useMemo(
    () => listings.filter((l) => l.server === server),
    [listings, server],
  );

  const filteredListings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return serverListings.filter((l) => {
      if (kindFilter !== "all" && l.kind !== kindFilter) return false;
      if (cityFilter !== "all" && l.city !== cityFilter) return false;
      if (q) {
        const matchEs = l.item_name_es.toLowerCase().includes(q);
        const matchEn = l.item_name_en.toLowerCase().includes(q);
        const matchSeller = l.seller_name.toLowerCase().includes(q);
        const matchDesc = l.description.toLowerCase().includes(q);
        if (!matchEs && !matchEn && !matchSeller && !matchDesc) return false;
      }
      return true;
    });
  }, [serverListings, kindFilter, cityFilter, query]);

  const sellCount = useMemo(
    () => serverListings.filter((l) => l.kind === "sell").length,
    [serverListings],
  );
  const buyCount = useMemo(
    () => serverListings.filter((l) => l.kind === "buy").length,
    [serverListings],
  );

  function selectDraftItem(item: CatalogItem) {
    const cleanBase = stripEnchantmentFromItemId(item.item_id);
    const parsedEnch = parseEnchantmentFromItemId(item.item_id);
    const canEnch =
      item.supports_enchantment !== false && itemSupportsEnchantment(cleanBase);
    const canQual =
      item.supports_quality !== false && itemSupportsQuality(cleanBase);
    setSelectedCatalogItem({
      ...item,
      item_id: cleanBase,
      name_en: item.name_en.replace(/\s+\.[1-4]$/, ""),
      name_es: item.name_es.replace(/\s+\.[1-4]$/, ""),
      supports_enchantment: canEnch,
      supports_quality: canQual,
    });
    setDraftDropdown(false);
    setDraftEnchant(canEnch ? parsedEnch : 0);
    if (!canQual) setDraftQuality(1);
  }

  function resetDraft() {
    setDraftKind("sell");
    setDraftTier(null);
    setDraftSearch("");
    setDraftMatches([]);
    setSelectedCatalogItem(null);
    setDraftEnchant(0);
    setDraftQuality(1);
    setDraftQty(1);
    setDraftPrice(0);
    setDraftCity("Caerleon");
    setDraftDescription("");
    setCachedRefPrice(null);
  }

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCatalogItem || draftPrice <= 0) return;

    const effectiveId = buildEnchantedItemId(
      selectedCatalogItem.item_id,
      effectiveDraftEnchant,
    );
    const createdAtUtc = new Date()
      .toISOString()
      .slice(0, 16)
      .replace("T", " ");
    const payload = {
      server,
      kind: draftKind,
      item_id: effectiveId,
      item_name_es: selectedCatalogItem.name_es,
      item_name_en: selectedCatalogItem.name_en,
      enchantment: effectiveDraftEnchant,
      quality: effectiveDraftQuality,
      supports_quality: draftSupportsQuality,
      quantity: Math.max(1, Math.trunc(draftQty || 1)),
      price_silver: Math.max(1, Math.trunc(draftPrice)),
      city: draftCity,
      seller_name: playerName?.trim() || (isEs ? "Jugador" : "Player"),
      description: draftDescription.trim(),
      created_at_utc: createdAtUtc,
    };

    let savedRecord: MarketplaceListingRecord;
    try {
      savedRecord = await api.createMarketplaceListing(payload);
    } catch {
      savedRecord = {
        ...payload,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        comments: [],
      };
    }

    setListings((prev) => {
      const next = [savedRecord, ...prev];
      saveFallbackListings(next);
      return next;
    });

    const discordClean = draftDiscord.trim();
    const socialClean = draftSocial.trim();
    if (discordClean || socialClean) {
      setContactsById((prev) => {
        const next = {
          ...prev,
          [savedRecord.id]: { discord: discordClean, social: socialClean },
        };
        saveContactsMap(next);
        return next;
      });
    }

    resetDraft();
    setCreateOpen(false);
    onNotify(isEs ? "Anuncio publicado." : "Listing published.");
  }

  async function handleDeleteListing(id: string) {
    setListings((prev) => {
      const next = prev.filter((l) => l.id !== id);
      saveFallbackListings(next);
      return next;
    });
    setContactsById((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      saveContactsMap(next);
      return next;
    });
    try {
      await api.deleteMarketplaceListing(id);
    } catch {
      /* ignore outside Tauri */
    }
    onNotify(isEs ? "Anuncio eliminado." : "Listing removed.");
  }

  async function copyWithFeedback(key: string, text: string, label: string) {
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopiedKey(key);
    onNotify(label);
    setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1700);
  }

  async function handleCopyWhisper(listing: MarketplaceListingRecord) {
    const itemLabel = isEs ? listing.item_name_es : listing.item_name_en;
    const ench = listing.enchantment > 0 ? ` .${listing.enchantment}` : "";
    const msg = isEs
      ? `/w ${listing.seller_name} Hola, me interesa tu anuncio de ${listing.quantity}x ${itemLabel}${ench} en ${listing.city} (${formatSilver(listing.price_silver, language)} silver).`
      : `/w ${listing.seller_name} Hi, interested in your ${listing.quantity}x ${itemLabel}${ench} in ${listing.city} (${formatSilver(listing.price_silver, language)} silver).`;

    await copyWithFeedback(
      `w:${listing.id}`,
      msg,
      isEs ? "Susurro copiado para el chat." : "In-game whisper copied.",
    );
  }

  function resolveListingContacts(
    listing: MarketplaceListingRecord,
  ): ListingContactMeta {
    const explicit = contactsById[listing.id];
    if (explicit && (explicit.discord || explicit.social)) {
      return explicit;
    }
    const showcase = loadPlayerShowcase(listing.seller_name);
    return {
      discord: showcase.discord,
      social: showcase.social,
    };
  }

  const draftDropdownPortal =
    showDraftPortal && draftDropdownRect
      ? createPortal(
          <div
            ref={draftPortalRef}
            onMouseDown={(e) => e.preventDefault()}
            style={{
              position: "fixed",
              top: draftDropdownRect.top,
              left: draftDropdownRect.left,
              width: draftDropdownRect.width,
            }}
            className="wl-modal-surface z-[90] max-h-60 overflow-y-auto rounded-lg p-1"
          >
            {draftMatches.map((item) => {
              const label = isEs ? item.name_es : item.name_en;
              return (
                <button
                  key={item.item_id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => selectDraftItem(item)}
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-zinc-100 hover:bg-white/[0.08]"
                >
                  <AlbionItemIcon
                    itemId={item.item_id}
                    size={28}
                    alt={label}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {label}
                  </span>
                  {item.tier > 0 && (
                    <span className="tabular-nums rounded border border-white/[0.1] bg-[#09090B] px-1.5 py-0.5 text-[11px] text-zinc-300">
                      T{item.tier}
                    </span>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  const previewItemId = selectedCatalogItem
    ? buildEnchantedItemId(selectedCatalogItem.item_id, effectiveDraftEnchant)
    : "";
  const previewTitle = selectedCatalogItem
    ? isEs
      ? selectedCatalogItem.name_es
      : selectedCatalogItem.name_en
    : isEs
      ? "Selecciona un objeto"
      : "Select an item";
  const sellerPreviewName =
    playerName?.trim() || (isEs ? "Tu personaje" : "Your character");

  return (
    <div className="space-y-4 pb-8">
      <PageHeader
        title={t.navMarketplace}
        actions={
          <button
            type="button"
            onClick={openCreateModal}
            className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px]"
          >
            <Plus className="h-4 w-4" />
            <span>{isEs ? "Nuevo anuncio" : "New listing"}</span>
          </button>
        }
      />

      {/* Calm Matte-Black Filter Bar */}
      <Panel className="p-3.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-white/[0.08] bg-[#09090B] p-0.5">
            {(
              [
                [
                  "all",
                  isEs
                    ? `Todos (${serverListings.length})`
                    : `All (${serverListings.length})`,
                ],
                [
                  "sell",
                  isEs ? `Vendo (${sellCount})` : `Selling (${sellCount})`,
                ],
                [
                  "buy",
                  isEs ? `Compro (${buyCount})` : `Buying (${buyCount})`,
                ],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setKindFilter(key)}
                className={`tabular-nums rounded px-2.5 py-1 text-[12.5px] font-semibold transition-colors ${
                  kindFilter === key
                    ? "bg-zinc-100 text-zinc-950"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={cityFilter}
            onChange={(e) => setCityFilter(e.target.value)}
            className="wl-input rounded-md px-3 py-1.5 text-[13px]"
          >
            <option value="all">
              {isEs ? "Todas las ciudades" : "All cities"}
            </option>
            {CITIES.map((city) => (
              <option key={city} value={city}>
                {city}
              </option>
            ))}
          </select>

          <div className="relative min-w-[210px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                isEs
                  ? "Buscar objeto o jugador..."
                  : "Search item or player..."
              }
              className="wl-input w-full rounded-md py-1.5 pr-3 pl-8 text-[13px]"
            />
          </div>
        </div>
      </Panel>

      {/* Listings Grid */}
      {filteredListings.length === 0 ? (
        <Panel>
          <InlineEmptyState
            message={
              serverListings.length === 0
                ? isEs
                  ? `Sin anuncios en ${serverLabel(server, language)} todavía.`
                  : `No listings on ${serverLabel(server, language)} yet.`
                : isEs
                  ? "Ningún anuncio coincide con este filtro."
                  : "No listings match this filter."
            }
            action={
              serverListings.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setKindFilter("all");
                    setCityFilter("all");
                    setQuery("");
                  }}
                  className="wl-btn-secondary rounded-md px-3 py-1 text-[12px]"
                >
                  {isEs ? "Ver todos" : "Show all"}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="wl-btn-primary rounded-md px-3 py-1 text-[12px]"
                >
                  {isEs ? "Publicar el primero" : "Post first listing"}
                </button>
              )
            }
          />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {filteredListings.map((listing) => {
            const isSell = listing.kind === "sell";
            const displayName = isEs
              ? listing.item_name_es
              : listing.item_name_en;
            const contacts = resolveListingContacts(listing);
            const listingTime = formatHumanTimestamp(
              listing.created_at_utc,
              language,
            );

            return (
              <Panel
                key={listing.id}
                className="flex flex-col justify-between overflow-hidden transition-colors hover:border-white/[0.16]"
              >
                <div className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <AlbionItemIcon
                        itemId={listing.item_id}
                        quality={listing.quality}
                        size={48}
                        alt={displayName}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-zinc-400">
                          <span className="font-semibold text-zinc-200">
                            {isSell
                              ? isEs
                                ? "Vendo"
                                : "Selling"
                              : isEs
                                ? "Compro"
                                : "Buying"}
                          </span>
                          <span className="text-zinc-600">·</span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3 w-3 text-zinc-500" />
                            {listing.city}
                          </span>
                          <span className="text-zinc-600">·</span>
                          <span
                            title={listingTime.exactUtc}
                            className="tabular-nums text-zinc-500"
                          >
                            {listingTime.label}
                          </span>
                        </div>

                        <h4 className="mt-1 truncate text-[15px] font-semibold text-zinc-100">
                          {displayName}
                          {listing.enchantment > 0
                            ? ` .${listing.enchantment}`
                            : ""}
                        </h4>

                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-zinc-400">
                          <span className="tabular-nums font-medium text-zinc-200">
                            ×{listing.quantity}
                          </span>
                          {listing.supports_quality && (
                            <>
                              <span className="text-zinc-600">·</span>
                              <span>
                                {qualityLabel(listing.quality, language)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="tabular-nums text-[19px] font-bold tracking-tight text-amber-300">
                        {formatSilver(listing.price_silver, language)}
                      </div>
                      <div className="text-[11px] font-medium text-zinc-500">
                        silver
                      </div>
                    </div>
                  </div>

                  {listing.description && (
                    <p className="whitespace-pre-wrap border-t border-white/[0.06] pt-2.5 text-[13px] leading-relaxed text-zinc-300">
                      {listing.description}
                    </p>
                  )}
                </div>

                {/* Direct Contact Bar: In-Game Whisper + Discord + Optional Social (1-click copy) */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] bg-[#0D0D10] px-4 py-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* In-game private whisper */}
                    <button
                      type="button"
                      onClick={() => void handleCopyWhisper(listing)}
                      title={
                        isEs
                          ? `Copiar privado /w ${listing.seller_name}`
                          : `Copy whisper /w ${listing.seller_name}`
                      }
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]"
                    >
                      {copiedKey === `w:${listing.id}` ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <User className="h-3.5 w-3.5 text-zinc-400" />
                      )}
                      <span className="font-medium text-zinc-100">
                        {listing.seller_name}
                      </span>
                      <Copy className="h-3 w-3 text-zinc-500" />
                    </button>

                    {/* Discord handle */}
                    {contacts.discord && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyWithFeedback(
                            `d:${listing.id}`,
                            contacts.discord,
                            isEs ? "Discord copiado." : "Discord copied.",
                          )
                        }
                        title={isEs ? "Copiar Discord" : "Copy Discord"}
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]"
                      >
                        {copiedKey === `d:${listing.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <MessageCircle className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                        <span>{contacts.discord}</span>
                      </button>
                    )}

                    {/* Optional Social handle */}
                    {contacts.social && (
                      <button
                        type="button"
                        onClick={() => {
                          if (/^https?:\/\//i.test(contacts.social)) {
                            void api.openExternalUrl(contacts.social);
                          } else {
                            void copyWithFeedback(
                              `s:${listing.id}`,
                              contacts.social,
                              t.copied,
                            );
                          }
                        }}
                        title={isEs ? "Contacto social" : "Social contact"}
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px]"
                      >
                        {copiedKey === `s:${listing.id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <AtSign className="h-3.5 w-3.5 text-zinc-400" />
                        )}
                        <span>{contacts.social}</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleDeleteListing(listing.id)}
                    title={isEs ? "Eliminar anuncio" : "Remove listing"}
                    aria-label={isEs ? "Eliminar anuncio" : "Remove listing"}
                    className="rounded-md border border-white/[0.08] p-1.5 text-zinc-500 transition-colors hover:border-white/[0.18] hover:bg-white/[0.06] hover:text-zinc-200"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      {/* ====================================================================
          REDESIGNED WIDE 2-COLUMN MATTE-BLACK "NUEVO ANUNCIO" MODAL
         ==================================================================== */}
      {createOpen &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isEs ? "Nuevo anuncio" : "New listing"}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setCreateOpen(false);
            }}
            className="wl-modal-backdrop wl-animate-fade fixed inset-0 z-50 flex items-center justify-center p-4"
          >
            <div className="wl-modal-surface wl-animate-gate flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl">
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0D0D10] px-6 py-4">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-tight text-zinc-100">
                    {isEs ? "Nuevo anuncio" : "New listing"}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-zinc-500">
                    {serverLabel(server, language)} ·{" "}
                    {isEs
                      ? "Contacto directo en juego y Discord"
                      : "Direct in-game whisper and Discord contact"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  aria-label={isEs ? "Cerrar" : "Close"}
                  className="rounded-md border border-white/[0.08] p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form
                onSubmit={(e) => void handlePublish(e)}
                className="flex flex-1 flex-col overflow-hidden"
              >
                <div className="grid flex-1 grid-cols-1 divide-y divide-white/[0.08] overflow-y-auto md:grid-cols-12 md:divide-x md:divide-y-0">
                  {/* LEFT COLUMN (7 cols): Clean Structured Controls */}
                  <div className="space-y-4 p-5 md:col-span-7">
                    {/* Neutral Vendo / Compro Segmented Toggle */}
                    <div className="grid grid-cols-2 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-1">
                      <button
                        type="button"
                        onClick={() => setDraftKind("sell")}
                        className={`rounded py-1.5 text-[13px] font-semibold transition-colors ${
                          draftKind === "sell"
                            ? "bg-zinc-100 text-zinc-950"
                            : "text-zinc-400 hover:text-zinc-100"
                        }`}
                      >
                        {isEs ? "Vendo" : "Selling"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDraftKind("buy")}
                        className={`rounded py-1.5 text-[13px] font-semibold transition-colors ${
                          draftKind === "buy"
                            ? "bg-zinc-100 text-zinc-950"
                            : "text-zinc-400 hover:text-zinc-100"
                        }`}
                      >
                        {isEs ? "Compro" : "Buying"}
                      </button>
                    </div>

                    {/* Item Search + Inline Tier Filter Pills */}
                    <div ref={searchRef} className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[12px] font-medium text-zinc-300">
                          {isEs ? "Objeto" : "Item"}
                        </label>
                        {!selectedCatalogItem && (
                          <div className="flex items-center gap-1">
                            {TIER_FILTERS.map((tierVal) => {
                              const active = draftTier === tierVal;
                              return (
                                <button
                                  key={String(tierVal)}
                                  type="button"
                                  onClick={() => setDraftTier(tierVal)}
                                  className={`tabular-nums rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors ${
                                    active
                                      ? "bg-zinc-100 text-zinc-950"
                                      : "text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
                                  }`}
                                >
                                  {tierVal === null
                                    ? isEs
                                      ? "Todos"
                                      : "All"
                                    : `T${tierVal}`}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {selectedCatalogItem ? (
                        <div className="flex items-center justify-between gap-3 rounded-md border border-white/[0.12] bg-[#161619] p-2.5">
                          <div className="flex min-w-0 items-center gap-3">
                            <AlbionItemIcon
                              itemId={previewItemId}
                              quality={effectiveDraftQuality}
                              size={36}
                              alt={previewTitle}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-[13.5px] font-semibold text-zinc-100">
                                {previewTitle}
                              </div>
                              {selectedCatalogItem.tier > 0 && (
                                <div className="text-[11px] text-zinc-500">
                                  Tier {selectedCatalogItem.tier}
                                </div>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCatalogItem(null);
                              setDraftSearch("");
                              setDraftEnchant(0);
                              setDraftQuality(1);
                              setCachedRefPrice(null);
                            }}
                            className="rounded p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <div ref={draftInputWrapRef} className="relative">
                            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-zinc-500" />
                            <input
                              value={draftSearch}
                              onFocus={() => {
                                setDraftDropdown(true);
                                updateDraftDropdownRect();
                              }}
                              onChange={(e) => {
                                setDraftSearch(e.target.value);
                                setDraftDropdown(true);
                              }}
                              placeholder={t.searchItemPlaceholder}
                              className="wl-input w-full rounded-md py-2 pr-3 pl-9 text-[13px]"
                            />
                          </div>
                          {draftDropdownPortal}
                        </>
                      )}
                    </div>

                    {/* Inline Enchantment Pills */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                          <span>{isEs ? "Encantamiento" : "Enchantment"}</span>
                          {!draftSupportsEnchant && (
                            <Lock className="h-3 w-3 text-zinc-500" />
                          )}
                        </span>
                        {!draftSupportsEnchant && (
                          <span className="text-[11px] text-zinc-500">
                            {t.enchantLockedNote}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {ENCHANTS.map((lvl) => {
                          const active = effectiveDraftEnchant === lvl;
                          const disabled = !draftSupportsEnchant && lvl !== 0;
                          return (
                            <button
                              key={lvl}
                              type="button"
                              disabled={disabled}
                              onClick={() => setDraftEnchant(lvl)}
                              className={`tabular-nums rounded-md border py-1.5 text-[12.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                                active
                                  ? "border-zinc-100 bg-zinc-100 text-zinc-950"
                                  : "border-white/[0.08] bg-[#161619] text-zinc-300 hover:border-white/[0.18] hover:text-white"
                              }`}
                            >
                              .{lvl}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Inline Quality Pills */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                          <span>{t.qualityLabel}</span>
                          {!draftSupportsQuality && (
                            <Lock className="h-3 w-3 text-zinc-500" />
                          )}
                        </span>
                        {!draftSupportsQuality && (
                          <span className="text-[11px] text-zinc-500">
                            {t.qualityFixedNote}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {QUALITIES.map((q) => {
                          const active = effectiveDraftQuality === q;
                          const disabled = !draftSupportsQuality && q !== 1;
                          return (
                            <button
                              key={q}
                              type="button"
                              disabled={disabled}
                              onClick={() => setDraftQuality(q)}
                              className={`truncate rounded-md border px-1 py-1.5 text-[11.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                                active
                                  ? "border-zinc-100 bg-zinc-100 text-zinc-950"
                                  : "border-white/[0.08] bg-[#161619] text-zinc-300 hover:border-white/[0.18] hover:text-white"
                              }`}
                            >
                              {qualityShortLabel(q, language)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Quantity + City */}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1 block text-[12px] font-medium text-zinc-300">
                          {isEs ? "Cantidad" : "Quantity"}
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={draftQty}
                          onChange={(e) =>
                            setDraftQty(
                              Math.max(
                                1,
                                Math.trunc(Number(e.target.value) || 1),
                              ),
                            )
                          }
                          className="wl-input tabular-nums w-full rounded-md px-3 py-2 text-[13px]"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[12px] font-medium text-zinc-300">
                          {isEs ? "Ciudad" : "City"}
                        </label>
                        <select
                          value={draftCity}
                          onChange={(e) => setDraftCity(e.target.value)}
                          className="wl-input w-full rounded-md px-3 py-2 text-[13px]"
                        >
                          {CITIES.map((city) => (
                            <option key={city} value={city}>
                              {city}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Silver Price + Cached Reference Market Hint */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[12px] font-medium text-zinc-300">
                          {isEs ? "Precio (silver)" : "Price (silver)"}
                        </label>
                        {cachedRefPrice && (
                          <button
                            type="button"
                            onClick={() =>
                              setDraftPrice(
                                cachedRefPrice.price * Math.max(1, draftQty),
                              )
                            }
                            className="tabular-nums text-[11.5px] font-medium text-zinc-400 underline decoration-white/20 underline-offset-2 transition-colors hover:text-zinc-100"
                          >
                            {isEs ? "Ref." : "Ref."} {cachedRefPrice.city}:{" "}
                            {formatSilver(cachedRefPrice.price, language)}
                          </button>
                        )}
                      </div>
                      <SilverInput
                        value={draftPrice}
                        onChange={setDraftPrice}
                        language={language}
                        placeholder={isEs ? "1.500.000" : "1,500,000"}
                        suffixLabel="silver"
                        suffixClassName="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[11.5px] font-medium text-zinc-500"
                        className="wl-input tabular-nums w-full rounded-md py-2 pr-16 pl-3.5 text-[15px] font-bold text-amber-300"
                        ariaLabel={isEs ? "Precio (silver)" : "Price (silver)"}
                      />
                    </div>

                    {/* Direct Contact Handles (pre-filled from profile) */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                          <MessageCircle className="h-3.5 w-3.5 text-zinc-500" />
                          <span>Discord</span>
                        </label>
                        <input
                          value={draftDiscord}
                          onChange={(e) => setDraftDiscord(e.target.value)}
                          placeholder="usuario"
                          spellCheck={false}
                          className="wl-input w-full rounded-md px-3 py-1.5 text-[13px]"
                        />
                      </div>

                      <div>
                        <label className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                          <AtSign className="h-3.5 w-3.5 text-zinc-500" />
                          <span>
                            {isEs
                              ? "Red social (opcional)"
                              : "Social (optional)"}
                          </span>
                        </label>
                        <input
                          value={draftSocial}
                          onChange={(e) => setDraftSocial(e.target.value)}
                          placeholder="@handle"
                          spellCheck={false}
                          className="wl-input w-full rounded-md px-3 py-1.5 text-[13px]"
                        />
                      </div>
                    </div>

                    {/* Short Note */}
                    <div>
                      <label className="mb-1 block text-[12px] font-medium text-zinc-300">
                        {isEs ? "Nota corta (opcional)" : "Short note (optional)"}
                      </label>
                      <textarea
                        value={draftDescription}
                        onChange={(e) => setDraftDescription(e.target.value)}
                        rows={2}
                        placeholder={
                          isEs
                            ? "Ej: Negociable, entrego directo en banco..."
                            : "e.g. Negotiable, direct bank trade..."
                        }
                        className="wl-input w-full resize-none rounded-md px-3 py-2 text-[13px]"
                      />
                    </div>
                  </div>

                  {/* RIGHT COLUMN (5 cols): Real-Time Live Preview Card */}
                  <div className="flex flex-col justify-between bg-[#0D0D10] p-5 md:col-span-5">
                    <div className="space-y-3">
                      <div className="text-[11.5px] font-semibold uppercase tracking-wider text-zinc-500">
                        {isEs ? "Vista previa" : "Live preview"}
                      </div>

                      <div className="overflow-hidden rounded-lg border border-white/[0.1] bg-[#111113]">
                        <div className="space-y-3.5 p-4">
                          <div className="flex items-start gap-3">
                            <AlbionItemIcon
                              itemId={previewItemId}
                              quality={effectiveDraftQuality}
                              size={56}
                              alt={previewTitle}
                            />

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-400">
                                <span className="font-semibold text-zinc-200">
                                  {draftKind === "sell"
                                    ? isEs
                                      ? "Vendo"
                                      : "Selling"
                                    : isEs
                                      ? "Compro"
                                      : "Buying"}
                                </span>
                                <span className="text-zinc-600">·</span>
                                <span className="inline-flex items-center gap-1 truncate">
                                  <MapPin className="h-3 w-3 text-zinc-500" />
                                  {draftCity}
                                </span>
                              </div>

                              <div
                                className={`mt-1 line-clamp-2 text-[15px] font-semibold leading-snug ${
                                  selectedCatalogItem
                                    ? "text-zinc-100"
                                    : "text-zinc-500"
                                }`}
                              >
                                {previewTitle}
                                {selectedCatalogItem &&
                                effectiveDraftEnchant > 0
                                  ? ` .${effectiveDraftEnchant}`
                                  : ""}
                              </div>

                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-zinc-400">
                                <span className="tabular-nums font-medium text-zinc-200">
                                  ×{Math.max(1, draftQty)}
                                </span>
                                {draftSupportsQuality && (
                                  <>
                                    <span className="text-zinc-600">·</span>
                                    <span>
                                      {qualityLabel(
                                        effectiveDraftQuality,
                                        language,
                                      )}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Price Readout */}
                          <div className="flex items-baseline justify-between border-t border-white/[0.06] pt-3">
                            <span className="text-[11.5px] font-medium text-zinc-500">
                              {isEs ? "Precio total" : "Total price"}
                            </span>
                            <div className="text-right">
                              <span className="tabular-nums text-[22px] font-bold tracking-tight text-amber-300">
                                {draftPrice > 0
                                  ? formatSilver(draftPrice, language)
                                  : "—"}
                              </span>
                              <span className="ml-1.5 text-[11.5px] text-zinc-500">
                                silver
                              </span>
                            </div>
                          </div>

                          {draftDescription.trim() && (
                            <p className="border-t border-white/[0.06] pt-2.5 text-[12.5px] leading-relaxed text-zinc-300">
                              {draftDescription.trim()}
                            </p>
                          )}
                        </div>

                        {/* Contact Preview Footer */}
                        <div className="space-y-1.5 border-t border-white/[0.07] bg-[#161619] px-4 py-3 text-[12px]">
                          <div className="flex items-center gap-2 text-zinc-200">
                            <User className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                            <span className="truncate font-medium">
                              /w {sellerPreviewName}
                            </span>
                          </div>
                          {draftDiscord.trim() && (
                            <div className="flex items-center gap-2 text-zinc-300">
                              <MessageCircle className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                              <span className="truncate">
                                {draftDiscord.trim()}
                              </span>
                            </div>
                          )}
                          {draftSocial.trim() && (
                            <div className="flex items-center gap-2 text-zinc-300">
                              <AtSign className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                              <span className="truncate">
                                {draftSocial.trim()}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <p className="mt-4 text-[11.5px] leading-relaxed text-zinc-500">
                      {isEs
                        ? "Los compradores podrán copiar tu susurro en juego o tu Discord en un clic."
                        : "Buyers can copy your in-game whisper or Discord handle in one click."}
                    </p>
                  </div>
                </div>

                {/* Modal Footer */}
                <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] bg-[#0D0D10] px-6 py-3.5">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="wl-btn-secondary rounded-md px-4 py-2 text-[13px]"
                  >
                    {isEs ? "Cancelar" : "Cancel"}
                  </button>
                  <button
                    type="submit"
                    disabled={!selectedCatalogItem || draftPrice <= 0}
                    className="wl-btn-primary rounded-md px-5 py-2 text-[13px]"
                  >
                    {isEs ? "Publicar" : "Publish"}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

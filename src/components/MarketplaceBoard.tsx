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
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  Lock,
  MapPin,
  MessageSquare,
  Plus,
  Search,
  Send,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { SilverInput } from "./SilverInput";
import { PageHeader, Panel } from "./ui";
import {
  buildEnchantedItemId,
  itemSupportsEnchantment,
  itemSupportsQuality,
  parseEnchantmentFromItemId,
  stripEnchantmentFromItemId,
} from "../lib/albionItems";
import { formatSilver, qualityLabel, serverLabel, TEXT } from "../lib/i18n";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  AlbionServer,
  CatalogItem,
  Language,
  MarketplaceCommentRecord,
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

const LEGACY_STORAGE_KEY = "pandora_marketplace_listings_v1";
const FALLBACK_STORAGE_KEY = "pandora_marketplace_listings_v2";

const CITIES = [
  "Caerleon",
  "Bridgewatch",
  "Fort Sterling",
  "Lymhurst",
  "Martlock",
  "Thetford",
  "Brecilien",
] as const;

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

export function MarketplaceBoard({
  language,
  server,
  playerName,
  onNotify,
}: MarketplaceBoardProps) {
  const t = TEXT[language];
  const isEs = language === "es";

  const [listings, setListings] = useState<MarketplaceListingRecord[]>([]);
  const [kindFilter, setKindFilter] = useState<"all" | ListingKind>("all");
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Expandable comments/offers state per listing card
  const [expandedComments, setExpandedComments] = useState<
    Record<string, boolean>
  >({});
  const [commentTextByListing, setCommentTextByListing] = useState<
    Record<string, string>
  >({});
  const [offerSilverByListing, setOfferSilverByListing] = useState<
    Record<string, number>
  >({});

  // Create Listing Modal State
  const [createOpen, setCreateOpen] = useState(false);
  const [draftKind, setDraftKind] = useState<ListingKind>("sell");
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
  const [draftDescription, setDraftDescription] = useState("");

  const searchRef = useRef<HTMLDivElement>(null);
  const draftInputWrapRef = useRef<HTMLDivElement>(null);
  const draftPortalRef = useRef<HTMLDivElement>(null);

  // Load persisted listings + comments from SQLite (migrating legacy localStorage once if needed)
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

  useEffect(() => {
    if (!createOpen) return;
    let active = true;
    const timer = setTimeout(() => {
      if (!draftSearch.trim()) {
        setDraftMatches([]);
        return;
      }
      api
        .searchMarketCatalog(draftSearch, null, 8)
        .then((hits) => {
          if (active) setDraftMatches(hits);
        })
        .catch(() => {
          if (active) setDraftMatches([]);
        });
    }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [draftSearch, createOpen]);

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
    setDraftSearch("");
    setDraftMatches([]);
    setSelectedCatalogItem(null);
    setDraftEnchant(0);
    setDraftQuality(1);
    setDraftQty(1);
    setDraftPrice(0);
    setDraftCity("Caerleon");
    setDraftDescription("");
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

    try {
      const saved = await api.createMarketplaceListing(payload);
      setListings((prev) => {
        const next = [saved, ...prev];
        saveFallbackListings(next);
        return next;
      });
    } catch {
      const localRecord: MarketplaceListingRecord = {
        ...payload,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        comments: [],
      };
      setListings((prev) => {
        const next = [localRecord, ...prev];
        saveFallbackListings(next);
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
    try {
      await api.deleteMarketplaceListing(id);
    } catch {
      /* ignore outside Tauri */
    }
    onNotify(isEs ? "Anuncio eliminado." : "Listing removed.");
  }

  async function handleAddComment(e: React.FormEvent, listingId: string) {
    e.preventDefault();
    const message = (commentTextByListing[listingId] ?? "").trim();
    const rawOffer = Math.trunc(offerSilverByListing[listingId] ?? 0);
    const offerSilver = rawOffer > 0 ? rawOffer : null;
    if (!message && offerSilver === null) return;

    const author = playerName?.trim() || (isEs ? "Jugador" : "Player");
    let created: MarketplaceCommentRecord;
    try {
      created = await api.addMarketplaceComment({
        listing_id: listingId,
        author_name: author,
        offer_silver: offerSilver,
        message,
      });
    } catch {
      created = {
        id: `cmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        listing_id: listingId,
        author_name: author,
        offer_silver: offerSilver,
        message,
        created_at_utc: new Date().toISOString().slice(0, 16).replace("T", " "),
      };
    }

    setListings((prev) => {
      const next = prev.map((l) =>
        l.id === listingId ? { ...l, comments: [...l.comments, created] } : l,
      );
      saveFallbackListings(next);
      return next;
    });
    setCommentTextByListing((prev) => ({ ...prev, [listingId]: "" }));
    setOfferSilverByListing((prev) => ({ ...prev, [listingId]: 0 }));
    onNotify(
      offerSilver !== null
        ? isEs
          ? "Oferta publicada."
          : "Offer posted."
        : isEs
          ? "Comentario publicado."
          : "Comment posted.",
    );
  }

  async function handleDeleteComment(listingId: string, commentId: string) {
    setListings((prev) => {
      const next = prev.map((l) =>
        l.id === listingId
          ? { ...l, comments: l.comments.filter((c) => c.id !== commentId) }
          : l,
      );
      saveFallbackListings(next);
      return next;
    });
    try {
      await api.deleteMarketplaceComment(commentId);
    } catch {
      /* ignore outside Tauri */
    }
  }

  async function handleCopyWhisper(listing: MarketplaceListingRecord) {
    const itemLabel = isEs ? listing.item_name_es : listing.item_name_en;
    const ench = listing.enchantment > 0 ? ` .${listing.enchantment}` : "";
    const msg = isEs
      ? `/w ${listing.seller_name} Hola, me interesa tu anuncio de ${listing.quantity}x ${itemLabel}${ench} en ${listing.city} (${formatSilver(listing.price_silver, language)} silver).`
      : `/w ${listing.seller_name} Hi, interested in your ${listing.quantity}x ${itemLabel}${ench} in ${listing.city} (${formatSilver(listing.price_silver, language)} silver).`;

    const ok = await copyToClipboard(msg);
    if (ok) {
      setCopiedId(listing.id);
      onNotify(isEs ? "Mensaje copiado para el chat." : "Whisper copied.");
      setTimeout(() => setCopiedId(null), 1800);
    }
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
            className="wl-modal-surface z-[90] max-h-56 overflow-y-auto rounded-xl p-1"
          >
            {draftMatches.map((item) => {
              const label = isEs ? item.name_es : item.name_en;
              return (
                <button
                  key={item.item_id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => selectDraftItem(item)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FAFAFA] hover:bg-white/[0.08]"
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
                    <span className="tabular-nums rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-[#98989F]">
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

  return (
    <div className="space-y-5">
      <PageHeader title={t.navMarketplace} />

      <p className="flex items-center gap-1.5 text-[12px] text-[#8E8E93]">
        <Info className="h-3.5 w-3.5 shrink-0 text-[#71717A]" />
        <span>{t.marketplaceLocalNote}</span>
      </p>

      {/* Top Filter & Publish Bar (ONLY + Publicar anuncio button lives here) */}
      <Panel className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Kind Filter Pills */}
            <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.03] p-1">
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
                  className={`tabular-nums rounded-lg px-3 py-1.5 text-[12.5px] font-semibold transition-colors ${
                    kindFilter === key
                      ? key === "sell"
                        ? "bg-[#34D399] text-[#08080A]"
                        : key === "buy"
                          ? "bg-[#E2B866] text-[#08080A]"
                          : "bg-[#FAFAFA] text-[#08080A]"
                      : "text-[#98989F] hover:text-[#FAFAFA]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* City Filter */}
            <select
              value={cityFilter}
              onChange={(e) => setCityFilter(e.target.value)}
              className="wl-input rounded-xl px-3 py-2 text-[13px]"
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

            {/* Search Input */}
            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-[#8E8E93]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  isEs
                    ? "Buscar objeto o jugador..."
                    : "Search item or player..."
                }
                className="wl-input w-full rounded-xl py-2 pr-3 pl-8 text-[13px]"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="wl-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13.5px]"
          >
            <Plus className="h-4 w-4" />
            <span>{isEs ? "Publicar anuncio" : "Post listing"}</span>
          </button>
        </div>
      </Panel>

      {/* Listings Grid or Clean Empty Board (NO duplicate + Publicar anuncio button here) */}
      {filteredListings.length === 0 ? (
        <Panel className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <h3 className="text-[17px] font-semibold tracking-tight text-[#FAFAFA]">
            {serverListings.length === 0
              ? isEs
                ? `Marketplace de ${serverLabel(server, language)}`
                : `${serverLabel(server, language)} Marketplace`
              : isEs
                ? "Sin anuncios con este filtro"
                : "No listings match this filter"}
          </h3>
          <p className="mt-2 max-w-md text-[13.5px] leading-relaxed text-[#98989F]">
            {serverListings.length === 0
              ? isEs
                ? "Publica los objetos que vendes o buscas con el botón superior para cerrar tratos directos entre jugadores sin tasas de subasta."
                : "Use the button above to post items you are buying or selling and trade directly with other players without market fees."
              : isEs
                ? "Prueba a cambiar de ciudad o limpia la búsqueda para ver todos los anuncios activos."
                : "Try switching cities or clearing your search to view all active listings."}
          </p>
          {serverListings.length > 0 && (
            <div className="mt-5">
              <button
                type="button"
                onClick={() => {
                  setKindFilter("all");
                  setCityFilter("all");
                  setQuery("");
                }}
                className="wl-btn-secondary rounded-xl px-4 py-2 text-[13px]"
              >
                {isEs ? "Ver todos" : "Show all"}
              </button>
            </div>
          )}
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filteredListings.map((listing) => {
            const isSell = listing.kind === "sell";
            const displayName = isEs
              ? listing.item_name_es
              : listing.item_name_en;
            const isCopied = copiedId === listing.id;
            const isCommentsOpen = Boolean(expandedComments[listing.id]);
            const commentCount = listing.comments.length;
            const draftMsg = commentTextByListing[listing.id] ?? "";
            const draftOffer = offerSilverByListing[listing.id] ?? 0;

            return (
              <Panel
                key={listing.id}
                className="flex flex-col justify-between overflow-hidden transition-colors hover:border-white/[0.15]"
              >
                <div className="space-y-3.5 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <AlbionItemIcon
                        itemId={listing.item_id}
                        quality={listing.quality}
                        size={48}
                        alt={displayName}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-md border px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ${
                              isSell
                                ? "border-[#34D399]/30 bg-[#34D399]/12 text-[#34D399]"
                                : "border-[#E2B866]/30 bg-[#E2B866]/12 text-[#E2B866]"
                            }`}
                          >
                            {isSell
                              ? isEs
                                ? "Vendo"
                                : "Selling"
                              : isEs
                                ? "Compro"
                                : "Buying"}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#98989F]">
                            <MapPin className="h-3 w-3" />
                            {listing.city}
                          </span>
                        </div>
                        <h4 className="mt-1 truncate text-[15px] font-semibold text-[#FAFAFA]">
                          {displayName}
                          {listing.enchantment > 0
                            ? ` .${listing.enchantment}`
                            : ""}
                        </h4>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[#98989F]">
                          <span className="tabular-nums font-medium text-[#FAFAFA]">
                            ×{listing.quantity}
                          </span>
                          {listing.supports_quality && (
                            <>
                              <span>·</span>
                              <span>
                                {qualityLabel(listing.quality, language)}
                              </span>
                            </>
                          )}
                          <span>·</span>
                          <span>{listing.seller_name}</span>
                        </div>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="tabular-nums text-[19px] font-bold text-[#E2B866]">
                        {formatSilver(listing.price_silver, language)}
                      </div>
                      <div className="text-[11px] font-medium text-[#8E8E93]">
                        silver
                      </div>
                    </div>
                  </div>

                  {listing.description && (
                    <p className="whitespace-pre-wrap border-t border-white/[0.06] pt-3 text-[13px] leading-relaxed text-[#D4D4D8]">
                      {listing.description}
                    </p>
                  )}
                </div>

                {/* Footer Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-white/[0.015] px-5 py-3">
                  <div className="flex items-center gap-3">
                    <span className="tabular-nums text-[11.5px] text-[#8E8E93]">
                      {listing.created_at_utc} UTC
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedComments((prev) => ({
                          ...prev,
                          [listing.id]: !prev[listing.id],
                        }))
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium transition-colors ${
                        isCommentsOpen || commentCount > 0
                          ? "text-[#FAFAFA] hover:bg-white/[0.06]"
                          : "text-[#98989F] hover:bg-white/[0.05] hover:text-[#FAFAFA]"
                      }`}
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[#E2B866]" />
                      <span className="tabular-nums">
                        {isEs ? "Ofertas" : "Offers"}
                        {commentCount > 0 ? ` (${commentCount})` : ""}
                      </span>
                      {isCommentsOpen ? (
                        <ChevronUp className="h-3 w-3 text-[#8E8E93]" />
                      ) : (
                        <ChevronDown className="h-3 w-3 text-[#8E8E93]" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyWhisper(listing)}
                      className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px]"
                    >
                      {isCopied ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#34D399]" />
                          <span>{t.copied}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>
                            {isEs ? "Copiar susurro" : "Copy whisper"}
                          </span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteListing(listing.id)}
                      title={isEs ? "Eliminar anuncio" : "Remove listing"}
                      className="rounded-lg border border-white/[0.08] p-1.5 text-[#8E8E93] transition-colors hover:border-[#F87171]/30 hover:bg-[#F87171]/10 hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Expandable Comments / Offers Drawer (persisted in SQLite) */}
                {isCommentsOpen && (
                  <div className="wl-animate-fade space-y-3 border-t border-white/[0.06] bg-white/[0.02] px-5 py-4">
                    {listing.comments.length === 0 ? (
                      <p className="text-[12.5px] text-[#8E8E93]">
                        {isEs
                          ? "Aún no hay comentarios ni ofertas. Deja la primera propuesta abajo."
                          : "No comments or offers yet. Leave the first offer below."}
                      </p>
                    ) : (
                      <div className="divide-y divide-white/[0.06]">
                        {listing.comments.map((cmt) => (
                          <div
                            key={cmt.id}
                            className="flex items-start justify-between gap-3 py-2.5 first:pt-0"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                                <span className="font-semibold text-[#FAFAFA]">
                                  {cmt.author_name}
                                </span>
                                {cmt.offer_silver !== null &&
                                  cmt.offer_silver > 0 && (
                                    <span className="tabular-nums rounded-md border border-[#E2B866]/30 bg-[#E2B866]/12 px-2 py-0.5 text-[11px] font-semibold text-[#E2B866]">
                                      {formatSilver(cmt.offer_silver, language)}{" "}
                                      silver
                                    </span>
                                  )}
                                <span className="tabular-nums text-[11px] text-[#71717A]">
                                  {cmt.created_at_utc} UTC
                                </span>
                              </div>
                              {cmt.message && (
                                <p className="whitespace-pre-wrap text-[12.5px] leading-snug text-[#D4D4D8]">
                                  {cmt.message}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void handleDeleteComment(listing.id, cmt.id)
                              }
                              aria-label={isEs ? "Borrar" : "Delete"}
                              className="shrink-0 rounded p-1 text-[#71717A] transition-colors hover:text-[#F87171]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <form
                      onSubmit={(e) => void handleAddComment(e, listing.id)}
                      className="space-y-2 border-t border-white/[0.06] pt-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="w-44">
                          <SilverInput
                            value={draftOffer}
                            onChange={(val) =>
                              setOfferSilverByListing((prev) => ({
                                ...prev,
                                [listing.id]: val,
                              }))
                            }
                            language={language}
                            placeholder={
                              isEs ? "Oferta (opcional)" : "Offer (optional)"
                            }
                            suffixLabel="silver"
                            suffixClassName="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[10px] font-semibold uppercase tracking-wider text-[#8E8E93]"
                            className="wl-input tabular-nums w-full rounded-lg py-1.5 pr-12 pl-2.5 text-[12.5px] font-semibold text-[#E2B866]"
                            ariaLabel={
                              isEs ? "Oferta en silver" : "Offer in silver"
                            }
                          />
                        </div>
                        <input
                          value={draftMsg}
                          onChange={(e) =>
                            setCommentTextByListing((prev) => ({
                              ...prev,
                              [listing.id]: e.target.value,
                            }))
                          }
                          placeholder={
                            isEs
                              ? "Escribe una oferta o comentario..."
                              : "Write an offer or comment..."
                          }
                          className="wl-input min-w-[180px] flex-1 rounded-lg px-3 py-1.5 text-[12.5px]"
                        />
                        <button
                          type="submit"
                          disabled={!draftMsg.trim() && draftOffer <= 0}
                          className="wl-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>{isEs ? "Enviar" : "Send"}</span>
                        </button>
                      </div>
                    </form>
                  </div>
                )}
              </Panel>
            );
          })}
        </div>
      )}

      {/* Create Listing Modal (uniform frosted translucency over blurred Albion backdrop) */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="wl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div className="wl-modal-surface wl-animate-card w-full max-w-[540px] overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
              <div className="flex items-center gap-2">
                <Tag className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[15px] font-semibold text-[#FAFAFA]">
                  {isEs ? "Nuevo anuncio" : "New listing"} ·{" "}
                  {serverLabel(server, language)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-[#8E8E93] hover:bg-white/[0.06] hover:text-[#FAFAFA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handlePublish(e)}
              className="space-y-4 p-5"
            >
              {/* Sell / Buy Toggle */}
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] p-1">
                <button
                  type="button"
                  onClick={() => setDraftKind("sell")}
                  className={`rounded-lg py-2 text-[13px] font-semibold transition-colors ${
                    draftKind === "sell"
                      ? "bg-[#34D399] text-[#08080A]"
                      : "text-[#98989F] hover:text-[#FAFAFA]"
                  }`}
                >
                  {isEs ? "Vendo" : "Selling"}
                </button>
                <button
                  type="button"
                  onClick={() => setDraftKind("buy")}
                  className={`rounded-lg py-2 text-[13px] font-semibold transition-colors ${
                    draftKind === "buy"
                      ? "bg-[#E2B866] text-[#08080A]"
                      : "text-[#98989F] hover:text-[#FAFAFA]"
                  }`}
                >
                  {isEs ? "Compro" : "Buying"}
                </button>
              </div>

              {/* Item Picker */}
              <div ref={searchRef} className="relative">
                <label className="mb-1.5 block text-[12px] font-medium text-[#98989F]">
                  {isEs ? "Objeto" : "Item"}
                </label>
                {selectedCatalogItem ? (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.12] bg-white/[0.04] p-2.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <AlbionItemIcon
                        itemId={buildEnchantedItemId(
                          selectedCatalogItem.item_id,
                          effectiveDraftEnchant,
                        )}
                        quality={effectiveDraftQuality}
                        size={36}
                        alt={
                          isEs
                            ? selectedCatalogItem.name_es
                            : selectedCatalogItem.name_en
                        }
                      />
                      <span className="truncate text-[13.5px] font-semibold text-[#FAFAFA]">
                        {isEs
                          ? selectedCatalogItem.name_es
                          : selectedCatalogItem.name_en}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCatalogItem(null);
                        setDraftSearch("");
                        setDraftEnchant(0);
                        setDraftQuality(1);
                      }}
                      className="rounded-lg p-1 text-[#8E8E93] hover:text-[#FAFAFA]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <>
                    <div ref={draftInputWrapRef} className="relative">
                      <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[#8E8E93]" />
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
                        className="wl-input w-full rounded-xl py-2 pr-3 pl-9 text-[13.5px]"
                      />
                    </div>
                    {draftDropdownPortal}
                  </>
                )}
              </div>

              {/* Enchant, Quality, Qty, City */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 flex items-center gap-1 text-[11.5px] font-medium text-[#98989F]">
                    <span>{t.enchantLabel}</span>
                    {!draftSupportsEnchant && (
                      <Lock className="h-3 w-3 text-[#71717A]" />
                    )}
                  </label>
                  <select
                    value={effectiveDraftEnchant}
                    disabled={!draftSupportsEnchant}
                    onChange={(e) => setDraftEnchant(Number(e.target.value))}
                    title={
                      !draftSupportsEnchant ? t.enchantLockedNote : undefined
                    }
                    className="wl-input tabular-nums w-full rounded-xl px-2.5 py-2 text-[13px]"
                  >
                    {draftSupportsEnchant ? (
                      [0, 1, 2, 3, 4].map((lvl) => (
                        <option key={lvl} value={lvl}>
                          .{lvl}
                        </option>
                      ))
                    ) : (
                      <option value={0}>.0</option>
                    )}
                  </select>
                </div>

                <div>
                  <label className="mb-1 flex items-center gap-1 text-[11.5px] font-medium text-[#98989F]">
                    <span>{t.qualityLabel}</span>
                    {!draftSupportsQuality && (
                      <Lock className="h-3 w-3 text-[#71717A]" />
                    )}
                  </label>
                  <select
                    value={effectiveDraftQuality}
                    disabled={!draftSupportsQuality}
                    onChange={(e) => setDraftQuality(Number(e.target.value))}
                    title={
                      !draftSupportsQuality ? t.qualityFixedNote : undefined
                    }
                    className="wl-input w-full rounded-xl px-2.5 py-2 text-[13px]"
                  >
                    {draftSupportsQuality ? (
                      QUALITIES.map((q) => (
                        <option key={q} value={q}>
                          {qualityLabel(q, language)}
                        </option>
                      ))
                    ) : (
                      <option value={1}>{qualityLabel(1, language)}</option>
                    )}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[#98989F]">
                    {isEs ? "Cantidad" : "Quantity"}
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={draftQty}
                    onChange={(e) =>
                      setDraftQty(
                        Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                      )
                    }
                    className="wl-input tabular-nums w-full rounded-xl px-2.5 py-2 text-[13px]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[#98989F]">
                    {isEs ? "Ciudad" : "City"}
                  </label>
                  <select
                    value={draftCity}
                    onChange={(e) => setDraftCity(e.target.value)}
                    className="wl-input w-full rounded-xl px-2.5 py-2 text-[13px]"
                  >
                    {CITIES.map((city) => (
                      <option key={city} value={city}>
                        {city}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Price */}
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-[#98989F]">
                  {isEs ? "Precio (silver)" : "Price (silver)"}
                </label>
                <SilverInput
                  value={draftPrice}
                  onChange={setDraftPrice}
                  language={language}
                  placeholder={isEs ? "1.500.000" : "1,500,000"}
                  suffixLabel="silver"
                  suffixClassName="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[11px] font-semibold uppercase tracking-wider text-[#98989F]"
                  className="wl-input tabular-nums w-full rounded-xl py-2.5 pr-16 pl-3.5 text-[15px] font-bold text-[#E2B866]"
                  ariaLabel={isEs ? "Precio (silver)" : "Price (silver)"}
                />
              </div>

              {/* Real Multiline Description Textarea */}
              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-[#98989F]">
                  {isEs
                    ? "Descripción / Detalles (opcional)"
                    : "Description / Details (optional)"}
                </label>
                <textarea
                  value={draftDescription}
                  onChange={(e) => setDraftDescription(e.target.value)}
                  rows={3}
                  placeholder={
                    isEs
                      ? "Ej: Precio negociable, entrego en Caerleon o acepto intercambio..."
                      : "e.g. Negotiable price, meeting in Caerleon or open to item trades..."
                  }
                  className="wl-input w-full resize-y rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="wl-btn-secondary rounded-xl px-4 py-2 text-[13px]"
                >
                  {isEs ? "Cancelar" : "Cancel"}
                </button>
                <button
                  type="submit"
                  disabled={!selectedCatalogItem || draftPrice <= 0}
                  className="wl-btn-primary rounded-xl px-4 py-2 text-[13.5px]"
                >
                  {isEs ? "Publicar" : "Publish"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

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
  Copy,
  Lock,
  MapPin,
  Plus,
  Search,
  Store,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { SilverInput } from "./SilverInput";
import { Panel } from "./ui";
import {
  buildEnchantedItemId,
  itemSupportsEnchantment,
  itemSupportsQuality,
} from "../lib/albionItems";
import { formatSilver, qualityLabel, serverLabel, TEXT } from "../lib/i18n";
import { api, copyToClipboard } from "../lib/tauri";
import type { AlbionServer, CatalogItem, Language } from "../types/pandora";

interface MarketplaceBoardProps {
  language: Language;
  server: AlbionServer;
  playerName: string | null;
  onNotify: (msg: string) => void;
}

type ListingKind = "sell" | "buy";

interface P2PListing {
  id: string;
  server: AlbionServer;
  kind: ListingKind;
  itemId: string;
  itemNameEs: string;
  itemNameEn: string;
  enchantment: number;
  quality: number;
  supportsQuality: boolean;
  quantity: number;
  priceSilver: number;
  city: string;
  sellerName: string;
  note: string;
  createdAtUtc: string;
}

interface DropdownRect {
  top: number;
  left: number;
  width: number;
}

const STORAGE_KEY = "pandora_marketplace_listings_v1";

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

function loadListings(): P2PListing[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as P2PListing[]) : [];
  } catch {
    return [];
  }
}

function saveListings(listings: P2PListing[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(listings));
  } catch {
    /* ignore quota issues */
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

  const [listings, setListings] = useState<P2PListing[]>(() => loadListings());
  const [kindFilter, setKindFilter] = useState<"all" | ListingKind>("all");
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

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
  const [draftNote, setDraftNote] = useState("");

  const searchRef = useRef<HTMLDivElement>(null);
  const draftInputWrapRef = useRef<HTMLDivElement>(null);
  const draftPortalRef = useRef<HTMLDivElement>(null);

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
        const matchEs = l.itemNameEs.toLowerCase().includes(q);
        const matchEn = l.itemNameEn.toLowerCase().includes(q);
        const matchSeller = l.sellerName.toLowerCase().includes(q);
        const matchNote = l.note.toLowerCase().includes(q);
        if (!matchEs && !matchEn && !matchSeller && !matchNote) return false;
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
    setSelectedCatalogItem(item);
    setDraftDropdown(false);
    const canEnch =
      item.supports_enchantment !== false &&
      itemSupportsEnchantment(item.item_id);
    const canQual =
      item.supports_quality !== false && itemSupportsQuality(item.item_id);
    if (!canEnch) {
      setDraftEnchant(0);
    }
    if (!canQual) {
      setDraftQuality(1);
    }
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
    setDraftNote("");
  }

  function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCatalogItem || draftPrice <= 0) return;

    const effectiveId = buildEnchantedItemId(
      selectedCatalogItem.item_id,
      effectiveDraftEnchant,
    );
    const listing: P2PListing = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      server,
      kind: draftKind,
      itemId: effectiveId,
      itemNameEs: selectedCatalogItem.name_es,
      itemNameEn: selectedCatalogItem.name_en,
      enchantment: effectiveDraftEnchant,
      quality: effectiveDraftQuality,
      supportsQuality: draftSupportsQuality,
      quantity: Math.max(1, Math.trunc(draftQty || 1)),
      priceSilver: Math.max(1, Math.trunc(draftPrice)),
      city: draftCity,
      sellerName: playerName?.trim() || (isEs ? "Jugador" : "Player"),
      note: draftNote.trim(),
      createdAtUtc: new Date().toISOString().slice(0, 16).replace("T", " "),
    };

    const next = [listing, ...listings];
    setListings(next);
    saveListings(next);
    resetDraft();
    setCreateOpen(false);
    onNotify(isEs ? "Anuncio publicado." : "Listing published.");
  }

  function handleDeleteListing(id: string) {
    const next = listings.filter((l) => l.id !== id);
    setListings(next);
    saveListings(next);
    onNotify(isEs ? "Anuncio eliminado." : "Listing removed.");
  }

  async function handleCopyWhisper(listing: P2PListing) {
    const itemLabel = isEs ? listing.itemNameEs : listing.itemNameEn;
    const ench = listing.enchantment > 0 ? ` .${listing.enchantment}` : "";
    const msg = isEs
      ? `/w ${listing.sellerName} Hola, me interesa tu anuncio de ${listing.quantity}x ${itemLabel}${ench} en ${listing.city} (${formatSilver(listing.priceSilver, language)} silver).`
      : `/w ${listing.sellerName} Hi, interested in your ${listing.quantity}x ${itemLabel}${ench} in ${listing.city} (${formatSilver(listing.priceSilver, language)} silver).`;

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
            style={{
              position: "fixed",
              top: draftDropdownRect.top,
              left: draftDropdownRect.left,
              width: draftDropdownRect.width,
            }}
            className="z-[90] max-h-56 overflow-y-auto rounded-xl border border-white/[0.14] bg-[#111113] p-1 shadow-[0_24px_64px_rgba(0,0,0,0.9)]"
          >
            {draftMatches.map((item) => {
              const label = isEs ? item.name_es : item.name_en;
              return (
                <button
                  key={item.item_id}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectDraftItem(item);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] text-[#FAFAFA] hover:bg-white/[0.06]"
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
                    <span className="tabular-nums rounded border border-white/[0.08] bg-[#08080A] px-1.5 py-0.5 text-[11px] text-[#98989F]">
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
      {/* Top Filter & Publish Bar */}
      <Panel className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Kind Filter Pills */}
            <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#08080A]/80 p-1">
              {(
                [
                  [
                    "all",
                    isEs
                      ? `Todos (${serverListings.length})`
                      : `All (${serverListings.length})`,
                  ],
                  ["sell", isEs ? `Vendo (${sellCount})` : `Selling (${sellCount})`],
                  ["buy", isEs ? `Compro (${buyCount})` : `Buying (${buyCount})`],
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

      {/* Listings Grid or Clean Empty Board */}
      {filteredListings.length === 0 ? (
        <Panel className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#E2B866]/25 bg-[#E2B866]/10">
            <Store className="h-6 w-6 text-[#E2B866]" />
          </div>
          <h3 className="text-[17px] font-semibold tracking-tight text-[#FAFAFA]">
            {serverListings.length === 0
              ? isEs
                ? `Marketplace de ${serverLabel(server, language)}`
                : `${serverLabel(server, language)} Marketplace`
              : isEs
                ? "Sin anuncios con este filtro"
                : "No listings match this filter"}
          </h3>
          <p className="mt-1.5 max-w-md text-[13.5px] leading-relaxed text-[#98989F]">
            {serverListings.length === 0
              ? isEs
                ? "Publica los objetos que vendes o buscas para cerrar tratos directos entre jugadores sin tasas de subasta."
                : "Post items you are buying or selling to trade directly with other players without market fees."
              : isEs
                ? "Prueba a cambiar de ciudad o limpia la búsqueda para ver todos los anuncios activos."
                : "Try switching cities or clearing your search to view all active listings."}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {serverListings.length > 0 && (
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
            )}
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
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {filteredListings.map((listing) => {
            const isSell = listing.kind === "sell";
            const displayName = isEs ? listing.itemNameEs : listing.itemNameEn;
            const isCopied = copiedId === listing.id;
            return (
              <Panel
                key={listing.id}
                className="flex flex-col justify-between gap-4 p-4 transition-colors hover:border-white/[0.15]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <AlbionItemIcon
                      itemId={listing.itemId}
                      quality={listing.quality}
                      size={46}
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
                        <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-[#98989F]">
                          <MapPin className="h-3 w-3" />
                          {listing.city}
                        </span>
                      </div>
                      <h4 className="mt-1 truncate text-[14.5px] font-semibold text-[#FAFAFA]">
                        {displayName}
                        {listing.enchantment > 0
                          ? ` .${listing.enchantment}`
                          : ""}
                      </h4>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[#98989F]">
                        <span className="tabular-nums font-medium text-[#FAFAFA]">
                          ×{listing.quantity}
                        </span>
                        {listing.supportsQuality && (
                          <>
                            <span>·</span>
                            <span>
                              {qualityLabel(listing.quality, language)}
                            </span>
                          </>
                        )}
                        <span>·</span>
                        <span>{listing.sellerName}</span>
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <div className="tabular-nums text-[18px] font-bold text-[#E2B866]">
                      {formatSilver(listing.priceSilver, language)}
                    </div>
                    <div className="text-[11px] font-medium text-[#98989F]">
                      silver
                    </div>
                  </div>
                </div>

                {listing.note && (
                  <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[12.5px] text-[#A1A1AA]">
                    {listing.note}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
                  <span className="tabular-nums text-[11.5px] text-[#8E8E93]">
                    {listing.createdAtUtc} UTC
                  </span>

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
                      onClick={() => handleDeleteListing(listing.id)}
                      title={isEs ? "Eliminar anuncio" : "Remove listing"}
                      className="rounded-lg border border-white/[0.08] p-1.5 text-[#8E8E93] transition-colors hover:border-[#F87171]/30 hover:bg-[#F87171]/10 hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      {/* Create Listing Modal */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
        >
          <div className="wl-animate-card w-full max-w-[520px] overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0B0B0E] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Tag className="h-4 w-4 text-[#E2B866]" />
                <span className="text-[14.5px] font-semibold text-[#FAFAFA]">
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

            <form onSubmit={handlePublish} className="space-y-4 p-5">
              {/* Sell / Buy Toggle */}
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-[#111113] p-1">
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
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.12] bg-[#141418] p-2.5">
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

              {/* Enchant, Quality, Qty, City (enforcing real Albion item rules) */}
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

              {/* Price (SilverInput with live separators, zero step validation errors) + Optional Note */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    suffixClassName="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-semibold uppercase tracking-wider text-[#98989F]"
                    className="wl-input tabular-nums w-full rounded-xl py-2 pr-14 pl-3 text-[14px] font-bold text-[#E2B866]"
                    ariaLabel={isEs ? "Precio (silver)" : "Price (silver)"}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[#98989F]">
                    {isEs ? "Nota (opcional)" : "Note (optional)"}
                  </label>
                  <input
                    value={draftNote}
                    onChange={(e) => setDraftNote(e.target.value)}
                    placeholder={
                      isEs ? "Ej: Precio negociable" : "e.g. Negotiable"
                    }
                    className="wl-input w-full rounded-xl px-3 py-2 text-[13px]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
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

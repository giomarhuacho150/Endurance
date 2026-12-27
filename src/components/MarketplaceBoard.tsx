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
  CheckCircle2,
  Copy,
  Lock,
  MapPin,
  MessageCircle,
  MessageSquare,
  Package,
  Plus,
  Search,
  Send,
  Trash2,
  User,
  X,
} from "lucide-react";
import { AlbionItemIcon } from "./AlbionItemIcon";
import { ChestIcon } from "./ChestIcon";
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
import {
  formatListingForDiscord,
  inferMarketplaceCategory,
  LOOT_TAB_ITEM_ID,
  marketplaceRepo,
  type MarketplaceCategory,
  type MarketplaceListing,
  type MarketplaceListingKind,
} from "../lib/marketplaceRepo";
import { loadPlayerShowcase } from "../lib/profileShowcase";
import { api, copyToClipboard } from "../lib/tauri";
import type {
  AlbionServer,
  CatalogItem,
  Language,
  MarketplaceCommentRecord,
} from "../types/pandora";

interface MarketplaceBoardProps {
  language: Language;
  server: AlbionServer;
  playerName: string | null;
  onNotify: (msg: string) => void;
}

interface DropdownRect {
  top: number;
  left: number;
  width: number;
}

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

const CATEGORIES: readonly {
  id: MarketplaceCategory;
  labelEs: string;
  labelEn: string;
}[] = [
  { id: "all", labelEs: "Todo", labelEn: "All" },
  { id: "weapons", labelEs: "Armas", labelEn: "Weapons" },
  { id: "armor", labelEs: "Armaduras", labelEn: "Armor" },
  { id: "mounts", labelEs: "Monturas", labelEn: "Mounts" },
  { id: "accessories", labelEs: "Accesorios", labelEn: "Accessories" },
  { id: "resources", labelEs: "Recursos", labelEn: "Resources" },
  { id: "loot_tabs", labelEs: "Tabs de Loot", labelEn: "Loot Tabs" },
];

const PREVIEW_STOREFRONT_CARDS: readonly {
  id: string;
  kind: MarketplaceListingKind;
  item_id: string;
  item_name_es: string;
  item_name_en: string;
  enchantment: number;
  quality: number;
  quantity: number;
  price_silver: number;
}[] = [
  {
    id: "preview-1",
    kind: "sell",
    item_id: "T8_2H_CLEAVER_HELL@3",
    item_name_es: "Espada tallada del anciano",
    item_name_en: "Elder's Carving Sword",
    enchantment: 3,
    quality: 4,
    quantity: 1,
    price_silver: 14_500_000,
  },
  {
    id: "preview-2",
    kind: "sell",
    item_id: "T8_MOUNT_MAMMOTH_TRANSPORT",
    item_name_es: "Mamut de transporte",
    item_name_en: "Transport Mammoth",
    enchantment: 0,
    quality: 3,
    quantity: 1,
    price_silver: 225_000_000,
  },
  {
    id: "preview-3",
    kind: "buy",
    item_id: "T8_2H_AXE_AVALON@2",
    item_name_es: "Romperreinos del anciano",
    item_name_en: "Elder's Realmbreaker",
    enchantment: 2,
    quality: 3,
    quantity: 2,
    price_silver: 9_800_000,
  },
  {
    id: "preview-4",
    kind: "sell",
    item_id: LOOT_TAB_ITEM_ID,
    item_name_es: "Tab de Loot Avaloniana T8",
    item_name_en: "T8 Avalonian Loot Tab",
    enchantment: 0,
    quality: 1,
    quantity: 1,
    price_silver: 42_000_000,
  },
  {
    id: "preview-5",
    kind: "sell",
    item_id: "T8_2H_HOLYSTAFF_HELL@3",
    item_name_es: "Bastón caído del anciano",
    item_name_en: "Elder's Fallen Staff",
    enchantment: 3,
    quality: 4,
    quantity: 1,
    price_silver: 12_200_000,
  },
  {
    id: "preview-6",
    kind: "buy",
    item_id: "T8_ARMOR_PLATE_AVALON@2",
    item_name_es: "Armadura del valor",
    item_name_en: "Armor of Valor",
    enchantment: 2,
    quality: 3,
    quantity: 3,
    price_silver: 8_400_000,
  },
  {
    id: "preview-7",
    kind: "sell",
    item_id: "T8_CAPEITEM_FW_MARTLOCK@3",
    item_name_es: "Capa de Martlock",
    item_name_en: "Martlock Cape",
    enchantment: 3,
    quality: 4,
    quantity: 1,
    price_silver: 4_100_000,
  },
  {
    id: "preview-8",
    kind: "sell",
    item_id: "T8_BAG@3",
    item_name_es: "Bolsa del anciano",
    item_name_en: "Elder's Bag",
    enchantment: 3,
    quality: 5,
    quantity: 1,
    price_silver: 5_900_000,
  },
];

function enchantmentStageGradient(enchantment: number): string {
  switch (enchantment) {
    case 4:
      return "radial-gradient(circle at 50% 48%, rgba(212,180,117,0.16) 0%, rgba(17,17,19,0.2) 58%, #0E0E11 100%)";
    case 1:
    case 2:
    case 3:
      return "radial-gradient(circle at 50% 48%, rgba(255,255,255,0.08) 0%, rgba(17,17,19,0.2) 58%, #0E0E11 100%)";
    default:
      return "radial-gradient(circle at 50% 48%, rgba(255,255,255,0.045) 0%, rgba(17,17,19,0.2) 60%, #0E0E11 100%)";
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

  const [listings, setListings] = useState<MarketplaceListing[]>([]);
  const [categoryFilter, setCategoryFilter] =
    useState<MarketplaceCategory>("all");
  const [kindFilter, setKindFilter] = useState<"all" | MarketplaceListingKind>(
    "all",
  );
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [enchantFilter, setEnchantFilter] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Active Forum Modal (Click-to-Open Negotiation Thread)
  const [activeListingId, setActiveListingId] = useState<string | null>(null);
  const [forumRefPrice, setForumRefPrice] = useState<{
    price: number;
    city: string;
  } | null>(null);
  const [replyText, setReplyText] = useState("");
  const [replyOfferSilver, setReplyOfferSilver] = useState<number>(0);
  const [postingReply, setPostingReply] = useState(false);

  // Create Listing Modal State
  const [createOpen, setCreateOpen] = useState(false);
  const [draftKind, setDraftKind] = useState<MarketplaceListingKind>("sell");
  const [draftIsLootTab, setDraftIsLootTab] = useState(false);
  const [draftLootTabName, setDraftLootTabName] = useState("");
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

  const loadListings = useCallback(async () => {
    const rows = await marketplaceRepo.listListings();
    setListings(rows);
  }, []);

  useEffect(() => {
    void loadListings();
  }, [loadListings]);

  const activeListing = useMemo(
    () => listings.find((l) => l.id === activeListingId) ?? null,
    [listings, activeListingId],
  );

  // Escape closes modals
  useEffect(() => {
    if (!createOpen && !activeListingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (createOpen) setCreateOpen(false);
        else setActiveListingId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen, activeListingId]);

  // Fetch cached AODP market reference price when opening a listing forum
  useEffect(() => {
    if (!activeListing || activeListing.item_id === LOOT_TAB_ITEM_ID) {
      setForumRefPrice(null);
      return;
    }
    let active = true;
    api
      .fetchMarketPrices({
        server: activeListing.server,
        item_ids: [activeListing.item_id],
        locations: [
          activeListing.city,
          ...CITIES.filter((c) => c !== activeListing.city),
        ],
        quality: activeListing.supports_quality ? activeListing.quality : 1,
        force_refresh: false,
        cache_only: true,
      })
      .then((res) => {
        if (!active) return;
        const item = res.items[0];
        if (!item) {
          setForumRefPrice(null);
          return;
        }
        const cityQuote = item.quotes.find(
          (q) => q.city === activeListing.city && q.sell_price_min > 0,
        );
        if (cityQuote) {
          setForumRefPrice({
            price: cityQuote.sell_price_min * Math.max(1, activeListing.quantity),
            city: cityQuote.city,
          });
          return;
        }
        if (item.cheapest_sell_price > 0 && item.cheapest_sell_city) {
          setForumRefPrice({
            price:
              item.cheapest_sell_price * Math.max(1, activeListing.quantity),
            city: item.cheapest_sell_city,
          });
          return;
        }
        setForumRefPrice(null);
      })
      .catch(() => {
        if (active) setForumRefPrice(null);
      });
    return () => {
      active = false;
    };
  }, [activeListing]);

  function openCreateModal() {
    const profilePrefs = loadPlayerShowcase(playerName);
    setDraftDiscord((prev) => prev || profilePrefs.discord);
    setDraftSocial((prev) => prev || profilePrefs.social);
    setCreateOpen(true);
  }

  const draftSupportsEnchant = useMemo(() => {
    if (draftIsLootTab || !selectedCatalogItem) return false;
    return (
      selectedCatalogItem.supports_enchantment !== false &&
      itemSupportsEnchantment(selectedCatalogItem.item_id)
    );
  }, [draftIsLootTab, selectedCatalogItem]);

  const draftSupportsQuality = useMemo(() => {
    if (draftIsLootTab || !selectedCatalogItem) return false;
    return (
      selectedCatalogItem.supports_quality !== false &&
      itemSupportsQuality(selectedCatalogItem.item_id)
    );
  }, [draftIsLootTab, selectedCatalogItem]);

  const effectiveDraftEnchant = draftSupportsEnchant ? draftEnchant : 0;
  const effectiveDraftQuality = draftSupportsQuality ? draftQuality : 1;

  // Cached market reference price in Create Listing modal
  useEffect(() => {
    if (!createOpen || draftIsLootTab || !selectedCatalogItem) {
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
    draftIsLootTab,
    selectedCatalogItem,
    effectiveDraftEnchant,
    effectiveDraftQuality,
    draftCity,
    server,
  ]);

  // Item autocomplete in Create Listing modal
  useEffect(() => {
    if (!createOpen || draftIsLootTab) return;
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
  }, [draftSearch, draftTier, createOpen, draftIsLootTab]);

  const showDraftPortal =
    createOpen &&
    !draftIsLootTab &&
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

  const categoryCounts = useMemo(() => {
    const counts: Record<MarketplaceCategory, number> = {
      all: serverListings.length,
      weapons: 0,
      armor: 0,
      mounts: 0,
      accessories: 0,
      resources: 0,
      loot_tabs: 0,
    };
    for (const l of serverListings) {
      counts[l.category] = (counts[l.category] ?? 0) + 1;
    }
    return counts;
  }, [serverListings]);

  const filteredListings = useMemo(() => {
    const q = query.trim().toLowerCase();
    return serverListings.filter((l) => {
      if (categoryFilter !== "all" && l.category !== categoryFilter) {
        return false;
      }
      if (kindFilter !== "all" && l.kind !== kindFilter) return false;
      if (cityFilter !== "all" && l.city !== cityFilter) return false;
      if (tierFilter !== null && l.tier !== tierFilter) return false;
      if (enchantFilter !== null && l.enchantment !== enchantFilter) {
        return false;
      }
      if (q) {
        const matchEs = l.item_name_es.toLowerCase().includes(q);
        const matchEn = l.item_name_en.toLowerCase().includes(q);
        const matchSeller = l.seller_name.toLowerCase().includes(q);
        const matchDesc = l.description.toLowerCase().includes(q);
        if (!matchEs && !matchEn && !matchSeller && !matchDesc) return false;
      }
      return true;
    });
  }, [
    serverListings,
    categoryFilter,
    kindFilter,
    cityFilter,
    tierFilter,
    enchantFilter,
    query,
  ]);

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
    setDraftIsLootTab(false);
    setDraftLootTabName("");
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
    if (draftPrice <= 0) return;
    if (draftIsLootTab) {
      if (!draftLootTabName.trim()) return;
    } else if (!selectedCatalogItem) {
      return;
    }

    const effectiveId = draftIsLootTab
      ? LOOT_TAB_ITEM_ID
      : buildEnchantedItemId(
          selectedCatalogItem!.item_id,
          effectiveDraftEnchant,
        );

    const saved = await marketplaceRepo.createListing({
      server,
      kind: draftKind,
      category: draftIsLootTab
        ? "loot_tabs"
        : inferMarketplaceCategory(effectiveId),
      item_id: effectiveId,
      item_name_es: draftIsLootTab
        ? draftLootTabName.trim()
        : selectedCatalogItem!.name_es,
      item_name_en: draftIsLootTab
        ? draftLootTabName.trim()
        : selectedCatalogItem!.name_en,
      enchantment: draftIsLootTab ? 0 : effectiveDraftEnchant,
      quality: draftIsLootTab ? 1 : effectiveDraftQuality,
      supports_quality: !draftIsLootTab && draftSupportsQuality,
      quantity: Math.max(1, Math.trunc(draftQty || 1)),
      price_silver: Math.max(1, Math.trunc(draftPrice)),
      city: draftCity,
      seller_name: playerName?.trim() || (isEs ? "Jugador" : "Player"),
      seller_discord: draftDiscord.trim(),
      seller_social: draftSocial.trim(),
      description: draftDescription.trim(),
    });

    setListings((prev) => [saved, ...prev]);
    resetDraft();
    setCreateOpen(false);
    onNotify(isEs ? "Anuncio publicado." : "Listing published.");
  }

  async function handlePostReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeListing) return;
    const msg = replyText.trim();
    const offer = replyOfferSilver > 0 ? Math.trunc(replyOfferSilver) : null;
    if (!msg && offer === null) return;

    setPostingReply(true);
    try {
      const comment = await marketplaceRepo.addComment({
        listing_id: activeListing.id,
        author_name: playerName?.trim() || (isEs ? "Jugador" : "Player"),
        offer_silver: offer,
        message:
          msg ||
          (isEs
            ? `Ofrezco ${formatSilver(offer!, language)} silver.`
            : `Offering ${formatSilver(offer!, language)} silver.`),
      });
      setListings((prev) =>
        prev.map((l) =>
          l.id === activeListing.id
            ? { ...l, comments: [...l.comments, comment] }
            : l,
        ),
      );
      setReplyText("");
      setReplyOfferSilver(0);
    } catch (err) {
      onNotify(String(err));
    } finally {
      setPostingReply(false);
    }
  }

  async function handleAcceptOffer(comment: MarketplaceCommentRecord) {
    if (!activeListing) return;
    const updated = await marketplaceRepo.acceptOffer(activeListing.id, comment);
    if (updated) {
      setListings((prev) =>
        prev.map((l) => (l.id === updated.id ? updated : l)),
      );
    }
    onNotify(
      isEs
        ? `Oferta de ${comment.author_name} aceptada. Trato cerrado.`
        : `Accepted offer from ${comment.author_name}. Deal closed.`,
    );
  }

  async function handleToggleStatus() {
    if (!activeListing) return;
    const nextStatus = activeListing.status === "open" ? "closed" : "open";
    const updated = await marketplaceRepo.setListingStatus(
      activeListing.id,
      nextStatus,
    );
    if (updated) {
      setListings((prev) =>
        prev.map((l) => (l.id === updated.id ? updated : l)),
      );
    }
    onNotify(
      nextStatus === "closed"
        ? isEs
          ? "Anuncio cerrado."
          : "Listing closed."
        : isEs
          ? "Anuncio reabierto."
          : "Listing reopened.",
    );
  }

  async function handleDeleteListing(id: string) {
    await marketplaceRepo.deleteListing(id);
    setListings((prev) => prev.filter((l) => l.id !== id));
    if (activeListingId === id) setActiveListingId(null);
    onNotify(isEs ? "Anuncio eliminado." : "Listing removed.");
  }

  async function handleDeleteComment(listingId: string, commentId: string) {
    await marketplaceRepo.deleteComment(listingId, commentId);
    setListings((prev) =>
      prev.map((l) =>
        l.id === listingId
          ? { ...l, comments: l.comments.filter((c) => c.id !== commentId) }
          : l,
      ),
    );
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

  async function handleCopyWhisper(
    targetName: string,
    listing: MarketplaceListing,
    agreedSilver?: number | null,
  ) {
    const itemLabel = isEs ? listing.item_name_es : listing.item_name_en;
    const ench = listing.enchantment > 0 ? ` .${listing.enchantment}` : "";
    const finalPrice = agreedSilver || listing.price_silver;
    const msg = isEs
      ? `/w ${targetName} Hola, cerramos el trato de ${listing.quantity}x ${itemLabel}${ench} en ${listing.city} (${formatSilver(finalPrice, language)} silver).`
      : `/w ${targetName} Hi, ready to close our trade for ${listing.quantity}x ${itemLabel}${ench} in ${listing.city} (${formatSilver(finalPrice, language)} silver).`;

    await copyWithFeedback(
      `w:${listing.id}:${targetName}`,
      msg,
      isEs ? "Susurro copiado para el chat." : "In-game whisper copied.",
    );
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

  const previewItemId = draftIsLootTab
    ? LOOT_TAB_ITEM_ID
    : selectedCatalogItem
      ? buildEnchantedItemId(selectedCatalogItem.item_id, effectiveDraftEnchant)
      : "";
  const previewTitle = draftIsLootTab
    ? draftLootTabName.trim() || (isEs ? "Tab de Loot" : "Loot Tab")
    : selectedCatalogItem
      ? isEs
        ? selectedCatalogItem.name_es
        : selectedCatalogItem.name_en
      : isEs
        ? "Selecciona un objeto"
        : "Select an item";

  const hasActiveFilters =
    categoryFilter !== "all" ||
    kindFilter !== "all" ||
    cityFilter !== "all" ||
    tierFilter !== null ||
    enchantFilter !== null ||
    query.trim().length > 0;

  const canPublish =
    draftPrice > 0 &&
    (draftIsLootTab
      ? draftLootTabName.trim().length > 0
      : Boolean(selectedCatalogItem));

  const forumPriceDiffPct = useMemo(() => {
    if (!activeListing || !forumRefPrice || forumRefPrice.price <= 0) {
      return null;
    }
    return (
      ((activeListing.price_silver - forumRefPrice.price) /
        forumRefPrice.price) *
      100
    );
  }, [activeListing, forumRefPrice]);

  const storefrontCards = useMemo(() => {
    if (filteredListings.length > 0) return filteredListings;
    return PREVIEW_STOREFRONT_CARDS.map((card) => ({
      ...card,
      server,
      supports_quality: card.item_id !== LOOT_TAB_ITEM_ID,
      city: "Caerleon",
      seller_name: "Pandora",
      description: "",
      created_at_utc: "",
      comments: [],
      category: inferMarketplaceCategory(card.item_id),
      tier: 8,
      status: "open" as const,
      accepted_comment_id: null,
      accepted_buyer_name: null,
      accepted_offer_silver: null,
      seller_discord: "",
      seller_social: "",
    }));
  }, [filteredListings, server]);

  return (
    <div className="relative min-h-[calc(100vh-140px)] pb-8">
      {/* Large Semitransparent Matte Overlay (En desarrollo · Próximamente en v1.1) */}
      <div className="wl-animate-fade absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-[#09090B]/62 p-4 backdrop-blur-[2px] sm:p-8">
        <div className="wl-animate-gate w-full max-w-xl rounded-2xl border border-white/[0.12] bg-[#111113]/92 px-7 py-9 text-center shadow-[0_28px_80px_rgba(0,0,0,0.78)] backdrop-blur-md sm:px-10 sm:py-11">
          <div className="inline-flex items-center gap-2 rounded-full border border-[#D4B475]/30 bg-[#D4B475]/10 px-3 py-1 text-[11.5px] font-semibold tracking-wide text-[#D4B475]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#D4B475]" />
            <span>
              {isEs ? "Próximamente en v1.1" : "Coming in v1.1"}
            </span>
          </div>

          <h2 className="font-display mt-4 text-[30px] font-bold leading-tight tracking-tight text-white sm:text-[34px]">
            {isEs ? "En desarrollo" : "In development"}
          </h2>

          <p className="mx-auto mt-3 max-w-md text-[14px] leading-relaxed text-zinc-400">
            {isEs
              ? "El escaparate visual y el foro de negociación en vivo entre jugadores abrirán en la versión 1.1. Podrás publicar equipo, monturas y tabs de loot, recibir ofertas y cerrar tratos directamente en tu servidor."
              : "The visual storefront and live player negotiation forum will open in v1.1. You will be able to list gear, mounts, and loot tabs, receive offers, and close trades directly on your server."}
          </p>

          <div className="mt-7 grid grid-cols-1 gap-2 border-t border-white/[0.08] pt-6 text-left sm:grid-cols-3">
            <div className="rounded-lg border border-white/[0.07] bg-[#161619]/85 px-3.5 py-2.5">
              <div className="text-[12px] font-semibold text-zinc-100">
                {isEs ? "Escaparate visual" : "Visual storefront"}
              </div>
              <div className="mt-0.5 text-[11.5px] text-zinc-500">
                {isEs ? "Filtros por tier, ciudad y encantamiento" : "Filters by tier, city, and enchant"}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.07] bg-[#161619]/85 px-3.5 py-2.5">
              <div className="text-[12px] font-semibold text-zinc-100">
                {isEs ? "Foro de ofertas" : "Live offers forum"}
              </div>
              <div className="mt-0.5 text-[11.5px] text-zinc-500">
                {isEs ? "Negociación directa entre jugadores" : "Direct player-to-player offers"}
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.07] bg-[#161619]/85 px-3.5 py-2.5">
              <div className="text-[12px] font-semibold text-zinc-100">
                {isEs ? "Tabs de loot" : "Loot tabs"}
              </div>
              <div className="mt-0.5 text-[11.5px] text-zinc-500">
                {isEs ? "Compra y venta por servidor" : "Buy and sell per server"}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Rendered Steam-Style Storefront Underneath (blurred, dimmed, non-interactive) */}
      <div
        aria-hidden="true"
        className="pointer-events-none select-none space-y-4 opacity-45 blur-sm"
      >
      <PageHeader
        title={t.navMarketplace}
        subtitle={
          isEs
            ? `Escaparate de anuncios e intercambios · ${serverLabel(server, language)}`
            : `Player showcase & trade negotiation board · ${serverLabel(server, language)}`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-zinc-500" />
              <input
                tabIndex={-1}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  isEs
                    ? "Buscar objeto o vendedor..."
                    : "Search item or seller..."
                }
                className="wl-input w-full rounded-md py-1.5 pr-7 pl-8 text-[12.5px]"
              />
              {query && (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setQuery("")}
                  aria-label={isEs ? "Limpiar" : "Clear"}
                  className="absolute top-2 right-2 text-zinc-500 hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              tabIndex={-1}
              onClick={openCreateModal}
              className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[13px]"
            >
              <Plus className="h-4 w-4" />
              <span>{isEs ? "Nuevo anuncio" : "New listing"}</span>
            </button>
          </div>
        }
      />

      {/* Minimalist Steam-Style Layout: 220px Left Slim Filter Rail | Right Clean Visual Grid */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
        {/* LEFT SLIM FILTER RAIL (220px) */}
        <aside className="space-y-5 rounded-xl border border-white/[0.08] bg-[#111113] p-4 lg:sticky lg:top-4">
          {/* Categories */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
              {isEs ? "Categorías" : "Categories"}
            </div>
            <div className="space-y-0.5">
              {CATEGORIES.map((cat) => {
                const active = categoryFilter === cat.id;
                const count = categoryCounts[cat.id] ?? 0;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setCategoryFilter(cat.id)}
                    className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                      active
                        ? "bg-[#161619] font-semibold text-white"
                        : "font-medium text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200"
                    }`}
                  >
                    <span className="truncate">
                      {isEs ? cat.labelEs : cat.labelEn}
                    </span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        active ? "text-zinc-300" : "text-zinc-600"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-white/[0.07]" />

          {/* Tipo: Todos / Vendo / Compro */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
              {isEs ? "Tipo" : "Type"}
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-0.5 text-[11.5px]">
              {(
                [
                  ["all", isEs ? "Todos" : "All"],
                  ["sell", isEs ? "Vendo" : "Sell"],
                  ["buy", isEs ? "Compro" : "Buy"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setKindFilter(key)}
                  className={`rounded py-1 font-semibold transition-colors ${
                    kindFilter === key
                      ? "bg-zinc-100 text-zinc-950"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Ciudad */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
              {isEs ? "Ciudad" : "City"}
            </label>
            <select
              value={cityFilter}
              onChange={(e) => setCityFilter(e.target.value)}
              className="wl-input w-full rounded-md px-2.5 py-1.5 text-[12.5px]"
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
          </div>

          {/* Tier & Enchantment */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
                Tier
              </div>
              <div className="grid grid-cols-3 gap-1">
                {TIER_FILTERS.map((tierVal) => {
                  const active = tierFilter === tierVal;
                  return (
                    <button
                      key={String(tierVal)}
                      type="button"
                      onClick={() => setTierFilter(tierVal)}
                      className={`tabular-nums rounded border py-1 text-[11.5px] font-semibold transition-colors ${
                        active
                          ? "border-zinc-100 bg-zinc-100 text-zinc-950"
                          : "border-white/[0.08] bg-[#0D0D10] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-100"
                      }`}
                    >
                      {tierVal === null ? (isEs ? "Todo" : "All") : `T${tierVal}`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">
                {isEs ? "Encantamiento" : "Enchantment"}
              </div>
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => setEnchantFilter(null)}
                  className={`rounded border py-1 text-[11.5px] font-semibold transition-colors ${
                    enchantFilter === null
                      ? "border-zinc-100 bg-zinc-100 text-zinc-950"
                      : "border-white/[0.08] bg-[#0D0D10] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-100"
                  }`}
                >
                  {isEs ? "Todo" : "All"}
                </button>
                {ENCHANTS.map((lvl) => {
                  const active = enchantFilter === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setEnchantFilter(lvl)}
                      className={`tabular-nums rounded border py-1 text-[11.5px] font-semibold transition-colors ${
                        active
                          ? "border-zinc-100 bg-zinc-100 text-zinc-950"
                          : "border-white/[0.08] bg-[#0D0D10] text-zinc-400 hover:border-white/[0.16] hover:text-zinc-100"
                      }`}
                    >
                      .{lvl}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setCategoryFilter("all");
                setKindFilter("all");
                setCityFilter("all");
                setTierFilter(null);
                setEnchantFilter(null);
                setQuery("");
              }}
              className="wl-btn-secondary w-full rounded-md py-1.5 text-[12px]"
            >
              {isEs ? "Limpiar filtros" : "Reset filters"}
            </button>
          )}

          {/* Quiet Storefront Footer Note */}
          <div className="border-t border-white/[0.07] pt-3 text-[11px] leading-relaxed text-zinc-500">
            {isEs
              ? "Escaparate comunitario · Pandora v1.1"
              : "Community storefront · Pandora v1.1"}
          </div>
        </aside>

        {/* RIGHT SHOWCASE GRID (3–4 radically clean vertical cards per row) */}
        <div className="min-w-0">
          {storefrontCards.length === 0 ? (
            <Panel>
              <InlineEmptyState
                message={
                  serverListings.length === 0
                    ? isEs
                      ? `Sin anuncios en ${serverLabel(server, language)} todavía.`
                      : `No listings on ${serverLabel(server, language)} yet.`
                    : isEs
                      ? "Ningún anuncio coincide con estos filtros."
                      : "No listings match these filters."
                }
                action={
                  serverListings.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter("all");
                        setKindFilter("all");
                        setCityFilter("all");
                        setTierFilter(null);
                        setEnchantFilter(null);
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
            <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-4">
              {storefrontCards.map((listing) => {
                const isSell = listing.kind === "sell";
                const isClosed = listing.status === "closed";
                const displayName = isEs
                  ? listing.item_name_es
                  : listing.item_name_en;
                const isLootTab = listing.item_id === LOOT_TAB_ITEM_ID;

                return (
                  <button
                    key={listing.id}
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      setReplyText("");
                      setReplyOfferSilver(0);
                      setActiveListingId(listing.id);
                    }}
                    className={`wl-panel-interactive group flex flex-col overflow-hidden rounded-xl text-left ${
                      isClosed ? "opacity-65" : ""
                    }`}
                  >
                    {/* Visual Matte Stage with Enchantment-Matched Radial Tint */}
                    <div
                      className="relative flex h-[156px] w-full items-center justify-center border-b border-white/[0.06]"
                      style={{
                        background: enchantmentStageGradient(
                          listing.enchantment,
                        ),
                      }}
                    >
                      {/* Quiet Top-Left Vendo / Compro Corner Tag */}
                      <span
                        className={`absolute top-2.5 left-2.5 rounded border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none backdrop-blur-sm ${
                          isClosed
                            ? "border-white/[0.1] bg-[#09090B]/80 text-zinc-400"
                            : isSell
                              ? "border-white/[0.12] bg-[#09090B]/75 text-zinc-200"
                              : "border-white/[0.16] bg-white/[0.08] text-zinc-100"
                        }`}
                      >
                        {isClosed
                          ? isEs
                            ? "Cerrado"
                            : "Closed"
                          : isSell
                            ? isEs
                              ? "Vendo"
                              : "Selling"
                            : isEs
                              ? "Compro"
                              : "Buying"}
                      </span>

                      {/* Centered Large Item Icon (88px) */}
                      <div className="transition-transform duration-200 group-hover:scale-[1.05]">
                        {isLootTab ? (
                          <ChestIcon rarity="gold" size={84} />
                        ) : (
                          <AlbionItemIcon
                            itemId={listing.item_id}
                            quality={listing.quality}
                            size={88}
                            alt={displayName}
                            className="!border-0 !bg-transparent drop-shadow-[0_10px_22px_rgba(0,0,0,0.65)]"
                          />
                        )}
                      </div>

                      {/* Quiet Bottom-Right Quantity Badge */}
                      <span className="tabular-nums absolute right-2.5 bottom-2.5 rounded border border-white/[0.1] bg-[#09090B]/80 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-zinc-200 backdrop-blur-sm">
                        ×{listing.quantity}
                      </span>
                    </div>

                    {/* Radically Clean Footer: 1-line Name + Quantity + Bold Silver Price ONLY */}
                    <div className="space-y-1.5 p-3.5">
                      <div className="truncate text-[13.5px] font-semibold tracking-tight text-zinc-100 transition-colors group-hover:text-white">
                        {displayName}
                        {listing.enchantment > 0
                          ? ` .${listing.enchantment}`
                          : ""}
                      </div>

                      <div className="flex items-baseline justify-between gap-2">
                        <span className="tabular-nums text-[12px] font-medium text-zinc-500">
                          ×{listing.quantity}
                        </span>
                        <span className="font-display tabular-nums truncate text-[16px] font-bold tracking-tight text-[#D4B475]">
                          {formatSilver(listing.price_silver, language)}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
      </div>

      {/* ====================================================================
          CLICK-TO-OPEN PRICE NEGOTIATION FORUM MODAL (max-w-3xl)
         ==================================================================== */}
      {activeListing &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isEs ? "Foro del anuncio" : "Listing negotiation forum"}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setActiveListingId(null);
            }}
            className="wl-modal-backdrop wl-animate-fade fixed inset-0 z-50 flex items-center justify-center p-4"
          >
            <div className="wl-modal-surface wl-animate-gate flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl">
              {/* Forum Header */}
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D0D10] px-6 py-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <MessageSquare className="h-4 w-4 shrink-0 text-zinc-400" />
                  <h2 className="truncate text-[15.5px] font-semibold tracking-tight text-zinc-100">
                    {isEs ? "Foro del anuncio" : "Listing forum"}
                  </h2>
                  <span
                    className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-semibold ${
                      activeListing.status === "closed"
                        ? "border-[#52B788]/30 bg-[#52B788]/12 text-[#52B788]"
                        : "border-white/[0.12] bg-[#161619] text-zinc-200"
                    }`}
                  >
                    {activeListing.status === "closed"
                      ? isEs
                        ? "Trato cerrado"
                        : "Deal closed"
                      : isEs
                        ? "Abierto"
                        : "Open"}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void copyWithFeedback(
                        `disc:${activeListing.id}`,
                        formatListingForDiscord(activeListing, language),
                        isEs
                          ? "Texto para Discord (#wts-wtb) copiado."
                          : "Discord (#wts-wtb) text copied.",
                      )
                    }
                    className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                  >
                    {copiedKey === `disc:${activeListing.id}` ? (
                      <Check className="h-3.5 w-3.5 text-[#52B788]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-zinc-400" />
                    )}
                    <span>
                      {isEs ? "Copiar para Discord" : "Copy for Discord"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveListingId(null)}
                    aria-label={isEs ? "Cerrar" : "Close"}
                    className="rounded-md border border-white/[0.08] p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Scrollable Dossier + Negotiation Thread */}
              <div className="flex-1 space-y-5 overflow-y-auto p-6">
                {/* Top Item Dossier */}
                <div className="flex flex-col justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0D0D10] p-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 items-center gap-4">
                    <div
                      className="flex h-[84px] w-[84px] shrink-0 items-center justify-center rounded-lg border border-white/[0.08]"
                      style={{
                        background: enchantmentStageGradient(
                          activeListing.enchantment,
                        ),
                      }}
                    >
                      {activeListing.item_id === LOOT_TAB_ITEM_ID ? (
                        <ChestIcon rarity="gold" size={64} />
                      ) : (
                        <AlbionItemIcon
                          itemId={activeListing.item_id}
                          quality={activeListing.quality}
                          size={72}
                          alt={
                            isEs
                              ? activeListing.item_name_es
                              : activeListing.item_name_en
                          }
                          className="!border-0 !bg-transparent"
                        />
                      )}
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-zinc-400">
                        <span className="font-semibold text-zinc-200">
                          {activeListing.kind === "sell"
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
                          {activeListing.city}
                        </span>
                        <span className="text-zinc-600">·</span>
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3 w-3 text-zinc-500" />
                          {activeListing.seller_name}
                        </span>
                        <span className="text-zinc-600">·</span>
                        <span
                          title={
                            formatHumanTimestamp(
                              activeListing.created_at_utc,
                              language,
                            ).exactUtc
                          }
                          className="tabular-nums text-zinc-500"
                        >
                          {
                            formatHumanTimestamp(
                              activeListing.created_at_utc,
                              language,
                            ).label
                          }
                        </span>
                      </div>

                      <h3 className="truncate text-[18px] font-bold tracking-tight text-white">
                        {isEs
                          ? activeListing.item_name_es
                          : activeListing.item_name_en}
                        {activeListing.enchantment > 0
                          ? ` .${activeListing.enchantment}`
                          : ""}
                      </h3>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                        {activeListing.tier > 0 && (
                          <span className="tabular-nums rounded border border-white/[0.1] bg-[#161619] px-1.5 py-0.5 font-semibold text-zinc-200">
                            T{activeListing.tier}
                            {activeListing.enchantment > 0
                              ? `.${activeListing.enchantment}`
                              : ""}
                          </span>
                        )}
                        {activeListing.supports_quality && (
                          <span className="rounded border border-white/[0.08] bg-[#161619] px-1.5 py-0.5 text-zinc-300">
                            {qualityLabel(activeListing.quality, language)}
                          </span>
                        )}
                        <span className="tabular-nums rounded border border-white/[0.08] bg-[#161619] px-1.5 py-0.5 font-semibold text-zinc-200">
                          ×{activeListing.quantity}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Asked Price + Cached AODP Reference Diff */}
                  <div className="shrink-0 sm:text-right">
                    <div className="text-[11px] font-medium text-zinc-500">
                      {isEs ? "Precio pedido" : "Asking price"}
                    </div>
                    <div className="font-display tabular-nums text-[24px] font-bold leading-tight tracking-tight text-[#D4B475]">
                      {formatSilver(activeListing.price_silver, language)}
                    </div>
                    {forumRefPrice && (
                      <div className="tabular-nums mt-1 text-[11.5px] text-zinc-400">
                        <span>
                          {isEs ? "Ref." : "Ref."} {forumRefPrice.city}:{" "}
                          {formatSilver(forumRefPrice.price, language)}
                        </span>
                        {forumPriceDiffPct !== null && (
                          <span
                            className={`ml-1.5 font-semibold ${
                              forumPriceDiffPct <= 0
                                ? "text-[#52B788]"
                                : "text-[#D9535F]"
                            }`}
                          >
                            {forumPriceDiffPct > 0 ? "+" : ""}
                            {forumPriceDiffPct.toFixed(1)}%
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {activeListing.description && (
                  <p className="rounded-lg border border-white/[0.07] bg-[#161619] px-4 py-3 text-[13px] leading-relaxed text-zinc-200">
                    {activeListing.description}
                  </p>
                )}

                {/* Accepted Offer Contact Banner (reveals 1-click /w & Discord to close trade) */}
                {activeListing.accepted_buyer_name && (
                  <div className="space-y-3 rounded-xl border border-[#52B788]/25 bg-[#52B788]/[0.07] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#52B788]">
                        <CheckCircle2 className="h-4 w-4 text-[#52B788]" />
                        <span>
                          {isEs
                            ? `Oferta aceptada · ${activeListing.accepted_buyer_name}`
                            : `Offer accepted · ${activeListing.accepted_buyer_name}`}
                        </span>
                      </div>
                      {activeListing.accepted_offer_silver !== null && (
                        <span className="font-display tabular-nums text-[15px] font-bold text-[#D4B475]">
                          {formatSilver(
                            activeListing.accepted_offer_silver,
                            language,
                          )}{" "}
                          silver
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyWhisper(
                            activeListing.accepted_buyer_name!,
                            activeListing,
                            activeListing.accepted_offer_silver,
                          )
                        }
                        className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>/w {activeListing.accepted_buyer_name}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyWhisper(
                            activeListing.seller_name,
                            activeListing,
                            activeListing.accepted_offer_silver,
                          )
                        }
                        className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                      >
                        <User className="h-3.5 w-3.5 text-zinc-400" />
                        <span>/w {activeListing.seller_name}</span>
                      </button>

                      {activeListing.seller_discord && (
                        <button
                          type="button"
                          onClick={() =>
                            void copyWithFeedback(
                              `fd:${activeListing.id}`,
                              activeListing.seller_discord,
                              isEs ? "Discord copiado." : "Discord copied.",
                            )
                          }
                          className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px]"
                        >
                          <MessageCircle className="h-3.5 w-3.5 text-zinc-400" />
                          <span>Discord: {activeListing.seller_discord}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Chronological Negotiation Thread */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[12px] font-semibold tracking-wider text-zinc-400 uppercase">
                      {isEs ? "Hilo de negociación" : "Negotiation thread"} (
                      {activeListing.comments.length})
                    </h4>
                  </div>

                  {activeListing.comments.length === 0 ? (
                    <div className="rounded-lg border border-white/[0.07] bg-[#0D0D10] px-4 py-6 text-center text-[12.5px] text-zinc-500">
                      {isEs
                        ? "Todavía no hay ofertas ni comentarios. Publica la primera propuesta abajo."
                        : "No offers or replies yet. Post the first offer below."}
                    </div>
                  ) : (
                    <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#0D0D10]">
                      {activeListing.comments.map((comment) => {
                        const isWinning =
                          activeListing.accepted_comment_id === comment.id;
                        const cTime = formatHumanTimestamp(
                          comment.created_at_utc,
                          language,
                        );
                        return (
                          <div
                            key={comment.id}
                            className={`space-y-2 px-4 py-3 ${
                              isWinning ? "bg-[#52B788]/[0.06]" : ""
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13px] font-semibold text-zinc-100">
                                  {comment.author_name}
                                </span>
                                {comment.offer_silver !== null &&
                                  comment.offer_silver > 0 && (
                                    <span className="tabular-nums rounded border border-[#D4B475]/30 bg-[#D4B475]/10 px-2 py-0.5 text-[11.5px] font-bold text-[#D4B475]">
                                      {isEs ? "Oferta:" : "Offer:"}{" "}
                                      {formatSilver(
                                        comment.offer_silver,
                                        language,
                                      )}{" "}
                                      silver
                                    </span>
                                  )}
                                {isWinning && (
                                  <span className="inline-flex items-center gap-1 rounded border border-[#52B788]/30 bg-[#52B788]/12 px-2 py-0.5 text-[11px] font-semibold text-[#52B788]">
                                    <CheckCircle2 className="h-3 w-3" />
                                    <span>
                                      {isEs ? "Aceptada" : "Accepted"}
                                    </span>
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2">
                                <span
                                  title={cTime.exactUtc}
                                  className="tabular-nums text-[11px] text-zinc-500"
                                >
                                  {cTime.label}
                                </span>

                                {activeListing.status === "open" &&
                                  comment.offer_silver !== null &&
                                  comment.offer_silver > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleAcceptOffer(comment)
                                      }
                                      className="wl-btn-primary rounded-md px-2.5 py-1 text-[11.5px]"
                                    >
                                      {isEs ? "Aceptar oferta" : "Accept offer"}
                                    </button>
                                  )}

                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleDeleteComment(
                                      activeListing.id,
                                      comment.id,
                                    )
                                  }
                                  aria-label={
                                    isEs ? "Borrar comentario" : "Delete reply"
                                  }
                                  className="rounded p-1 text-zinc-600 transition-colors hover:bg-white/[0.06] hover:text-zinc-300"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>

                            {comment.message && (
                              <p className="text-[13px] leading-relaxed text-zinc-300">
                                {comment.message}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Reply & Offer Composer */}
                {activeListing.status === "open" && (
                  <form
                    onSubmit={(e) => void handlePostReply(e)}
                    className="space-y-2.5 rounded-lg border border-white/[0.08] bg-[#161619] p-3.5"
                  >
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                      <div className="sm:col-span-7">
                        <input
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder={
                            isEs
                              ? "Escribe un comentario o contraoferta..."
                              : "Write a reply or counter-offer..."
                          }
                          className="wl-input w-full rounded-md px-3 py-2 text-[13px]"
                        />
                      </div>
                      <div className="sm:col-span-5">
                        <SilverInput
                          value={replyOfferSilver}
                          onChange={setReplyOfferSilver}
                          language={language}
                          placeholder={
                            isEs
                              ? "Precio ofrecido (opcional)"
                              : "Proposed silver (optional)"
                          }
                          suffixLabel="silver"
                          suffixClassName="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-medium text-zinc-500"
                          className="wl-input tabular-nums w-full rounded-md py-2 pr-14 pl-3 text-[13px] font-semibold text-[#D4B475]"
                          ariaLabel={
                            isEs ? "Precio ofrecido" : "Proposed silver offer"
                          }
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] text-zinc-500">
                        {isEs ? "Publicando como" : "Posting as"}{" "}
                        <strong className="text-zinc-300">
                          {playerName?.trim() || (isEs ? "Jugador" : "Player")}
                        </strong>
                      </span>
                      <button
                        type="submit"
                        disabled={
                          postingReply ||
                          (!replyText.trim() && replyOfferSilver <= 0)
                        }
                        className="wl-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px]"
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>
                          {isEs ? "Publicar respuesta" : "Post reply"}
                        </span>
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Forum Footer with Owner Controls */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#0D0D10] px-6 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleToggleStatus()}
                    className="wl-btn-secondary rounded-md px-3 py-1.5 text-[12px]"
                  >
                    {activeListing.status === "open"
                      ? isEs
                        ? "Cerrar anuncio"
                        : "Close listing"
                      : isEs
                        ? "Reabrir anuncio"
                        : "Reopen listing"}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeleteListing(activeListing.id)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#D9535F]/28 bg-[#D9535F]/[0.08] px-3 py-1.5 text-[12px] font-medium text-[#D9535F] transition-colors hover:bg-[#D9535F]/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{isEs ? "Eliminar" : "Delete"}</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveListingId(null)}
                  className="wl-btn-secondary rounded-md px-4 py-1.5 text-[12.5px]"
                >
                  {isEs ? "Cerrar" : "Close"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* ====================================================================
          WIDE 2-COLUMN MATTE-BLACK "NUEVO ANUNCIO" MODAL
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
              <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0D0D10] px-6 py-4">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-tight text-zinc-100">
                    {isEs ? "Nuevo anuncio" : "New listing"}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-zinc-500">
                    {serverLabel(server, language)} ·{" "}
                    {isEs
                      ? "Negociación directa en hilo y cierre en juego"
                      : "Direct thread negotiation & in-game trade close"}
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
                  {/* LEFT COLUMN (7 cols) */}
                  <div className="space-y-4 p-5 md:col-span-7">
                    {/* Vendo / Compro + Objeto vs Tab de Loot */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="grid grid-cols-2 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-1">
                        <button
                          type="button"
                          onClick={() => setDraftKind("sell")}
                          className={`rounded py-1.5 text-[12.5px] font-semibold transition-colors ${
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
                          className={`rounded py-1.5 text-[12.5px] font-semibold transition-colors ${
                            draftKind === "buy"
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {isEs ? "Compro" : "Buying"}
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1 rounded-md border border-white/[0.08] bg-[#09090B] p-1">
                        <button
                          type="button"
                          onClick={() => setDraftIsLootTab(false)}
                          className={`rounded py-1.5 text-[12.5px] font-semibold transition-colors ${
                            !draftIsLootTab
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          {isEs ? "Objeto" : "Item"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDraftIsLootTab(true)}
                          className={`inline-flex items-center justify-center gap-1 rounded py-1.5 text-[12.5px] font-semibold transition-colors ${
                            draftIsLootTab
                              ? "bg-zinc-100 text-zinc-950"
                              : "text-zinc-400 hover:text-zinc-100"
                          }`}
                        >
                          <Package className="h-3.5 w-3.5" />
                          <span>{isEs ? "Tab Loot" : "Loot Tab"}</span>
                        </button>
                      </div>
                    </div>

                    {draftIsLootTab ? (
                      <div className="space-y-1.5">
                        <label className="text-[12px] font-medium text-zinc-300">
                          {isEs ? "Título del Tab de Loot" : "Loot Tab title"}
                        </label>
                        <input
                          value={draftLootTabName}
                          onChange={(e) => setDraftLootTabName(e.target.value)}
                          placeholder={
                            isEs
                              ? "Ej: Tab Avalonian T8 · 42 objetos"
                              : "e.g. T8 Avalonian Tab · 42 items"
                          }
                          className="wl-input w-full rounded-md px-3 py-2 text-[13px]"
                        />
                      </div>
                    ) : (
                      <>
                        {/* Item Search + Tier Filter */}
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

                        {/* Enchantment */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                              <span>
                                {isEs ? "Encantamiento" : "Enchantment"}
                              </span>
                              {!draftSupportsEnchant && selectedCatalogItem && (
                                <Lock className="h-3 w-3 text-zinc-500" />
                              )}
                            </span>
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
                            {ENCHANTS.map((lvl) => {
                              const active = effectiveDraftEnchant === lvl;
                              const disabled =
                                !draftSupportsEnchant && lvl !== 0;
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

                        {/* Quality */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
                              <span>{t.qualityLabel}</span>
                              {!draftSupportsQuality && selectedCatalogItem && (
                                <Lock className="h-3 w-3 text-zinc-500" />
                              )}
                            </span>
                          </div>
                          <div className="grid grid-cols-5 gap-1.5">
                            {QUALITIES.map((q) => {
                              const active = effectiveDraftQuality === q;
                              const disabled =
                                !draftSupportsQuality && q !== 1;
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
                      </>
                    )}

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

                    {/* Silver Price */}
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
                        className="wl-input tabular-nums w-full rounded-md py-2 pr-16 pl-3.5 text-[15px] font-bold text-[#D4B475]"
                        ariaLabel={isEs ? "Precio (silver)" : "Price (silver)"}
                      />
                    </div>

                    {/* Contact handles for trade closure */}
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

                  {/* RIGHT COLUMN (5 cols): Storefront Card Live Preview */}
                  <div className="flex flex-col justify-between bg-[#0D0D10] p-5 md:col-span-5">
                    <div className="space-y-3">
                      <div className="text-[11.5px] font-semibold tracking-wider text-zinc-500 uppercase">
                        {isEs ? "Vista en escaparate" : "Storefront preview"}
                      </div>

                      <div className="mx-auto max-w-[230px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#111113]">
                        <div
                          className="relative flex h-[156px] w-full items-center justify-center border-b border-white/[0.06]"
                          style={{
                            background: enchantmentStageGradient(
                              draftIsLootTab ? 4 : effectiveDraftEnchant,
                            ),
                          }}
                        >
                          <span className="absolute top-2.5 left-2.5 rounded border border-white/[0.12] bg-[#09090B]/75 px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-zinc-200">
                            {draftKind === "sell"
                              ? isEs
                                ? "Vendo"
                                : "Selling"
                              : isEs
                                ? "Compro"
                                : "Buying"}
                          </span>

                          {draftIsLootTab ? (
                            <ChestIcon rarity="gold" size={84} />
                          ) : (
                            <AlbionItemIcon
                              itemId={previewItemId}
                              quality={effectiveDraftQuality}
                              size={88}
                              alt={previewTitle}
                              className="!border-0 !bg-transparent"
                            />
                          )}

                          <span className="tabular-nums absolute right-2.5 bottom-2.5 rounded border border-white/[0.1] bg-[#09090B]/80 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-zinc-200">
                            ×{Math.max(1, draftQty)}
                          </span>
                        </div>

                        <div className="space-y-1.5 p-3.5">
                          <div className="truncate text-[13.5px] font-semibold text-zinc-100">
                            {previewTitle}
                            {!draftIsLootTab &&
                            selectedCatalogItem &&
                            effectiveDraftEnchant > 0
                              ? ` .${effectiveDraftEnchant}`
                              : ""}
                          </div>
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="tabular-nums text-[12px] text-zinc-500">
                              ×{Math.max(1, draftQty)}
                            </span>
                            <span className="font-display tabular-nums text-[16px] font-bold text-[#D4B475]">
                              {draftPrice > 0
                                ? formatSilver(draftPrice, language)
                                : "—"}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <p className="mt-4 text-[11.5px] leading-relaxed text-zinc-500">
                      {isEs
                        ? "Al hacer clic en la tarjeta se abrirá el foro del anuncio para recibir ofertas y cerrar el trato."
                        : "Clicking the card opens the negotiation forum to receive offers and close the deal."}
                    </p>
                  </div>
                </div>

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
                    disabled={!canPublish}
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

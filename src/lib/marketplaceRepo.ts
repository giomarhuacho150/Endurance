import { parseItemTier } from "./albionItems";
import { loadPlayerShowcase } from "./profileShowcase";
import { api } from "./tauri";
import type {
  AddMarketplaceCommentPayload,
  AlbionServer,
  Language,
  MarketplaceCommentRecord,
  MarketplaceListingRecord,
} from "../types/pandora";
import { formatSilver, qualityLabel, serverLabel } from "./i18n";

export type MarketplaceCategory =
  | "all"
  | "weapons"
  | "armor"
  | "mounts"
  | "accessories"
  | "resources"
  | "loot_tabs";

export type MarketplaceItemCategory = Exclude<MarketplaceCategory, "all">;
export type MarketplaceListingKind = "sell" | "buy";
export type MarketplaceListingStatus = "open" | "closed";

export const LOOT_TAB_ITEM_ID = "LOOT_TAB_BUNDLE";

export interface MarketplaceListing extends MarketplaceListingRecord {
  category: MarketplaceItemCategory;
  tier: number;
  status: MarketplaceListingStatus;
  accepted_comment_id: string | null;
  accepted_buyer_name: string | null;
  accepted_offer_silver: number | null;
  seller_discord: string;
  seller_social: string;
}

export interface CreateListingInput {
  server: AlbionServer;
  kind: MarketplaceListingKind;
  category?: MarketplaceItemCategory;
  item_id: string;
  item_name_es: string;
  item_name_en: string;
  enchantment: number;
  quality: number;
  supports_quality: boolean;
  quantity: number;
  price_silver: number;
  city: string;
  seller_name: string;
  seller_discord: string;
  seller_social: string;
  description: string;
}

/**
 * Clean async repository boundary for Marketplace CRUD & negotiation threads.
 * Swap `LocalMarketplaceRepository` with a Supabase implementation without touching UI components.
 */
export interface MarketplaceRepository {
  listListings(server?: AlbionServer): Promise<MarketplaceListing[]>;
  createListing(input: CreateListingInput): Promise<MarketplaceListing>;
  deleteListing(id: string): Promise<boolean>;
  addComment(
    input: AddMarketplaceCommentPayload,
  ): Promise<MarketplaceCommentRecord>;
  deleteComment(listingId: string, commentId: string): Promise<boolean>;
  acceptOffer(
    listingId: string,
    comment: MarketplaceCommentRecord,
  ): Promise<MarketplaceListing | null>;
  setListingStatus(
    listingId: string,
    status: MarketplaceListingStatus,
  ): Promise<MarketplaceListing | null>;
}

interface LocalListingMeta {
  category?: MarketplaceItemCategory;
  status?: MarketplaceListingStatus;
  accepted_comment_id?: string | null;
  accepted_buyer_name?: string | null;
  accepted_offer_silver?: number | null;
  seller_discord?: string;
  seller_social?: string;
}

const LEGACY_STORAGE_KEY = "pandora_marketplace_listings_v1";
const FALLBACK_STORAGE_KEY = "pandora_marketplace_listings_v2";
const CONTACTS_STORAGE_KEY = "pandora_marketplace_contacts_v1";
const META_STORAGE_KEY = "pandora_marketplace_meta_v2";

export function inferMarketplaceCategory(
  itemId: string,
  explicit?: MarketplaceItemCategory,
): MarketplaceItemCategory {
  if (explicit) return explicit;
  const upper = itemId.trim().toUpperCase();
  if (!upper || upper === LOOT_TAB_ITEM_ID || upper.startsWith("LOOT_TAB")) {
    return "loot_tabs";
  }
  if (upper.includes("MOUNT_") || upper.includes("_MOUNT")) {
    return "mounts";
  }
  if (
    upper.includes("_2H_") ||
    upper.includes("_MAIN_") ||
    upper.includes("_OFF_")
  ) {
    if (upper.includes("TOOL_") || upper.includes("_TOOL")) {
      return "accessories";
    }
    return "weapons";
  }
  if (
    upper.includes("_HEAD_") ||
    upper.includes("_ARMOR_") ||
    upper.includes("_SHOES_")
  ) {
    return "armor";
  }
  if (
    (upper.includes("_BAG") && !upper.includes("SILVERBAG")) ||
    upper.includes("_CAPE") ||
    upper.includes("_POTION_") ||
    upper.includes("_MEAL_") ||
    upper.includes("TOOL_") ||
    upper.includes("_TOOL")
  ) {
    return "accessories";
  }
  return "resources";
}

function loadFallbackRecords(): MarketplaceListingRecord[] {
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

function saveFallbackRecords(records: MarketplaceListingRecord[]): void {
  try {
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(records));
  } catch {
    /* ignore quota errors */
  }
}

function loadMetaMap(): Record<string, LocalListingMeta> {
  const out: Record<string, LocalListingMeta> = {};
  try {
    const legacyContacts = localStorage.getItem(CONTACTS_STORAGE_KEY);
    if (legacyContacts) {
      const parsed = JSON.parse(legacyContacts) as Record<
        string,
        { discord?: string; social?: string }
      > | null;
      if (parsed && typeof parsed === "object") {
        for (const [id, c] of Object.entries(parsed)) {
          out[id] = {
            seller_discord: c?.discord?.trim() || "",
            seller_social: c?.social?.trim() || "",
          };
        }
      }
    }
  } catch {
    /* ignore */
  }
  try {
    const raw = localStorage.getItem(META_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, LocalListingMeta> | null;
      if (parsed && typeof parsed === "object") {
        for (const [id, m] of Object.entries(parsed)) {
          out[id] = { ...(out[id] ?? {}), ...(m ?? {}) };
        }
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

function saveMetaMap(map: Record<string, LocalListingMeta>): void {
  try {
    localStorage.setItem(META_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function hydrateListing(
  raw: MarketplaceListingRecord,
  metaMap: Record<string, LocalListingMeta>,
): MarketplaceListing {
  const meta = metaMap[raw.id] ?? {};
  const showcase = loadPlayerShowcase(raw.seller_name);
  return {
    ...raw,
    category: inferMarketplaceCategory(raw.item_id, meta.category),
    tier: parseItemTier(raw.item_id),
    status: meta.status === "closed" ? "closed" : "open",
    accepted_comment_id: meta.accepted_comment_id ?? null,
    accepted_buyer_name: meta.accepted_buyer_name ?? null,
    accepted_offer_silver:
      typeof meta.accepted_offer_silver === "number"
        ? meta.accepted_offer_silver
        : null,
    seller_discord: meta.seller_discord?.trim() || showcase.discord || "",
    seller_social: meta.seller_social?.trim() || showcase.social || "",
    comments: Array.isArray(raw.comments) ? raw.comments : [],
  };
}

class LocalMarketplaceRepository implements MarketplaceRepository {
  async listListings(server?: AlbionServer): Promise<MarketplaceListing[]> {
    const metaMap = loadMetaMap();
    let records: MarketplaceListingRecord[];
    try {
      const dbRows = await api.listMarketplaceListings(server);
      if (dbRows.length === 0 && !server) {
        const legacy = loadFallbackRecords();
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
              /* skip malformed legacy row */
            }
          }
          records = migrated.length > 0 ? migrated : dbRows;
        } else {
          records = dbRows;
        }
      } else {
        records = dbRows;
      }
      if (!server) {
        saveFallbackRecords(records);
      }
    } catch {
      const fallback = loadFallbackRecords();
      records = server
        ? fallback.filter((l) => l.server === server)
        : fallback;
    }

    return records.map((row) => hydrateListing(row, metaMap));
  }

  async createListing(input: CreateListingInput): Promise<MarketplaceListing> {
    const createdAtUtc = new Date()
      .toISOString()
      .slice(0, 16)
      .replace("T", " ");

    const payload = {
      server: input.server,
      kind: input.kind,
      item_id: input.item_id,
      item_name_es: input.item_name_es,
      item_name_en: input.item_name_en,
      enchantment: input.enchantment,
      quality: input.quality,
      supports_quality: input.supports_quality,
      quantity: Math.max(1, Math.trunc(input.quantity || 1)),
      price_silver: Math.max(1, Math.trunc(input.price_silver)),
      city: input.city,
      seller_name: input.seller_name,
      description: input.description.trim(),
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
      const prev = loadFallbackRecords();
      saveFallbackRecords([savedRecord, ...prev]);
    }

    const metaMap = loadMetaMap();
    metaMap[savedRecord.id] = {
      category: inferMarketplaceCategory(input.item_id, input.category),
      status: "open",
      accepted_comment_id: null,
      accepted_buyer_name: null,
      accepted_offer_silver: null,
      seller_discord: input.seller_discord.trim(),
      seller_social: input.seller_social.trim(),
    };
    saveMetaMap(metaMap);

    return hydrateListing(savedRecord, metaMap);
  }

  async deleteListing(id: string): Promise<boolean> {
    const prev = loadFallbackRecords();
    saveFallbackRecords(prev.filter((l) => l.id !== id));

    const metaMap = loadMetaMap();
    if (metaMap[id]) {
      delete metaMap[id];
      saveMetaMap(metaMap);
    }

    try {
      return await api.deleteMarketplaceListing(id);
    } catch {
      return true;
    }
  }

  async addComment(
    input: AddMarketplaceCommentPayload,
  ): Promise<MarketplaceCommentRecord> {
    try {
      return await api.addMarketplaceComment(input);
    } catch {
      const localComment: MarketplaceCommentRecord = {
        id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        listing_id: input.listing_id,
        author_name: input.author_name,
        offer_silver: input.offer_silver,
        message: input.message,
        created_at_utc: new Date()
          .toISOString()
          .slice(0, 16)
          .replace("T", " "),
      };
      const prev = loadFallbackRecords();
      const updated = prev.map((l) =>
        l.id === input.listing_id
          ? { ...l, comments: [...(l.comments ?? []), localComment] }
          : l,
      );
      saveFallbackRecords(updated);
      return localComment;
    }
  }

  async deleteComment(listingId: string, commentId: string): Promise<boolean> {
    const prev = loadFallbackRecords();
    saveFallbackRecords(
      prev.map((l) =>
        l.id === listingId
          ? {
              ...l,
              comments: (l.comments ?? []).filter((c) => c.id !== commentId),
            }
          : l,
      ),
    );
    try {
      return await api.deleteMarketplaceComment(commentId);
    } catch {
      return true;
    }
  }

  async acceptOffer(
    listingId: string,
    comment: MarketplaceCommentRecord,
  ): Promise<MarketplaceListing | null> {
    const metaMap = loadMetaMap();
    metaMap[listingId] = {
      ...(metaMap[listingId] ?? {}),
      status: "closed",
      accepted_comment_id: comment.id,
      accepted_buyer_name: comment.author_name,
      accepted_offer_silver: comment.offer_silver ?? null,
    };
    saveMetaMap(metaMap);

    const all = await this.listListings();
    return all.find((l) => l.id === listingId) ?? null;
  }

  async setListingStatus(
    listingId: string,
    status: MarketplaceListingStatus,
  ): Promise<MarketplaceListing | null> {
    const metaMap = loadMetaMap();
    const cur = metaMap[listingId] ?? {};
    metaMap[listingId] = {
      ...cur,
      status,
      ...(status === "open"
        ? {
            accepted_comment_id: null,
            accepted_buyer_name: null,
            accepted_offer_silver: null,
          }
        : {}),
    };
    saveMetaMap(metaMap);

    const all = await this.listListings();
    return all.find((l) => l.id === listingId) ?? null;
  }
}

export const marketplaceRepo: MarketplaceRepository =
  new LocalMarketplaceRepository();

/**
 * Generates clean, zero-emoji Discord text ready to paste into `#wts-wtb`.
 */
export function formatListingForDiscord(
  listing: MarketplaceListing,
  language: Language,
): string {
  const isEs = language === "es";
  const tag = listing.kind === "sell" ? "[WTS]" : "[WTB]";
  const name = isEs ? listing.item_name_es : listing.item_name_en;
  const ench = listing.enchantment > 0 ? ` .${listing.enchantment}` : "";
  const tierPart = listing.tier > 0 ? `T${listing.tier}${ench}` : ench.trim();
  const qualPart = listing.supports_quality
    ? ` · ${qualityLabel(listing.quality, language)}`
    : "";
  const lines: string[] = [
    `**${tag} ${listing.quantity}x ${name}${tierPart ? ` (${tierPart})` : ""}${qualPart}**`,
    `${isEs ? "Precio" : "Price"}: ${formatSilver(listing.price_silver, language)} silver · ${listing.city} (${serverLabel(listing.server, language)})`,
    `${isEs ? "Contacto en juego" : "In-game contact"}: \`/w ${listing.seller_name}\`${listing.seller_discord ? ` · Discord: \`${listing.seller_discord}\`` : ""}`,
  ];
  if (listing.description.trim()) {
    lines.push(`${isEs ? "Nota" : "Note"}: ${listing.description.trim()}`);
  }
  return lines.join("\n");
}

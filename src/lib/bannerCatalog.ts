import type { ActivityProfile } from "../types/endurance";

export const CENTER_FRAME = { x: 50, y: 50, zoom: 1 };
export type BannerFrame = typeof CENTER_FRAME;

export function clampFrame(frame?: Partial<BannerFrame>): BannerFrame {
  const clamp = (
    n: number | undefined,
    min: number,
    max: number,
    fallback: number,
  ) =>
    n !== undefined && Number.isFinite(n)
      ? Math.min(max, Math.max(min, n))
      : fallback;
  return {
    x: clamp(frame?.x, 0, 100, 50),
    y: clamp(frame?.y, 0, 100, 50),
    zoom: clamp(frame?.zoom, 1, 2.5, 1),
  };
}

export interface BannerSafeArea {
  top: number;
  height: number;
}

// Source pixels, including the red sword above the lettering. Leave at least
// 19px of sampling margin for fractional DPI, panning and thumbnail filtering.
function hd(src: string, safeHeight: number, stripFocus: number, landscapeFocus: number) {
  return { src, width: 2720, height: 1530, safeHeight, stripFocus, landscapeFocus };
}

export const SERVER_ART = {
  americas: hd("/assets/server-americas.jpg", 1530, 0.28, 0.44), // no mark
  europe: hd("/assets/banners/banner-05.jpg", 1164, 0.48, 0.49), // 2234..2652 × 1198..1487
  asia: hd("/assets/server-asia.jpg", 1144, 0.58, 0.52), // 2217..2665 × 1178..1483
} as const;

export const LAUNCH_ART = [
  hd("/assets/banners/banner-17.jpg", 1120, 0.5, 0.5), // 2180..2670 × 1139..1472
  hd("/assets/banners/wallpaper-crystal-league.jpg", 1120, 0.5, 0.5), // 47..536 × 1139..1472
  hd("/assets/banners/wallpaper-fort-sterling-winter.jpg", 1120, 0.34, 0.45), // 2180..2670 × 1139..1473
] as const;

const artwork = [
  ...Object.values(SERVER_ART),
  ...LAUNCH_ART,
  hd("/assets/server-europe.jpg", 1164, 0.48, 0.49), // synced to banner-05.jpg
  hd("/assets/banners/banner-19.jpg", 1144, 0.58, 0.52), // synced to server-asia.jpg
  hd("/assets/banners/banner-16.jpg", 1120, 0.79, 0.61), // 2180..2670 × 1139..1473
  hd("/assets/banners/banner-40.jpg", 1144, 0.39, 0.41), // 57..505 × 1167..1471
  hd("/assets/banners/wallpaper-hellgate-lava.jpg", 1120, 0.29, 0.42), // 46..536 × 1140..1472
];
export const HD_ART = new Map(artwork.map(art => [art.src, art]));

// Crop out official corner watermarks before computing cover & pan/zoom framing.
export function getBannerSafeArea(src: string): BannerSafeArea {
  const art = HD_ART.get(src);
  if (art) return { top: 0, height: art.safeHeight / art.height };
  const bannerMatch = /\/banners\/banner-(\d+)\.(?:jpg|png)$/i.exec(src);
  if (bannerMatch) {
    const num = bannerMatch[1];
    return num === "21" || num === "24"
      ? { top: 0.28, height: 0.72 }
      : { top: 0, height: 0.7 };
  }
  if (/\/banners\/wallpaper-[a-z0-9-]+\.jpg$/i.test(src)) {
    return { top: 0, height: 0.7 };
  }
  return { top: 0, height: 1 };
}

export function computeBannerDrawRect(
  boxWidth: number,
  boxHeight: number,
  imageAspect: number,
  frame: BannerFrame,
  safe: BannerSafeArea,
): {
  x: number;
  y: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
} {
  const baseHeight = Math.max(boxWidth / imageAspect, boxHeight / safe.height);
  const baseWidth = baseHeight * imageAspect;
  const width = baseWidth * frame.zoom;
  const height = baseHeight * frame.zoom;
  const dx = Math.max(0, width - boxWidth);
  const dy = Math.max(0, height * safe.height - boxHeight);
  const x = (-dx * frame.x) / 100;
  const y = (-dy * frame.y) / 100 - height * safe.top;
  return { x, y, width, height, dx, dy };
}

// 53 unique curated Albion scenic wallpapers (excludes overhead maps and deduplicates
// banner-25.jpg, which is byte-identical to wallpaper-crystal-league.jpg).
export const ALL_ALBION_BANNERS: readonly string[] = [
  // Featured classic default + original gallery (9)
  "/assets/banners/banner-19.jpg",
  "/assets/banners/banner-04.jpg",
  "/assets/banners/banner-07.jpg",
  "/assets/banners/banner-09.jpg",
  "/assets/banners/banner-12.jpg",
  "/assets/banners/banner-17.jpg",
  "/assets/banners/banner-21.jpg",
  "/assets/banners/banner-23.jpg",
  "/assets/banners/banner-26.jpg",
  // All 13 new named scenic wallpapers
  "/assets/banners/wallpaper-fort-sterling.jpg",
  "/assets/banners/wallpaper-crystal-league.jpg",
  "/assets/banners/wallpaper-morgana.jpg",
  "/assets/banners/wallpaper-forest.jpg",
  "/assets/banners/wallpaper-bridgewatch.jpg",
  "/assets/banners/wallpaper-fort-sterling-winter.jpg",
  "/assets/banners/wallpaper-lymhurst.jpg",
  "/assets/banners/wallpaper-highlands.jpg",
  "/assets/banners/wallpaper-mountain.jpg",
  "/assets/banners/wallpaper-steppe.jpg",
  "/assets/banners/wallpaper-hellgate-lava.jpg",
  "/assets/banners/wallpaper-caerleon.jpg",
  "/assets/banners/wallpaper-hideout.jpg",
  // All 14 new numbered scenic wallpapers (banner-28..41)
  "/assets/banners/banner-28.jpg",
  "/assets/banners/banner-29.jpg",
  "/assets/banners/banner-30.jpg",
  "/assets/banners/banner-31.jpg",
  "/assets/banners/banner-32.jpg",
  "/assets/banners/banner-33.jpg",
  "/assets/banners/banner-34.jpg",
  "/assets/banners/banner-35.jpg",
  "/assets/banners/banner-36.jpg",
  "/assets/banners/banner-37.jpg",
  "/assets/banners/banner-38.jpg",
  "/assets/banners/banner-39.jpg",
  "/assets/banners/banner-40.jpg",
  "/assets/banners/banner-41.jpg",
  // Remaining 17 original scenic banners
  "/assets/banners/banner-01.jpg",
  "/assets/banners/banner-02.jpg",
  "/assets/banners/banner-03.jpg",
  "/assets/banners/banner-05.jpg",
  "/assets/banners/banner-06.jpg",
  "/assets/banners/banner-08.jpg",
  "/assets/banners/banner-10.jpg",
  "/assets/banners/banner-11.jpg",
  "/assets/banners/banner-13.jpg",
  "/assets/banners/banner-14.jpg",
  "/assets/banners/banner-15.jpg",
  "/assets/banners/banner-16.jpg",
  "/assets/banners/banner-18.jpg",
  "/assets/banners/banner-20.jpg",
  "/assets/banners/banner-22.jpg",
  "/assets/banners/banner-24.jpg",
  "/assets/banners/banner-27.png",
];

export function normalizeBannerUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  if (url === "/assets/server-europe.jpg") return "/assets/banners/wallpaper-hellgate-lava.jpg";
  // Legacy saves used a JPEG extension for this PNG.
  if (url === "/assets/banners/banner-27.jpg") return "/assets/banners/banner-27.png";
  if (url === "/assets/banners/banner-25.jpg") {
    return "/assets/banners/wallpaper-crystal-league.jpg";
  }
  return ALL_ALBION_BANNERS.includes(url) ? url : null;
}

export interface ReceiptBackgroundPref {
  bannerUrl: string | null;
  frame: BannerFrame;
  hasCustomBanner?: boolean;
}

const RECEIPT_BG_STORAGE_KEY = "endurance_receipt_background_v1";

export function defaultActivityFrame(activity: ActivityProfile): BannerFrame {
  return activity === "world_boss" ? { x: 40, y: 50, zoom: 1 } : CENTER_FRAME;
}

export function loadReceiptBackground(): ReceiptBackgroundPref {
  try {
    const raw = localStorage.getItem(RECEIPT_BG_STORAGE_KEY);
    if (!raw) return { bannerUrl: null, frame: CENTER_FRAME, hasCustomBanner: false };
    const parsed = JSON.parse(raw) as Partial<ReceiptBackgroundPref> | null;
    if (!parsed || typeof parsed !== "object") {
      return { bannerUrl: null, frame: CENTER_FRAME, hasCustomBanner: false };
    }
    const bannerUrl = normalizeBannerUrl(parsed.bannerUrl);
    const hasCustomBanner =
      typeof parsed.hasCustomBanner === "boolean"
        ? parsed.hasCustomBanner && Boolean(bannerUrl)
        : Boolean(bannerUrl);
    return {
      bannerUrl: hasCustomBanner ? bannerUrl : null,
      frame:
        hasCustomBanner
          ? clampFrame(parsed.frame)
          : CENTER_FRAME,
      hasCustomBanner,
    };
  } catch {
    return { bannerUrl: null, frame: CENTER_FRAME, hasCustomBanner: false };
  }
}

export function saveReceiptBackground(pref: ReceiptBackgroundPref): boolean {
  try {
    const normalized = normalizeBannerUrl(pref.bannerUrl);
    const hasCustomBanner =
      typeof pref.hasCustomBanner === "boolean"
        ? pref.hasCustomBanner && Boolean(normalized)
        : Boolean(normalized);
    const sanitized: ReceiptBackgroundPref = {
      bannerUrl: hasCustomBanner ? normalized : null,
      frame: clampFrame(pref.frame),
      hasCustomBanner,
    };
    localStorage.setItem(RECEIPT_BG_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export function resolveReceiptBanner(
  activity: ActivityProfile,
  activityBannersMap: Record<ActivityProfile, string>,
  pref?: ReceiptBackgroundPref | null,
): { src: string; frame: BannerFrame } {
  const normalized = pref?.bannerUrl
    ? normalizeBannerUrl(pref.bannerUrl)
    : null;
  const isCustom =
    typeof pref?.hasCustomBanner === "boolean"
      ? pref.hasCustomBanner && Boolean(normalized)
      : Boolean(normalized);
  if (isCustom && normalized) {
    return { src: normalized, frame: clampFrame(pref?.frame) };
  }
  return {
    src: activityBannersMap[activity],
    frame: defaultActivityFrame(activity),
  };
}

import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ExternalLink, Languages, RefreshCw, X } from "lucide-react";
import { formatHumanTimestamp } from "../lib/i18n";
import { api } from "../lib/tauri";
import type { AlbionNewsItem, Language, NewsBodyBlock } from "../types/pandora";

interface NewsViewProps {
  language: Language;
}

const NEWS_FALLBACK_BANNERS: readonly string[] = [
  "/assets/banners/banner-01.jpg",
  "/assets/banners/banner-05.jpg",
  "/assets/banners/banner-12.jpg",
  "/assets/banners/banner-15.jpg",
  "/assets/banners/banner-19.jpg",
  "/assets/default-banner.jpg",
];

function fallbackBannerForNewsItem(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return NEWS_FALLBACK_BANNERS[hash % NEWS_FALLBACK_BANNERS.length];
}

const BROWSER_FALLBACK_NEWS: readonly AlbionNewsItem[] = [
  {
    id: "fallback-albion-news",
    title: "Albion Online · Portal Oficial de Noticias",
    url: "https://albiononline.com/es/news",
    published_at_utc: "",
    summary:
      "Últimos anuncios, eventos de temporada, dev talks y desafíos mensuales oficiales.",
    image_url: null,
    category: "Oficial",
    source: "albiononline.com",
    body_blocks: [
      {
        kind: "paragraph",
        text: "No se pudo conectar al portal de noticias en este momento. Puedes actualizar más tarde o abrir el portal oficial de Albion Online desde el botón superior.",
      },
    ],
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
    body_blocks: [
      {
        kind: "paragraph",
        text: "Consulta los cambios más recientes de armas, armaduras, economía y ajustes de regiones en el registro oficial de parches.",
      },
    ],
  },
  {
    id: "fallback-albion-seasons",
    title: "Temporadas de Gremios e Invasiones",
    url: "https://albiononline.com/es/news",
    published_at_utc: "",
    summary:
      "Calendario de días de invasión, castillos, territorios y clasificaciones.",
    image_url: null,
    category: "Temporada",
    source: "albiononline.com",
    body_blocks: [
      {
        kind: "paragraph",
        text: "Calendario oficial de días de invasión, castillos, territorios y clasificaciones de gremios.",
      },
    ],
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
    body_blocks: [
      {
        kind: "paragraph",
        text: "Referencia comunitaria de builds, mazmorras avalonianas, caminos de Avalon y economía.",
      },
    ],
  },
];

function distinctCategoryBadge(raw: string, language: Language): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === "news" || lower === "noticia" || lower === "noticias") {
    return null;
  }
  switch (lower) {
    case "patch notes":
    case "parches":
    case "parche":
      return language === "es" ? "Parche" : "Patch";
    case "dev talk":
    case "charla dev":
      return "Dev Talk";
    case "season":
    case "temporada":
      return language === "es" ? "Temporada" : "Season";
    case "event":
    case "evento":
      return language === "es" ? "Evento" : "Event";
    default:
      return clean;
  }
}

function validImageUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  return /^https?:\/\//i.test(normalized) ? normalized : null;
}

function normalizeImageDedupeKey(raw: string): {
  pathKey: string;
  basename: string | null;
} {
  const noScheme = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^\/\//, "");
  const pathKey = noScheme.split(/[?#]/)[0].replace(/\/+$/, "");
  const lastSegment = pathKey.split("/").pop() ?? "";
  const basename =
    lastSegment.length >= 8 && /\.(jpg|jpeg|png|webp|gif)$/.test(lastSegment)
      ? lastSegment
      : null;
  return { pathKey, basename };
}

function sameArticleImage(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  const ka = normalizeImageDedupeKey(a);
  const kb = normalizeImageDedupeKey(b);
  if (ka.pathKey === kb.pathKey) return true;
  return Boolean(ka.basename && kb.basename && ka.basename === kb.basename);
}

function measureBlocksTextLength(blocks: NewsBodyBlock[] | undefined): number {
  if (!blocks || blocks.length === 0) return 0;
  let total = 0;
  for (const b of blocks) {
    if (b.kind === "heading" || b.kind === "paragraph") {
      total += b.text.trim().length;
    } else if (b.kind === "list") {
      for (const li of b.items) {
        total += li.trim().length;
      }
    }
  }
  return total;
}

function isFetchableAlbionArticleUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.startsWith("https://albiononline.com/") &&
    (lower.includes("/es/news/") ||
      lower.includes("/en/news/") ||
      lower.includes("/news/"))
  );
}

function InlineArticleImage({ url, alt }: { url: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  const cleanUrl = validImageUrl(url);
  if (!cleanUrl || failed) return null;
  return (
    <figure className="my-4 overflow-hidden rounded-lg border border-white/[0.08] bg-[#0D0D10]">
      <img
        src={cleanUrl}
        alt={alt}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="max-h-[420px] w-full object-cover object-center"
      />
    </figure>
  );
}

function NewsArticleReaderModal({
  item,
  language,
  onClose,
}: {
  item: AlbionNewsItem;
  language: Language;
  onClose: () => void;
}) {
  const isEs = language === "es";
  const initialCoverUrl = validImageUrl(item.image_url);
  const [fetchedCoverUrl, setFetchedCoverUrl] = useState<string | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [webCooldown, setWebCooldown] = useState(false);
  const webLockRef = useRef(false);

  // On-demand full article body state
  const [fetchedBlocks, setFetchedBlocks] = useState<NewsBodyBlock[] | null>(
    null,
  );
  const [fetchedIsSpanish, setFetchedIsSpanish] = useState<boolean | null>(
    null,
  );
  const [loadingBody, setLoadingBody] = useState(false);
  const [bodyUnavailable, setBodyUnavailable] = useState(false);

  // In-app Spanish translation state
  const [translatedData, setTranslatedData] = useState<{
    title: string;
    blocks: NewsBodyBlock[];
  } | null>(null);
  const [showTranslated, setShowTranslated] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  const initialBlocksLen = useMemo(
    () => measureBlocksTextLength(item.body_blocks),
    [item.body_blocks],
  );
  const needsOnDemandBody =
    initialBlocksLen < 240 && isFetchableAlbionArticleUrl(item.url);

  useEffect(() => {
    setCoverFailed(false);
    setFetchedCoverUrl(null);
    setFetchedBlocks(null);
    setFetchedIsSpanish(null);
    setBodyUnavailable(false);
    setTranslatedData(null);
    setShowTranslated(false);
    setTranslating(false);
    setTranslateError(null);

    if (!needsOnDemandBody) {
      setLoadingBody(false);
      return;
    }

    let active = true;
    setLoadingBody(true);
    api
      .fetchNewsArticleBody(item.url, item.title)
      .then((res) => {
        if (!active) return;
        if (res.image_url) {
          setFetchedCoverUrl(validImageUrl(res.image_url));
        }
        if (res.body_blocks && res.body_blocks.length > 0) {
          setFetchedBlocks(res.body_blocks);
          setFetchedIsSpanish(res.is_spanish);
          setBodyUnavailable(false);
        } else {
          setBodyUnavailable(true);
        }
      })
      .catch(() => {
        if (active) setBodyUnavailable(true);
      })
      .finally(() => {
        if (active) setLoadingBody(false);
      });

    return () => {
      active = false;
    };
  }, [item.id, item.url, item.title, needsOnDemandBody]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const effectiveBlocks = useMemo<NewsBodyBlock[]>(() => {
    if (fetchedBlocks && fetchedBlocks.length > 0) return fetchedBlocks;
    if (item.body_blocks && item.body_blocks.length > 0) {
      return item.body_blocks;
    }
    return item.summary ? [{ kind: "paragraph", text: item.summary }] : [];
  }, [fetchedBlocks, item.body_blocks, item.summary]);

  const hasFullArticleBody = useMemo(
    () =>
      !bodyUnavailable &&
      measureBlocksTextLength(effectiveBlocks) >= 220 &&
      effectiveBlocks.length >= 1,
    [bodyUnavailable, effectiveBlocks],
  );

  async function handleToggleTranslate() {
    if (translating) return;
    setTranslateError(null);

    if (showTranslated) {
      setShowTranslated(false);
      return;
    }

    if (translatedData) {
      setShowTranslated(true);
      return;
    }

    const segments: string[] = [item.title];
    for (const block of effectiveBlocks) {
      if (block.kind === "heading" || block.kind === "paragraph") {
        segments.push(block.text);
      } else if (block.kind === "list") {
        for (const li of block.items) {
          segments.push(li);
        }
      }
    }

    setTranslating(true);
    try {
      const cacheKey = item.url.trim() || item.id;
      const res = await api.translateNewsText(cacheKey, segments, "es");
      const out = res.texts;
      let cursor = 0;
      const nextTitle = out[cursor++] || item.title;
      const nextBlocks: NewsBodyBlock[] = effectiveBlocks.map((block) => {
        if (block.kind === "heading") {
          const text = out[cursor++] || block.text;
          return { kind: "heading", text };
        }
        if (block.kind === "paragraph") {
          const text = out[cursor++] || block.text;
          return { kind: "paragraph", text };
        }
        if (block.kind === "list") {
          const items = block.items.map((li) => out[cursor++] || li);
          return { kind: "list", items };
        }
        return block;
      });
      setTranslatedData({ title: nextTitle, blocks: nextBlocks });
      setShowTranslated(true);
    } catch {
      setTranslateError(
        isEs
          ? "No se pudo traducir ahora. Mostrando el texto original."
          : "Could not translate right now. Showing original text.",
      );
    } finally {
      setTranslating(false);
    }
  }

  async function handleOpenExternalGuarded() {
    if (webLockRef.current || webCooldown) return;
    webLockRef.current = true;
    setWebCooldown(true);
    try {
      await api.openExternalUrl(item.url);
    } finally {
      setTimeout(() => {
        webLockRef.current = false;
        setWebCooldown(false);
      }, 2500);
    }
  }

  const coverUrl =
    (!coverFailed && (initialCoverUrl || fetchedCoverUrl)) ||
    fallbackBannerForNewsItem(item.id);
  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;
  const categoryBadge = distinctCategoryBadge(item.category, language);
  const alreadyNativeSpanish =
    fetchedIsSpanish === true || item.url.toLowerCase().includes("/es/news/");
  const displayedTitle =
    showTranslated && translatedData ? translatedData.title : item.title;
  const rawBlocks: NewsBodyBlock[] =
    showTranslated && translatedData ? translatedData.blocks : effectiveBlocks;
  const blocks = useMemo<NewsBodyBlock[]>(() => {
    const seenInlineImages: string[] = [];
    return rawBlocks.filter((block) => {
      if (block.kind !== "image") return true;
      const clean = validImageUrl(block.url);
      if (!clean) return false;
      if (
        sameArticleImage(clean, initialCoverUrl) ||
        sameArticleImage(clean, fetchedCoverUrl) ||
        sameArticleImage(clean, coverUrl)
      ) {
        return false;
      }
      if (seenInlineImages.some((prev) => sameArticleImage(prev, clean))) {
        return false;
      }
      seenInlineImages.push(clean);
      return true;
    });
  }, [rawBlocks, initialCoverUrl, fetchedCoverUrl, coverUrl]);
  const isCompactUnavailable = !loadingBody && bodyUnavailable;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={displayedTitle}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="wl-modal-backdrop wl-animate-fade fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className={`wl-modal-surface wl-animate-gate flex max-h-[88vh] w-full flex-col overflow-hidden rounded-xl ${
          isCompactUnavailable ? "max-w-xl" : "max-w-3xl"
        }`}
      >
        {/* Sticky Reader Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D0D10] px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-zinc-400">
            {categoryBadge && (
              <span className="rounded border border-white/[0.1] bg-[#161619] px-2 py-0.5 font-medium text-zinc-200">
                {categoryBadge}
              </span>
            )}
            {dateInfo && dateInfo.label !== "—" && (
              <span title={dateInfo.exactUtc} className="tabular-nums">
                {dateInfo.label}
              </span>
            )}
            {dateInfo && dateInfo.label !== "—" && (
              <span className="text-zinc-400">·</span>
            )}
            <span className="truncate text-zinc-400">{item.source}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isEs && !alreadyNativeSpanish && hasFullArticleBody && (
              <button
                type="button"
                disabled={translating}
                onClick={() => void handleToggleTranslate()}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-50 ${
                  showTranslated
                    ? "border-white/25 bg-zinc-100 text-zinc-950"
                    : "border-white/[0.08] bg-white/[0.05] text-zinc-300 hover:border-white/[0.16] hover:bg-white/[0.1] hover:text-white"
                }`}
              >
                {translating ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-zinc-400" />
                ) : (
                  <Languages
                    className={`h-3.5 w-3.5 ${showTranslated ? "text-zinc-900" : "text-zinc-400"}`}
                  />
                )}
                <span>
                  {translating
                    ? "Traduciendo..."
                    : showTranslated
                      ? "Ver original"
                      : "Traducir al español"}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={webCooldown}
              onClick={() => void handleOpenExternalGuarded()}
              className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
            >
              <span>
                {webCooldown
                  ? isEs
                    ? "Abriendo..."
                    : "Opening..."
                  : isEs
                    ? "Abrir en web"
                    : "Open on web"}
              </span>
              <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={isEs ? "Cerrar" : "Close"}
              className="rounded-md border border-white/[0.08] p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Editorial Reader Body */}
        <article className="flex-1 overflow-y-auto bg-[#111113]">
          {translateError && (
            <div className="border-b border-white/[0.07] bg-[#161619] px-6 py-2 text-[12px] text-zinc-400 sm:px-8">
              {translateError}
            </div>
          )}

          <div
            className={`relative w-full overflow-hidden border-b border-white/[0.08] bg-[#09090B] ${
              isCompactUnavailable ? "aspect-[21/9]" : "aspect-[16/9]"
            }`}
          >
            <img
              src={coverUrl}
              alt={displayedTitle}
              loading="lazy"
              decoding="async"
              onError={() => setCoverFailed(true)}
              className="h-full w-full object-cover object-center"
            />
          </div>

          <div className="space-y-4 px-6 py-6 sm:px-8 sm:py-7">
            <h2 className="font-display text-[22px] font-bold leading-snug tracking-tight text-white sm:text-[26px]">
              {displayedTitle}
            </h2>

            {loadingBody ? (
              <div className="space-y-3 pt-1">
                {item.summary && (
                  <p className="text-[14px] leading-[1.7] text-zinc-300">
                    {item.summary}
                  </p>
                )}
                <div className="space-y-2.5 pt-2">
                  <div className="h-3.5 w-11/12 animate-pulse rounded bg-white/[0.07]" />
                  <div className="h-3.5 w-full animate-pulse rounded bg-white/[0.06]" />
                  <div className="h-3.5 w-4/5 animate-pulse rounded bg-white/[0.05]" />
                </div>
              </div>
            ) : isCompactUnavailable ? (
              <div className="space-y-5">
                {item.summary && (
                  <p className="text-[14px] leading-[1.7] text-zinc-300">
                    {item.summary}
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#0D0D10] p-4">
                  <p className="text-[12.5px] text-zinc-400">
                    {isEs
                      ? "El contenido completo está disponible en el portal oficial."
                      : "The full article is available on the official website."}
                  </p>
                  <button
                    type="button"
                    disabled={webCooldown}
                    onClick={() => void handleOpenExternalGuarded()}
                    className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                  >
                    <span>
                      {isEs
                        ? "Leer artículo completo en albiononline.com"
                        : "Read full article on albiononline.com"}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ) : blocks.length === 0 ? (
              <div className="space-y-4">
                <p className="text-[14px] leading-relaxed text-zinc-400">
                  {isEs
                    ? "Este anuncio solo incluye un breve resumen."
                    : "This announcement only includes a brief summary."}
                </p>
                <button
                  type="button"
                  disabled={webCooldown}
                  onClick={() => void handleOpenExternalGuarded()}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                >
                  <span>
                    {isEs
                      ? "Leer artículo completo en albiononline.com"
                      : "Read full article on albiononline.com"}
                  </span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {blocks.map((block, idx) => {
                  switch (block.kind) {
                    case "heading":
                      return (
                        <h3
                          key={`h-${idx}`}
                          className="pt-2 text-[16.5px] font-semibold tracking-tight text-zinc-100"
                        >
                          {block.text}
                        </h3>
                      );
                    case "paragraph":
                      return (
                        <p
                          key={`p-${idx}`}
                          className="text-[14px] leading-[1.7] text-zinc-300"
                        >
                          {block.text}
                        </p>
                      );
                    case "list":
                      return (
                        <ul
                          key={`l-${idx}`}
                          className="list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed text-zinc-300"
                        >
                          {block.items.map((li, liIdx) => (
                            <li key={`li-${idx}-${liIdx}`}>{li}</li>
                          ))}
                        </ul>
                      );
                    case "image":
                      return (
                        <InlineArticleImage
                          key={`img-${idx}`}
                          url={block.url}
                          alt={item.title}
                        />
                      );
                  }
                })}
              </div>
            )}
          </div>
        </article>
      </div>
    </div>,
    document.body,
  );
}

const FeaturedNewsHero = memo(function FeaturedNewsHero({
  item,
  language,
  onSelect,
}: {
  item: AlbionNewsItem;
  language: Language;
  onSelect: (article: AlbionNewsItem) => void;
}) {
  const isEs = language === "es";
  const imgUrl = validImageUrl(item.image_url);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [imgUrl]);

  const resolvedImg =
    imgUrl && !imgFailed ? imgUrl : fallbackBannerForNewsItem(item.id);
  const isFallbackArt = !imgUrl || imgFailed;

  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;
  const categoryBadge = distinctCategoryBadge(item.category, language);

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="group grid w-full grid-cols-1 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113] text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_12px_32px_rgba(0,0,0,0.42)] transition-colors hover:border-white/[0.2] lg:grid-cols-12"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden bg-[#161619] lg:col-span-7 lg:aspect-auto lg:min-h-[340px] xl:min-h-[380px]">
        <img
          src={resolvedImg}
          alt={item.title}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className={`h-full w-full object-cover object-center wl-slide group-hover:scale-[1.03] ${
            isFallbackArt ? "brightness-[0.82] saturate-[0.9]" : ""
          }`}
        />
        {isFallbackArt && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#09090B]/70 via-transparent to-[#09090B]/20"
          />
        )}
      </div>

      <div className="flex flex-col justify-between gap-5 p-6 lg:col-span-5 lg:border-l lg:border-white/[0.08] xl:p-8">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-400">
            {categoryBadge && (
              <span className="rounded border border-white/[0.14] bg-[#161619] px-2 py-0.5 font-medium text-zinc-200">
                {categoryBadge}
              </span>
            )}
            {dateInfo && dateInfo.label !== "—" && (
              <span title={dateInfo.exactUtc} className="tabular-nums">
                {dateInfo.label}
              </span>
            )}
            {dateInfo && dateInfo.label !== "—" && (
              <span className="text-zinc-400">·</span>
            )}
            <span className="text-zinc-400">{item.source}</span>
          </div>

          <h2 className="font-display text-2xl font-semibold leading-snug tracking-[-0.02em] text-white xl:text-[30px]">
            {item.title}
          </h2>

          {item.summary && (
            <p className="line-clamp-4 text-[14px] leading-relaxed text-zinc-400">
              {item.summary}
            </p>
          )}
        </div>

        <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-zinc-100 transition-transform group-hover:translate-x-0.5">
          <span>{isEs ? "Leer artículo" : "Read article"}</span>
        </div>
      </div>
    </button>
  );
});

const NewsGridCard = memo(function NewsGridCard({
  item,
  language,
  onSelect,
}: {
  item: AlbionNewsItem;
  language: Language;
  onSelect: (article: AlbionNewsItem) => void;
}) {
  const isEs = language === "es";
  const imgUrl = validImageUrl(item.image_url);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [imgUrl]);

  const resolvedImg =
    imgUrl && !imgFailed ? imgUrl : fallbackBannerForNewsItem(item.id);
  const isFallbackArt = !imgUrl || imgFailed;

  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;
  const categoryBadge = distinctCategoryBadge(item.category, language);

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="wl-defer [contain-intrinsic-block-size:auto_300px] group flex flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113] text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_8px_24px_rgba(0,0,0,0.34)] hover:border-white/[0.18] hover:bg-[#161619]"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-white/[0.06] bg-[#161619]">
        <img
          src={resolvedImg}
          alt={item.title}
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className={`h-full w-full object-cover object-center wl-slide group-hover:scale-[1.04] ${
            isFallbackArt ? "brightness-[0.82] saturate-[0.9]" : ""
          }`}
        />
        {isFallbackArt && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#09090B]/65 via-transparent to-[#09090B]/20"
          />
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-zinc-400">
            {categoryBadge ? (
              <span className="truncate rounded border border-white/[0.1] bg-[#161619] px-1.5 py-0.5 font-medium text-zinc-300">
                {categoryBadge}
              </span>
            ) : (
              <span className="truncate text-zinc-400">{item.source}</span>
            )}
            <span title={dateInfo?.exactUtc} className="tabular-nums shrink-0">
              {dateInfo && dateInfo.label !== "—" ? dateInfo.label : ""}
            </span>
          </div>

          <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug text-zinc-100 transition-colors group-hover:text-white">
            {item.title}
          </h3>

          {item.summary && (
            <p className="line-clamp-2 text-[12.5px] leading-relaxed text-zinc-400">
              {item.summary}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.06] pt-2.5 text-[11.5px] text-zinc-400">
          <span className="truncate">{item.source}</span>
          <span className="shrink-0 font-medium text-zinc-400 transition-colors group-hover:text-zinc-100">
            {isEs ? "Leer" : "Read"}
          </span>
        </div>
      </div>
    </button>
  );
});

const newsCache = new Map<Language, AlbionNewsItem[]>();

export function NewsView({ language }: NewsViewProps) {
  const isEs = language === "es";
  const [items, setItems] = useState<AlbionNewsItem[]>(
    () => newsCache.get(language) ?? [],
  );
  const [loading, setLoading] = useState(!items.length);
  const request = useRef(0);
  const [selectedArticle, setSelectedArticle] = useState<AlbionNewsItem | null>(
    null,
  );
  const [portalCooldown, setPortalCooldown] = useState(false);
  const portalLockRef = useRef(false);

  const loadNews = useCallback(
    async (forceRefresh = false) => {
      const id = ++request.current;
      if (forceRefresh) setLoading(true);
      try {
        const resp = await api.fetchAlbionNews(language, forceRefresh, 10);
        if (id !== request.current) return;
        if (!resp.items.length && newsCache.get(language)?.length) return;
        newsCache.set(language, resp.items);
        startTransition(() => setItems(resp.items));
      } catch {
        if (id === request.current)
          setItems((prev) => (prev.length ? prev : [...BROWSER_FALLBACK_NEWS]));
      } finally {
        if (id === request.current) startTransition(() => setLoading(false));
      }
    },
    [language],
  );

  useEffect(() => {
    void loadNews(false);
    return () => {
      request.current++;
    };
  }, [loadNews]);

  async function handleOpenPortalGuarded() {
    if (portalLockRef.current || portalCooldown) return;
    portalLockRef.current = true;
    setPortalCooldown(true);
    try {
      await api.openExternalUrl(
        isEs
          ? "https://albiononline.com/es/news"
          : "https://albiononline.com/en/news",
      );
    } finally {
      setTimeout(() => {
        portalLockRef.current = false;
        setPortalCooldown(false);
      }, 2500);
    }
  }

  const featured = items[0] ?? null;
  const rest = items.slice(1);

  return (
    <div className="space-y-5 pb-8">
      {/* Slim Action Bar (no redundant Noticias H1 title) */}
      <div className="flex items-center justify-end gap-2 border-b border-white/[0.08] pb-3">
        <button
          type="button"
          disabled={portalCooldown}
          onClick={() => void handleOpenPortalGuarded()}
          className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
        >
          <span>albiononline.com</span>
          <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadNews(true)}
          className="wl-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-zinc-400 ${loading ? "animate-spin" : ""}`}
          />
          <span>{isEs ? "Actualizar" : "Refresh"}</span>
        </button>
      </div>

      {loading && items.length === 0 ? (
        <div className="space-y-5">
          <div className="h-[360px] w-full animate-pulse rounded-xl border border-white/[0.08] bg-[#111113]" />
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <div
                key={`sk-${i}`}
                className="h-[270px] animate-pulse rounded-xl border border-white/[0.08] bg-[#111113]"
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {featured && (
            <FeaturedNewsHero
              item={featured}
              language={language}
              onSelect={setSelectedArticle}
            />
          )}

          {rest.length > 0 && (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {rest.map((item) => (
                <NewsGridCard
                  key={item.id}
                  item={item}
                  language={language}
                  onSelect={setSelectedArticle}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {selectedArticle && (
        <NewsArticleReaderModal
          item={selectedArticle}
          language={language}
          onClose={() => setSelectedArticle(null)}
        />
      )}
    </div>
  );
}

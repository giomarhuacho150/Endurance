import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ExternalLink,
  Languages,
  Newspaper,
  RefreshCw,
  X,
} from "lucide-react";
import { PageHeader } from "../components/ui";
import { formatHumanTimestamp } from "../lib/i18n";
import { api } from "../lib/tauri";
import type { AlbionNewsItem, Language, NewsBodyBlock } from "../types/pandora";

interface NewsViewProps {
  language: Language;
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
        text: "No se pudo conectar al feed en vivo en este momento. Puedes actualizar más tarde o abrir el portal oficial de Albion Online desde el botón superior.",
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

function localizeCategoryLabel(raw: string, language: Language): string {
  const clean = raw.trim();
  if (!clean) return language === "es" ? "Noticia" : "News";
  if (language !== "es") return clean;
  switch (clean.toLowerCase()) {
    case "patch notes":
      return "Notas de parche";
    case "dev talk":
      return "Charla dev";
    case "season":
      return "Temporada";
    case "event":
      return "Evento";
    case "news":
      return "Noticia";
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
  const coverUrl = validImageUrl(item.image_url);
  const [coverFailed, setCoverFailed] = useState(false);
  const [webCooldown, setWebCooldown] = useState(false);
  const webLockRef = useRef(false);

  // In-app Spanish translation state (backed by cached Rust cmd_translate_news_text)
  const [translatedData, setTranslatedData] = useState<{
    title: string;
    blocks: NewsBodyBlock[];
  } | null>(null);
  const [showTranslated, setShowTranslated] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  useEffect(() => {
    setCoverFailed(false);
    setTranslatedData(null);
    setShowTranslated(false);
    setTranslating(false);
    setTranslateError(null);
  }, [item.id, coverUrl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const originalBlocks = useMemo<NewsBodyBlock[]>(
    () =>
      item.body_blocks && item.body_blocks.length > 0
        ? item.body_blocks
        : item.summary
          ? [{ kind: "paragraph", text: item.summary }]
          : [],
    [item.body_blocks, item.summary],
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

    // Flatten title + textual body blocks in exact order, keeping Image blocks untouched.
    const segments: string[] = [item.title];
    for (const block of originalBlocks) {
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
      const res = await api.translateNewsText(item.id, segments, "es");
      const out = res.texts;
      let cursor = 0;
      const nextTitle = out[cursor++] || item.title;
      const nextBlocks: NewsBodyBlock[] = originalBlocks.map((block) => {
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

  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;
  const displayedTitle =
    showTranslated && translatedData ? translatedData.title : item.title;
  const blocks: NewsBodyBlock[] =
    showTranslated && translatedData ? translatedData.blocks : originalBlocks;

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
      <div className="wl-modal-surface wl-animate-gate flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl">
        {/* Sticky Reader Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0D0D10] px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-zinc-400">
            <span className="rounded border border-white/[0.1] bg-[#161619] px-2 py-0.5 font-medium text-zinc-200">
              {localizeCategoryLabel(item.category, language)}
            </span>
            {dateInfo && dateInfo.label !== "—" && (
              <span title={dateInfo.exactUtc} className="tabular-nums">
                {dateInfo.label}
              </span>
            )}
            <span className="text-zinc-600">·</span>
            <span className="truncate text-zinc-500">{item.source}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isEs && (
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

          {coverUrl && !coverFailed && (
            <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-white/[0.08] bg-[#09090B]">
              <img
                src={coverUrl}
                alt={displayedTitle}
                decoding="async"
                onError={() => setCoverFailed(true)}
                className="h-full w-full object-cover object-center"
              />
            </div>
          )}

          <div className="space-y-4 px-6 py-6 sm:px-8 sm:py-7">
            <h2 className="font-display text-[22px] font-bold leading-snug tracking-tight text-white sm:text-[26px]">
              {displayedTitle}
            </h2>

            {blocks.length === 0 ? (
              <p className="text-[14px] leading-relaxed text-zinc-400">
                {isEs
                  ? "Este artículo no incluye texto completo en el resumen. Usa «Abrir en web» para verlo en albiononline.com."
                  : "This article has no full text excerpt attached. Use «Open on web» to read it on albiononline.com."}
              </p>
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

function FeaturedNewsHero({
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

  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="wl-animate-card group relative block w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113] text-left transition-colors hover:border-white/[0.2]"
    >
      <div className="relative aspect-[16/9] max-h-[420px] w-full overflow-hidden bg-[#161619]">
        {imgUrl && !imgFailed ? (
          <img
            src={imgUrl}
            alt={item.title}
            decoding="async"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-center transition-transform duration-500 ease-out group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[#141417]">
            <Newspaper className="h-12 w-12 text-zinc-700" />
          </div>
        )}

        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "linear-gradient(180deg, rgba(9,9,11,0.05) 0%, rgba(9,9,11,0.12) 45%, rgba(9,9,11,0.82) 78%, rgba(9,9,11,0.97) 100%)",
          }}
        />

        <div className="absolute inset-x-0 bottom-0 p-6 sm:p-8">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-300">
            <span className="rounded border border-white/[0.16] bg-[#09090B]/75 px-2 py-0.5 font-medium text-zinc-100 backdrop-blur-sm">
              {localizeCategoryLabel(item.category, language)}
            </span>
            {dateInfo && dateInfo.label !== "—" && (
              <span
                title={dateInfo.exactUtc}
                className="tabular-nums text-zinc-300"
              >
                {dateInfo.label}
              </span>
            )}
            <span className="text-zinc-500">·</span>
            <span className="text-zinc-400">{item.source}</span>
          </div>

          <h2 className="font-display mt-2.5 max-w-3xl text-[22px] font-bold leading-snug tracking-tight text-white sm:text-[28px]">
            {item.title}
          </h2>

          {item.summary && (
            <p className="mt-2 line-clamp-2 max-w-2xl text-[13.5px] leading-relaxed text-zinc-300">
              {item.summary}
            </p>
          )}

          <div className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-zinc-100 transition-transform group-hover:translate-x-0.5">
            <span>{isEs ? "Leer artículo" : "Read article"}</span>
          </div>
        </div>
      </div>
    </button>
  );
}

function NewsGridCard({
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

  const dateInfo = item.published_at_utc
    ? formatHumanTimestamp(item.published_at_utc, language)
    : null;

  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className="wl-animate-card group flex flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113] text-left transition-all duration-150 hover:border-white/[0.18] hover:bg-[#161619]"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-white/[0.06] bg-[#161619]">
        {imgUrl && !imgFailed ? (
          <img
            src={imgUrl}
            alt={item.title}
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[#141417]">
            <Newspaper className="h-8 w-8 text-zinc-700" />
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between gap-3 p-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-zinc-500">
            <span className="truncate font-medium text-zinc-400">
              {localizeCategoryLabel(item.category, language)}
            </span>
            <span
              title={dateInfo?.exactUtc}
              className="tabular-nums shrink-0"
            >
              {dateInfo && dateInfo.label !== "—" ? dateInfo.label : item.source}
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

        <div className="flex items-center justify-between border-t border-white/[0.06] pt-2.5 text-[11.5px] text-zinc-500">
          <span className="truncate">{item.source}</span>
          <span className="shrink-0 font-medium text-zinc-400 transition-colors group-hover:text-zinc-100">
            {isEs ? "Leer" : "Read"}
          </span>
        </div>
      </div>
    </button>
  );
}

export function NewsView({ language }: NewsViewProps) {
  const isEs = language === "es";
  const [items, setItems] = useState<AlbionNewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedArticle, setSelectedArticle] =
    useState<AlbionNewsItem | null>(null);
  const [portalCooldown, setPortalCooldown] = useState(false);
  const portalLockRef = useRef(false);

  const loadNews = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const resp = await api.fetchAlbionNews(language, forceRefresh, 10);
        setItems(resp.items);
      } catch {
        setItems([...BROWSER_FALLBACK_NEWS]);
      } finally {
        setLoading(false);
      }
    },
    [language],
  );

  useEffect(() => {
    void loadNews(false);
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
      <PageHeader
        title={isEs ? "Noticias" : "News"}
        subtitle={
          isEs
            ? "Anuncios oficiales, notas de parche y eventos de Albion Online."
            : "Official announcements, patch notes, and Albion Online events."
        }
        actions={
          <>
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
          </>
        }
      />

      {loading && items.length === 0 ? (
        <div className="space-y-5">
          <div className="h-[340px] w-full animate-pulse rounded-xl border border-white/[0.08] bg-[#111113]" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={`sk-${i}`}
                className="h-[270px] animate-pulse rounded-xl border border-white/[0.08] bg-[#111113]"
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {featured && (
            <FeaturedNewsHero
              item={featured}
              language={language}
              onSelect={setSelectedArticle}
            />
          )}

          {rest.length > 0 && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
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

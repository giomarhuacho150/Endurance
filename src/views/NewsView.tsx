import { ExternalLink, Newspaper, RefreshCw, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatHumanTimestamp, TEXT } from "../lib/i18n";
import { api } from "../lib/tauri";
import { useBrowserLink } from "../lib/useBrowserLink";
import type { AlbionNewsItem, AlbionNewsResponse, Language, NewsBodyBlock } from "../types/endurance";

const skeleton =
    "news-card rounded-xl before:block before:h-3/5 before:rounded-t-xl before:bg-white/[0.06] motion-safe:before:animate-pulse after:mx-5 after:mt-5 after:block after:h-3 after:w-2/3 after:rounded after:bg-white/10";
const newsAction =
    "endurance-press endurance-sunlight-hover relative border border-white/10 bg-white/5 font-medium text-zinc-200 hover:text-white focus-visible:text-ice disabled:opacity-50";

// Some cards include the portal's link label in the scraped text.
function cleanCardText(text: string) {
    return text.replace(/\b(see article|read (more|article)|ver artículo|leer más)\b[\s.…»→]*$/iu, "").trim();
}

type NewsArticle = AlbionNewsItem & { originalBlocks?: NewsBodyBlock[] };

const MAX_NEWS_FEED_ITEMS = 25;

// The es command also returns official Steam announcements when Albion is blocked
// or tops up short web pages. Translate cards together and defer full bodies until opened.
async function localizedArticles(response: AlbionNewsResponse, language: Language): Promise<NewsArticle[]> {
    const cards = response.items
        .map(item => ({
            ...item,
            title: cleanCardText(item.title),
            summary: cleanCardText(item.summary),
        }))
        .filter(item => item.title)
        .slice(0, MAX_NEWS_FEED_ITEMS);
    if (!cards.length || language === "en") return cards;

    const localized = (item: AlbionNewsItem) => item.source === "albiononline.com" && !/\/en\/news\//i.test(item.url);
    const pending = cards.filter(item => !localized(item));
    if (!pending.length) return cards;

    // An empty cache key lets Rust hash the actual text, including editorial updates.
    const segments = pending.flatMap(({ title, summary }) => [title, summary]);
    let texts: string[];
    try {
        ({ texts } = await api.translateNewsText("", segments, "es"));
    } catch {
        // A translation outage should never shrink the official edition.
        try {
            const titles = await api.translateNewsText(
                "",
                pending.map(item => item.title),
                "es",
            );
            texts = titles.texts.flatMap((title, i) => [title, pending[i].summary]);
        } catch {
            return cards;
        }
    }
    let index = 0;
    return cards.map(item => {
        if (localized(item)) return item;
        return {
            ...item,
            title: cleanCardText(texts[index++] || item.title),
            summary: cleanCardText(texts[index++] || item.summary),
            originalBlocks: item.body_blocks ?? [],
            body_blocks: [],
        };
    });
}

async function translateBody(blocks: NewsBodyBlock[]): Promise<NewsBodyBlock[]> {
    const segments = blocks.flatMap(block => {
        if (block.kind === "image") return [];
        return block.kind === "list" ? block.items : [block.text];
    });
    const translated: string[] = [];
    // The native translation command accepts at most 120 segments per call.
    for (let start = 0; start < segments.length; start += 120) {
        const { texts } = await api.translateNewsText("", segments.slice(start, start + 120), "es");
        translated.push(...texts);
    }
    let index = 0;
    return blocks.map(block => {
        if (block.kind === "image") return block;
        if (block.kind === "list") {
            return { ...block, items: block.items.map(() => translated[index++]) };
        }
        return { ...block, text: translated[index++] };
    });
}

function distinctCategoryBadge(raw: string, language: Language): string | null {
    const t = TEXT[language];
    switch (raw.trim().toLowerCase()) {
        case "patch notes":
        case "parches":
        case "parche":
            return t.newsPatch;
        case "dev talk":
        case "charla dev":
            return t.newsTalk;
        case "season":
        case "temporada":
            return t.newsSeason;
        case "event":
        case "evento":
            return t.newsEvent;
        default:
            return null;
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
    const basename = lastSegment.length >= 8 && /\.(jpg|jpeg|png|webp|gif)$/.test(lastSegment) ? lastSegment : null;
    return { pathKey, basename };
}

function sameArticleImage(a: string | null | undefined, b: string | null | undefined): boolean {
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

function InlineArticleImage({ url, alt }: { url: string; alt: string }) {
    const [failed, setFailed] = useState(false);
    const cleanUrl = validImageUrl(url);
    if (!cleanUrl || failed) return null;
    return (
        <figure className="my-4 overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.035]">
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

function artworkModeForSize(width: number, height: number): "photo" | "icon" | "strip" {
    if (!width || !height) return "photo";
    const ratio = width / height;
    if (ratio >= 2.6 && height <= 400) return "strip";
    if (ratio >= 0.82 && ratio <= 1.22 && Math.max(width, height) <= 1200) return "icon";
    return "photo";
}

function NewsArtwork({ url, title }: { url: string | null; title: string }) {
    const [failed, setFailed] = useState(false);
    const [artworkMode, setArtworkMode] = useState<"photo" | "icon" | "strip">("photo");
    const imageRef = useRef<HTMLImageElement>(null);
    useEffect(() => {
        setFailed(false);
        setArtworkMode("photo");
        const image = imageRef.current;
        if (image?.complete && image.naturalWidth && image.naturalHeight) {
            setArtworkMode(artworkModeForSize(image.naturalWidth, image.naturalHeight));
        }
    }, [url]);

    if (!url || failed) {
        return (
            <div className="absolute inset-0 grid place-items-center bg-[radial-gradient(circle_at_30%_20%,rgba(245,158,11,0.16),transparent_55%),radial-gradient(circle_at_75%_80%,rgba(56,189,248,0.14),transparent_55%),linear-gradient(135deg,rgba(18,20,28,0.96),rgba(10,12,18,0.98))] text-zinc-400">
                <div className="grid size-16 place-items-center rounded-2xl border border-white/[0.08] bg-white/[0.04] shadow-inner">
                    <Newspaper aria-label={title} className="size-8 stroke-[1.4]" />
                </div>
            </div>
        );
    }

    const isContained = artworkMode === "icon" || artworkMode === "strip";

    return (
        <>
            {isContained && (
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_35%,rgba(245,158,11,0.14),transparent_60%),linear-gradient(180deg,rgba(16,18,26,0.92),rgba(10,12,18,0.98))]" />
            )}
            <img
                src={url}
                ref={imageRef}
                alt=""
                draggable={false}
                loading="lazy"
                decoding="async"
                onLoad={event => {
                    const { naturalWidth, naturalHeight } = event.currentTarget;
                    setArtworkMode(artworkModeForSize(naturalWidth, naturalHeight));
                }}
                onError={() => setFailed(true)}
                className={
                    isContained
                        ? "relative z-10 mx-auto max-h-[78%] max-w-[88%] object-contain drop-shadow-[0_12px_28px_rgba(0,0,0,0.65)]"
                        : "absolute inset-0 size-full object-cover object-center"
                }
            />
        </>
    );
}

function NewsArticleReaderModal({
    item,
    language,
    onNotify,
    onClose,
}: {
    item: NewsArticle;
    language: Language;
    onNotify?: (msg: string) => void;
    onClose: () => void;
}) {
    const t = TEXT[language];
    const initialCoverUrl = validImageUrl(item.image_url);
    const [fetchedCoverUrl, setFetchedCoverUrl] = useState<string | null>(null);
    const [coverFailed, setCoverFailed] = useState(false);
    const articleLink = useBrowserLink(item.url, language, onNotify);

    // On-demand full article body state
    const [fetchedBlocks, setFetchedBlocks] = useState<NewsBodyBlock[] | null>(null);
    const [loadingBody, setLoadingBody] = useState(false);
    const [bodyUnavailable, setBodyUnavailable] = useState(false);

    const initialBlocksLen = useMemo(() => measureBlocksTextLength(item.body_blocks), [item.body_blocks]);
    const needsOnDemandBody = initialBlocksLen < 240;

    useEffect(() => {
        setCoverFailed(false);
        setFetchedCoverUrl(null);
        setFetchedBlocks(null);
        setBodyUnavailable(false);

        if (!needsOnDemandBody) {
            setLoadingBody(false);
            return;
        }

        let active = true;
        setLoadingBody(true);
        const body = item.originalBlocks?.length
            ? translateBody(item.originalBlocks).then(body_blocks => ({
                  body_blocks,
                  is_spanish: true,
                  image_url: item.image_url,
              }))
            : api.fetchNewsArticleBody(item.url, item.title);
        body.then(res => {
            if (!active) return;
            if (res.image_url) {
                setFetchedCoverUrl(validImageUrl(res.image_url));
            }
            if (res.is_spanish === (language === "es") && measureBlocksTextLength(res.body_blocks) > 0) {
                setFetchedBlocks(res.body_blocks);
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
    }, [item, language, needsOnDemandBody]);

    const readerRef = useRef<HTMLDialogElement>(null);
    useLayoutEffect(() => {
        const reader = readerRef.current;
        reader?.showModal();
        return () => reader?.close();
    }, []);

    const effectiveBlocks = useMemo<NewsBodyBlock[]>(() => {
        if (fetchedBlocks && fetchedBlocks.length > 0) return fetchedBlocks;
        if (item.body_blocks && item.body_blocks.length > 0) {
            return item.body_blocks;
        }
        return item.summary ? [{ kind: "paragraph", text: item.summary }] : [];
    }, [fetchedBlocks, item.body_blocks, item.summary]);

    const coverUrl = !coverFailed ? initialCoverUrl || fetchedCoverUrl : null;
    const dateInfo = item.published_at_utc ? formatHumanTimestamp(item.published_at_utc, language) : null;
    const categoryBadge = distinctCategoryBadge(item.category, language);
    const blocks = useMemo<NewsBodyBlock[]>(() => {
        const seenInlineImages: string[] = [];
        return effectiveBlocks.filter(block => {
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
            if (seenInlineImages.some(prev => sameArticleImage(prev, clean))) {
                return false;
            }
            seenInlineImages.push(clean);
            return true;
        });
    }, [effectiveBlocks, initialCoverUrl, fetchedCoverUrl, coverUrl]);
    const isCompactUnavailable = !loadingBody && bodyUnavailable;

    return createPortal(
        <dialog
            ref={readerRef}
            onCancel={onClose}
            aria-label={item.title}
            onMouseDown={e => {
                if (e.target === e.currentTarget) onClose();
            }}
            className="endurance-modal-dialog fixed inset-0 m-0 flex h-screen max-h-none w-screen max-w-none items-center justify-center border-0 bg-transparent p-4 text-white [&_:focus-visible]:outline-ice"
        >
            <div aria-hidden="true" className="endurance-modal-scrim pointer-events-none fixed inset-0" />
            <div
                className={`endurance-obsidian-shell relative z-10 flex max-h-[min(88vh,1040px)] w-[92vw] flex-col overflow-hidden rounded-2xl ${
                    isCompactUnavailable ? "max-w-xl" : "max-w-4xl"
                }`}
            >
                {/* Sticky Reader Header */}
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.10] bg-white/[0.03] px-5 py-3.5">
                    <div className="endurance-swap flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-zinc-300">
                        {categoryBadge && (
                            <span className="rounded border border-white/[0.1] bg-white/[0.05] px-2 py-0.5 font-medium text-zinc-200">
                                {categoryBadge}
                            </span>
                        )}
                        {dateInfo && dateInfo.label !== "—" && (
                            <span title={dateInfo.exactUtc} className="tabular-nums">
                                {dateInfo.label}
                            </span>
                        )}
                        {dateInfo && dateInfo.label !== "—" && <span className="text-zinc-300">·</span>}
                        <span className="truncate text-zinc-300">Albion Online</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                        <button
                            type="button"
                            disabled={articleLink.busy}
                            onClick={() => void articleLink.open()}
                            className={
                                newsAction + " inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
                            }
                        >
                            <span>{articleLink.busy ? t.browserOpening : t.newsOpen}</span>
                            <ExternalLink className="h-3.5 w-3.5 text-zinc-300" />
                        </button>

                        <button
                            type="button"
                            onClick={onClose}
                            aria-label={t.close}
                            className="endurance-press endurance-sunlight-hover relative rounded-md p-1.5 text-zinc-300 hover:text-ice focus-visible:text-ice"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>

                {/* Scrollable Editorial Reader Body */}
                <article className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    <div
                        className={`relative w-full overflow-hidden border-b border-white/[0.08] bg-white/[0.035] ${
                            isCompactUnavailable ? "aspect-[21/9]" : "aspect-[16/9]"
                        }`}
                    >
                        <NewsArtwork url={coverUrl} title={item.title} />
                    </div>

                    <div className="space-y-4 px-6 pt-6 pb-10 sm:px-8 sm:pt-7 sm:pb-12">
                        <h2 className="font-display text-[22px] font-bold leading-snug tracking-tight text-white sm:text-[26px]">
                            {item.title}
                        </h2>

                        {loadingBody ? (
                            <div className="space-y-3 pt-1">
                                {item.summary && (
                                    <p className="text-[14px] leading-[1.7] text-zinc-300">{item.summary}</p>
                                )}
                                <div className="space-y-2.5 pt-2">
                                    <div className="h-3.5 w-11/12 motion-safe:animate-pulse rounded bg-white/[0.07]" />
                                    <div className="h-3.5 w-full motion-safe:animate-pulse rounded bg-white/[0.06]" />
                                    <div className="h-3.5 w-4/5 motion-safe:animate-pulse rounded bg-white/[0.05]" />
                                </div>
                            </div>
                        ) : isCompactUnavailable ? (
                            <div className="space-y-5">
                                {item.summary && (
                                    <p className="text-[14px] leading-[1.7] text-zinc-300">{item.summary}</p>
                                )}
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.10] bg-black/22 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.10)]">
                                    <p className="text-[12.5px] text-zinc-300">{t.newsOriginal}</p>
                                    <button
                                        type="button"
                                        disabled={articleLink.busy}
                                        onClick={() => void articleLink.open()}
                                        className="endurance-press endurance-sunlight-active relative bg-ice/10 font-semibold text-ice hover:bg-ice/15 disabled:opacity-50 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                                    >
                                        <span>{t.newsReadFull}</span>
                                        <ExternalLink className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </div>
                        ) : blocks.length === 0 ? (
                            <div className="space-y-4">
                                <p className="text-[14px] leading-relaxed text-zinc-300">{t.newsSummaryOnly}</p>
                                <button
                                    type="button"
                                    disabled={articleLink.busy}
                                    onClick={() => void articleLink.open()}
                                    className="endurance-press endurance-sunlight-active relative bg-ice/10 font-semibold text-ice hover:bg-ice/15 disabled:opacity-50 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px]"
                                >
                                    <span>{t.newsReadFull}</span>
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
                                                    className="pt-2 text-[16.5px] font-semibold tracking-tight text-white"
                                                >
                                                    {block.text}
                                                </h3>
                                            );
                                        case "paragraph":
                                            return (
                                                <p key={`p-${idx}`} className="text-[14px] leading-[1.7] text-zinc-300">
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
                                <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.12] bg-black/24 p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]">
                                    <div className="space-y-1">
                                        <p className="font-display text-[15px] font-semibold text-white">
                                            {t.newsFullAvailable}
                                        </p>
                                        <p className="text-[13px] text-zinc-300">{t.newsFullExtras}</p>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={articleLink.busy}
                                        onClick={() => void articleLink.open()}
                                        className="endurance-press endurance-sunlight-active relative inline-flex shrink-0 items-center gap-2 rounded-lg border border-ice/35 bg-ice/[0.14] px-4 py-2 text-[13px] font-semibold text-ice hover:bg-ice/[0.22] disabled:opacity-50"
                                    >
                                        <span>{articleLink.busy ? t.browserOpening : t.newsContinue}</span>
                                        <ExternalLink className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </article>
            </div>
        </dialog>,
        document.body,
    );
}

const FeaturedNewsHero = memo(function FeaturedNewsHero({
    item,
    language,
    onSelect,
}: {
    item: NewsArticle;
    language: Language;
    onSelect: (article: NewsArticle) => void;
}) {
    const imageUrl = validImageUrl(item.image_url);

    const dateInfo = item.published_at_utc ? formatHumanTimestamp(item.published_at_utc, language) : null;
    const categoryBadge = distinctCategoryBadge(item.category, language);

    return (
        <button
            type="button"
            onClick={() => onSelect(item)}
            className="news-card endurance-sunlight-hover endurance-press relative focus-visible:outline-ice group grid w-full grid-cols-1 overflow-hidden rounded-xl text-left lg:grid-cols-12"
        >
            <div
                className={`relative grid aspect-[16/9] w-full place-items-center overflow-hidden bg-white/[0.025] lg:col-span-7 lg:aspect-auto lg:h-full lg:min-h-[300px] xl:min-h-[340px] ${imageUrl ? "" : "text-zinc-500"}`}
            >
                <NewsArtwork url={imageUrl} title={item.title} />
            </div>

            <div className="flex flex-col justify-between gap-5 p-6 lg:col-span-5 lg:border-l lg:border-white/[0.08] xl:p-8">
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-300">
                        {categoryBadge && (
                            <span className="rounded border border-white/[0.14] bg-white/[0.06] px-2 py-0.5 font-medium text-zinc-200">
                                {categoryBadge}
                            </span>
                        )}
                        {dateInfo && dateInfo.label !== "—" && (
                            <span title={dateInfo.exactUtc} className="tabular-nums">
                                {dateInfo.label}
                            </span>
                        )}
                        {dateInfo && dateInfo.label !== "—" && <span className="text-zinc-300">·</span>}
                        <span className="text-zinc-300">Albion Online</span>
                    </div>

                    <h2 className="font-display text-2xl font-semibold leading-snug tracking-[-0.02em] text-white xl:text-[30px]">
                        {item.title}
                    </h2>

                    {item.summary && (
                        <p className="line-clamp-4 text-[14px] leading-relaxed text-zinc-300">{item.summary}</p>
                    )}
                </div>

                <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-white motion-safe:transition-transform duration-400 ease-(--wl-ease) motion-safe:group-hover:translate-x-0.5">
                    <span className="group-hover:text-ice group-focus-visible:text-ice">{TEXT[language].newsRead}</span>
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
    item: NewsArticle;
    language: Language;
    onSelect: (article: NewsArticle) => void;
}) {
    const imageUrl = validImageUrl(item.image_url);

    const dateInfo = item.published_at_utc ? formatHumanTimestamp(item.published_at_utc, language) : null;
    const categoryBadge = distinctCategoryBadge(item.category, language);

    return (
        <button
            type="button"
            onClick={() => onSelect(item)}
            className="group flex flex-col overflow-hidden news-card endurance-sunlight-hover endurance-press relative focus-visible:outline-ice rounded-xl text-left"
        >
            <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-white/[0.06] bg-white/[0.04]">
                <NewsArtwork url={imageUrl} title={item.title} />
            </div>

            <div className="flex w-full flex-1 flex-col justify-between gap-4 p-5">
                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[12px] text-zinc-300">
                        {categoryBadge ? (
                            <span className="truncate rounded border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 font-medium text-zinc-300">
                                {categoryBadge}
                            </span>
                        ) : (
                            <span className="truncate text-zinc-300">Albion Online</span>
                        )}
                        <span title={dateInfo?.exactUtc} className="tabular-nums shrink-0">
                            {dateInfo && dateInfo.label !== "—" ? dateInfo.label : ""}
                        </span>
                    </div>

                    <h3 className="font-display line-clamp-2 text-base font-semibold leading-snug text-white">
                        {item.title}
                    </h3>

                    {item.summary && (
                        <p className="line-clamp-2 text-[13px] leading-relaxed text-zinc-300">{item.summary}</p>
                    )}
                </div>

                <div className="flex items-center justify-between border-t border-white/[0.06] pt-2.5 text-[12px] text-zinc-300">
                    <span className="truncate">{categoryBadge ? "Albion Online" : ""}</span>
                    <span className="shrink-0 font-medium text-white motion-safe:transition-colors duration-400 ease-(--wl-ease) group-hover:text-ice group-focus-visible:text-ice">
                        {TEXT[language].newsRead}
                    </span>
                </div>
            </div>
        </button>
    );
});

const newsCache: Record<Language, NewsArticle[]> = { es: [], en: [] };

interface NewsViewProps {
    language?: Language;
    onNotify?: (msg: string) => void;
}

export function NewsView({ language = "es", onNotify }: NewsViewProps = {}) {
    const t = TEXT[language];
    const [items, setItems] = useState(newsCache[language]);
    const [loading, setLoading] = useState(!items.length);
    const request = useRef(0);
    const refreshing = useRef<number | null>(null);
    const [selectedArticle, setSelectedArticle] = useState<NewsArticle | null>(null);
    const portal = useBrowserLink(`https://albiononline.com/${language}/news`, language, onNotify);

    const loadNews = useCallback(
        async (forceRefresh = false) => {
            if (refreshing.current === request.current) return;
            const id = ++request.current;
            if (forceRefresh) refreshing.current = id;
            if (forceRefresh) setLoading(true);
            try {
                const resp = await api.fetchAlbionNews(language, forceRefresh, MAX_NEWS_FEED_ITEMS);
                if (id !== request.current || resp.is_fallback) return;
                const articles = await localizedArticles(resp, language);
                if (id !== request.current || !articles.length) return;
                newsCache[language] = articles;
                setItems(articles);
            } catch {
                // Keep the last edition, or show the portal link below.
            } finally {
                if (refreshing.current === id) refreshing.current = null;
                if (id === request.current) setLoading(false);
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

    const featured = items[0] ?? null;
    const gridItems = items.slice(1);

    return (
        <div className="space-y-5 pb-8 [&_:focus-visible]:outline-ice">
            {/* Slim Action Bar (no redundant Noticias H1 title) */}
            <div className="flex items-center justify-end gap-2 border-b border-white/[0.08] pb-3">
                <button
                    type="button"
                    disabled={portal.busy}
                    onClick={() => void portal.open()}
                    className={newsAction + " inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"}
                >
                    <span>albiononline.com</span>
                    <ExternalLink className="h-3.5 w-3.5 text-zinc-300" />
                </button>
                <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadNews(true)}
                    className={newsAction + " inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px]"}
                >
                    <RefreshCw className={`h-3.5 w-3.5 text-zinc-300 ${loading ? "motion-safe:animate-spin" : ""}`} />
                    <span>{t.forceRefresh}</span>
                </button>
            </div>

            {loading && items.length === 0 ? (
                <div className="space-y-5">
                    <div className={skeleton + " h-[360px] w-full"} />
                    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                        {Array.from({ length: 6 }, (_, i) => (
                            <div key={`sk-${i}`} className={skeleton + " h-[270px]"} />
                        ))}
                    </div>
                </div>
            ) : !featured ? (
                <div role="status" className="py-16 text-center">
                    <h2 className="text-xl font-semibold">{t.newsError}</h2>
                    <p className="mt-2 text-[13px] text-zinc-300">{t.newsTryAgain}</p>
                </div>
            ) : (
                <div className="space-y-6">
                    <FeaturedNewsHero language={language} item={featured} onSelect={setSelectedArticle} />

                    {gridItems.length > 0 && (
                        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                            {gridItems.map(item => (
                                <NewsGridCard
                                    key={item.id}
                                    language={language}
                                    item={item}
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
                    onNotify={onNotify}
                    onClose={() => setSelectedArticle(null)}
                />
            )}
        </div>
    );
}

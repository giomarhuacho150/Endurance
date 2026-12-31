const ORIGINS: Record<string, string> = {
    "gameinfo-americas": "https://gameinfo.albiononline.com",
    "gameinfo-europe": "https://gameinfo-ams.albiononline.com",
    "gameinfo-asia": "https://gameinfo-sgp.albiononline.com",
    "market-americas": "https://west.albion-online-data.com",
    "market-europe": "https://europe.albion-online-data.com",
    "market-asia": "https://east.albion-online-data.com",
    "official-news": "https://albiononline.com",
    "official-status-americas": "https://serverstatus.albiononline.com",
    "official-status-europe": "https://serverstatus-ams.albiononline.com",
    "official-status-asia": "https://serverstatus-sgp.albiononline.com",
    "steam-news": "https://api.steampowered.com",
};

const ALLOWED_HOST = /(^|\.)(albiononline\.com|albion-online-data\.com)$/i;

export async function onRequest(context: {
    request: Request;
    params: { path?: string | string[] };
}): Promise<Response> {
    const segments = Array.isArray(context.params.path)
        ? context.params.path
        : (context.params.path ?? "").split("/").filter(Boolean);
    const [service, ...path] = segments;
    const origin = service ? ORIGINS[service] : undefined;
    if (!origin || !path.length) return new Response("Not found", { status: 404 });

    const target = new URL(`/${path.map(encodeURIComponent).join("/")}`, origin);
    target.search = new URL(context.request.url).search;
    const targetHost = target.hostname.toLowerCase();
    if (targetHost !== "api.steampowered.com" && !ALLOWED_HOST.test(targetHost)) {
        return new Response("Upstream host is not allowed", { status: 403 });
    }
    if (context.request.method !== "GET" && context.request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const upstream = await fetch(target, {
        method: context.request.method,
        headers: { Accept: context.request.headers.get("Accept") ?? "application/json" },
    });
    const response = new Response(upstream.body, upstream);
    response.headers.set("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=120");
    response.headers.set("Access-Control-Allow-Origin", "*");
    return response;
}

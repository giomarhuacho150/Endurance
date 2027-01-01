import { formatUtcStamp } from "./clock.ts";
import { canonicalItemId, itemSupportsQuality } from "./albionItems";
import { api, copyToClipboard } from "./tauri";
import { isTauriRuntime } from "./webAdapter.ts";

export interface AuditCardData {
    player: string;
    context: string;
    status: string;
    tone: string;
    summary: string;
    items: { name: string; detail: string; id: string; quality: number }[];
}

export async function copyAuditCard(card: AuditCardData) {
    // Keep user text inert in Discord (including @everyone and role mentions).
    const lines = [
        `**${card.player} · ${card.status}**`,
        card.context,
        card.summary,
        ...card.items.map(row => `• ${row.name} · ${row.detail}`),
    ];
    let text = lines.join("\n").replaceAll("@", "@\u200b");
    if (text.length > 2000) text = text.slice(0, 1990).replace(/\n[^\n]*$/, "") + "\n…";
    return copyToClipboard(text);
}

async function sprite({ id, quality }: AuditCardData["items"][number]) {
    const canonical = canonicalItemId(id);
    if (!canonical) return;
    const effectiveQuality = itemSupportsQuality(canonical) ? quality || 1 : 1;
    try {
        const png = await api.getAuditSprite(canonical, effectiveQuality);
        const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
        try {
            const image = new Image();
            image.decoding = "async";
            image.src = url;
            await image.decode();
            return image;
        } finally {
            URL.revokeObjectURL(url);
        }
    } catch {
        // The full item name and enchantment remain usable offline.
        return undefined;
    }
}

// Bound concurrency for long inventories. One unavailable icon should never
// hold up the download or discard the other sprites.
async function cardSprites(items: AuditCardData["items"]) {
    const images: (HTMLImageElement | undefined)[] = [];
    let next = 0;
    let expired = false;
    async function load() {
        while (!expired && next < items.length) {
            const i = next++;
            images[i] = await sprite(items[i]);
        }
    }
    let timer: number | undefined;
    await Promise.race([
        Promise.all(Array.from({ length: Math.min(items.length, 6) }, load)),
        new Promise<void>(resolve => {
            timer = window.setTimeout(resolve, 8000);
        }),
    ]);
    clearTimeout(timer);
    expired = true;
    return images;
}

export async function downloadAuditCard(card: AuditCardData) {
    const ui = '"Plus Jakarta Sans Variable",sans-serif';
    const display = '"Space Grotesk Variable",sans-serif';
    const [images] = await Promise.all([
        cardSprites(card.items),
        document.fonts.load("600 16px " + ui),
        document.fonts.load("700 36px " + display),
    ]);
    const width = 720,
        height = 198 + card.items.length * 62;
    const scale = Math.min(2, 16000 / height, Math.sqrt(16000000 / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.scale(scale, scale);
    ctx.fillStyle = "#111114";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = card.tone;
    ctx.fillRect(0, 0, width, 4);
    function line(text: string, x: number, y: number, font: string, color = "#F4F4F5", limit = width - 64) {
        if (!ctx) return;
        ctx.fillStyle = color;
        ctx.font = font;
        ctx.fillText(text, x, y, limit);
    }
    line(card.context, 32, 38, "600 15px " + ui, "#D4D4D8");
    line(card.player, 32, 87, "700 36px " + display, "#F4F4F5", 440);
    ctx.textAlign = "right";
    line(card.status, width - 32, 84, "700 21px " + display, card.tone, 190);
    ctx.textAlign = "left";
    line(card.summary, 32, 123, "600 16px " + ui, "#D4D4D8");
    card.items.forEach((row, i) => {
        const y = 144 + i * 62;
        ctx.fillStyle = "#29292E";
        ctx.fillRect(32, y, width - 64, 1);
        const icon = images?.[i];
        if (icon) ctx.drawImage(icon, 32, y + 8, 46, 46);
        else line(String(i + 1), 42, y + 37, "600 16px " + display, "#A1A1AA");
        line(row.name, 94, y + 26, "700 17px " + ui, "#F4F4F5", 590);
        line(row.detail, 94, y + 48, "600 14px " + ui, "#D4D4D8", 590);
    });
    line(
        "Endurance   ·   " + formatUtcStamp(new Date()),
        32,
        height - 20,
        "600 13px " + ui,
        "#A1A1AA",
    );
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) return false;
    if (isTauriRuntime()) {
        return api.saveAuditCard(await blob.arrayBuffer());
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "endurance-" + card.player.replace(/[^\w-]/g, "_").slice(0, 64) + ".png";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    return true;
}

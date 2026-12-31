import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
    plugins: [react(), tailwindcss()],
    clearScreen: false,
    build: {
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (!id.includes("/node_modules/")) return;
                    if (id.includes("/lightweight-charts/")) return "charts";
                    if (/\/(react|react-dom|scheduler)\//.test(id)) return "react";
                    return "vendor";
                },
            },
        },
    },
    server: {
        port: 1420,
        strictPort: true,
        host: host || false,
        hmr: host
            ? {
                  protocol: "ws",
                  host,
                  port: 1421,
              }
            : undefined,
        proxy: {
            "/api/proxy/gameinfo-americas": {
                target: "https://gameinfo.albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/gameinfo-americas/, ""),
            },
            "/api/proxy/gameinfo-europe": {
                target: "https://gameinfo-ams.albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/gameinfo-europe/, ""),
            },
            "/api/proxy/gameinfo-asia": {
                target: "https://gameinfo-sgp.albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/gameinfo-asia/, ""),
            },
            "/api/proxy/market-americas": {
                target: "https://west.albion-online-data.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/market-americas/, ""),
            },
            "/api/proxy/market-europe": {
                target: "https://europe.albion-online-data.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/market-europe/, ""),
            },
            "/api/proxy/market-asia": {
                target: "https://east.albion-online-data.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/market-asia/, ""),
            },
            "/api/proxy/official-news": {
                target: "https://albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/official-news/, ""),
            },
            "/api/proxy/official-status-americas": {
                target: "https://serverstatus.albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/official-status-americas/, ""),
            },
            "/api/proxy/official-status-europe": {
                target: "https://serverstatus-ams.albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/official-status-europe/, ""),
            },
            "/api/proxy/official-status-asia": {
                target: "https://serverstatus-sgp.albiononline.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/official-status-asia/, ""),
            },
            "/api/proxy/steam-news": {
                target: "https://api.steampowered.com",
                changeOrigin: true,
                rewrite: path => path.replace(/^\/api\/proxy\/steam-news/, ""),
            },
        },
        watch: {
            ignored: ["**/src-tauri/**"],
        },
    },
}));

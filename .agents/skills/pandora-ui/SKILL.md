---
name: pandora-ui
description: >-
  Pandora desktop UI design system and engineering standards (v1.0). Use whenever creating,
  editing, refactoring, or polishing any React view, component, layout, CSS token,
  Spanish/English copy string, or micro-animation in Pandora.
---

# Pandora Desktop UI Design System (v1.0)

Pandora is a native ambient slate-blue desktop companion for Albion Online built with Tauri, React, and Tailwind CSS. Every view must feel like a living, high-signal PC gaming client (Steam / Riot / Discord / Linear grade) — never a dark database website, never pitch-black, and never an AI SaaS template.

## 0. Product Craft Laws (Non-Negotiable)

1. **Separate Gallery from Workshop**:
   - **Gallery views** (`Elige tu servidor`, `Selector de Personaje`, `Inicio` hero, `Trayectoria`, `Noticias`): emotion, clean artwork, cinematic contrast, floating elements, zero redundant chrome.
   - **Workshop views** (`Combate/Loot`, `Repartir Loot`, `Batallas`, `Mercado`, `Crafteo`, `Configuración`): useful density, crisp hero figures, direct actions, zero decorative clutter.
2. **Rule of 3 Focus Levels**: Every view or module has strictly **1 protagonist**, **1 context**, and **1 primary action**.
3. **Subtract before adding**: When something looks off or crowded, remove boxes, double backgrounds, borders, and obvious labels before adding decoration.
4. **Zero smoke and zero filler**:
   - Never ship `"En desarrollo"` / `"Próximamente"` tabs or placeholders (the `Marketplace` tab is permanently removed in v1.0).
   - Never invent fake progression ranks or levels (e.g., *"Faltan 2.6B para rango 12"*). Show only real Albion data.
   - Never repeat obvious info (redundant brand headers, duplicate server tabs, repeated PvP fame badges).
   - Never expose v1.1 features in v1.0 (no Supabase, no daily crafting bonus, no Easter eggs).

## 1. Layout & Desktop Ergonomics

- **True edge-to-edge desktop canvas**: Never wrap the primary application shell or analytical views in narrow centered tunnels (no `max-w-*` on the main container in `src/App.tsx`).
- **Aligned shell gutters**: `TopNav` (`src/components/TopNav.tsx`) and `<main>` (`src/App.tsx`) share identical horizontal padding: `w-full px-5 xl:px-7`.
- **Full-bleed Server Selector (`Elige tu servidor`)**: No top bar (`Pandora · Elige tu servidor`). The 3 server strips (`América`, `Europa`, `Asia`) fill 100% of the viewport edge-to-edge and expand smoothly on hover (~50% width) while the other two yield softly.
- **Floating Character Selector**: No top `"Pandora"` header, no `"¿Quién juega hoy?"` title, no repeated server tabs, no heavy double-background cards, and no repeated PvP fame. Render floating portraits with clean frames and player names directly over the active server ambient art, a circular `+` button beside them to add a character, and a discreet `← Servidores` link top-left.
- **Natural vertical flow on showcase views**: Allow comfortable vertical scrolling on `Inicio` with strong lower hero gradient scrims so guild and fame always read cleanly over any cover art.
- **Non-destructive card expansion & zero scroll hijacking**: Clicking a card inside a multi-column grid (`Armas principales`, `Trayectoria`) renders expanded details inline beneath the row — never stretching sibling cards vertically and never hijacking scroll.
- **Intentional local bounds only where proximity matters**: Keep forms and toggle-heavy lists (`SettingsView` beside its sticky left sidebar) cleanly grouped without dead empty voids at the bottom.
- **Balanced vertical weight & sparse-data adaptation**: Center sparse 2-column views (`MobileQrView`) cleanly. Compact `Profit Mensual` (top row: `Total histórico` + `Este mes`) so sparse data never renders empty chart deserts.
- **Multi-column analytical grids**: Use spacious asymmetric grids (`xl:grid-cols-12`, `xl:grid-cols-[minmax(0,1.45fr)_minmax(380px,0.85fr)]`, master-detail sidebars `lg:w-[360px] xl:w-[410px]`).
- **Keyboard ergonomics**: Preserve passive global navigation (`Alt+1..7`) and close every modal, drawer, or expandable panel cleanly with `Esc`.

## 2. Ambient Slate-Blue Palette

Target **~90% calm ambient slate-blue** (anchored around `#161B26` with a subtle tint from active artwork) — never dead pitch-black and never flat spreadsheet grey. Preserve existing `--wl-*` CSS variables in `src/index.css` while maintaining this palette direction.

| Role | Token / Value | Usage |
| :--- | :--- | :--- |
| Ambient Canvas | `#161B26` (`--wl-frame`, `--wl-canvas`) | App background, unboxed KPI strips, top nav |
| Inset / Input | `#1B2130` | Table headers, inputs (`.wl-input`), subtle panel sub-headers |
| Primary Surface | `#1E2534` (`--wl-surface`, `.wl-panel`) | Cards, modals, sidebars |
| Elevated / Active | `#273044` (`--wl-surface-elevated`) | Active list rows, hovered interactive surfaces, secondary chips |
| Hairline Border | `rgba(255, 255, 255, 0.08)` (`border-white/[0.08]`) | Structural dividers, panel outlines |
| Border Hover | `rgba(255, 255, 255, 0.14)` (`border-white/[0.14]`) | Interactive hover borders |
| Text Primary | `#F4F4F5` (`text-zinc-100` / `text-white`) | Headings, player/guild names, primary values |
| Text Secondary | `#A1A1AA` (`text-zinc-400`) | Labels, descriptions, alliance tags (`[TAG]`) |
| Text Muted | `#71717A` (`text-zinc-500`) | Timestamps, secondary metadata, units |
| Sand-Gold Accent | `#D4B475` (`--wl-silver`) | Primary value, rank #1, prestige highlights, primary CTA |
| Positive Outcome | `#52B788` (`--wl-green`) | Strictly for real profit, wins, connected live status, resolved items |
| Negative Outcome | `#D9535F` (`--wl-red`) | Strictly for real loss, missing items, suspicious withdrawals, penalties |

- Primary CTA button (`.wl-btn-primary`): crisp monochrome white or sand-gold (`#D4B475`) with dark slate text.
- Secondary button (`.wl-btn-secondary`): translucent neutral (`rgba(255,255,255,0.06)` with `rgba(255,255,255,0.08)` border).
- Never add rainbow pill tags, neon gradients, decorative colored dots beside metrics, or generic card glow shadows.

## 3. Offline Typography & Numeric Discipline

- Use offline Plus Jakarta Sans for copy and Space Grotesk for headings and hero figures (`--font-ui` / `--font-display`) defined in `src/index.css`.
- Apply `tabular-nums` to **every** numeric readout: silver totals, fame, K/D, IP, percentages, timestamps, timers, ranks, and table columns.
- Apply `-0.02em` tracking (`tracking-[-0.02em]` or `.font-display`) on section headings, battle headlines, and large hero KPI numbers.
- Establish clear visual hierarchy:
  - Hero headlines & primary KPIs: `text-2xl xl:text-3xl` (or `text-3xl xl:text-4xl` on solo session counters), `font-semibold leading-none`.
  - Section headings: `text-lg` to `text-xl font-semibold tracking-tight` (or `text-[15px]` inside dense panels).
  - Prominent entity names (guilds, players, donors): `text-[15px]`–`text-lg font-semibold text-zinc-100`; pair alliance tags (`[P1SCO]`) in muted `text-zinc-400 font-medium`.
  - Body/descriptions: `text-[13px]`–`text-[13.5px] text-zinc-400`.

## 4. Closed Curated Galleries, Anti-AI-Template & Copy Rules

- **No boxes-inside-boxes**: Prefer flat hairline dividers (`border-b border-white/[0.08]`, `divide-y divide-white/[0.06]`, `divide-x divide-white/[0.08]`) directly on the canvas for top toolbars and KPI strips. Reserve `<Panel>` for distinct workspaces — never nest bordered cards inside bordered cards or spreadsheet-like grey grids.
- **Closed official artwork galleries (ZERO user uploads)**:
  - **Profile banners (`Editar portada`)**: Remove custom user image upload completely. Offer a clean curated gallery (~8–10 official Albion artworks), strictly **watermark-free** (no `ALBIONONLINE` text anywhere), inside a spacious modal with clear placeholders (e.g., `"Tu usuario de Discord"`).
  - **Avatars (`Configuración`)**: Remove `"Subir imagen propia"` completely. Offer an expanded curated gallery of clean official Albion portraits.
  - **About (`Acerca de Pandora`)**: Show only the official app icon, clean and free of personal or external photos.
- **Atmospheric discipline cards (`Trayectoria`)**: Always display the 10 thematic Albion discipline illustrations with a controlled dark gradient scrim so titles and fame numbers stay sharp. Never display `"Dominio por disciplina"` or invented rank/level bars.
- **Weapon & analytical cards (`Armas principales`)**: Keep backgrounds clean and understated so weapon icons, ranks, and combat numbers read instantly.
- **No redundant page titles, no marketing fluff, zero emojis, zero vertical pipes (`|`)**: Use `lucide-react` or Albion icons and middle dots (`·`) instead.
- **Natural player copy (zero developer/network jargon)**:
  - Write Spanish UI copy in natural `Sentence case` or clean `Title Case` — never ALL CAPS headers or broken concatenation.
  - Never expose technical jargon or diagnostics to players (`SQLite`, `JSON`, `AODP`, `endpoint`, `cache TTL`, `parser`, `TCP 47620`, `Base: 1200`, internal IPs, log paths, debug paths).
- **Unified currency wording**: Always write **`"plata"`** in Spanish UI strings (`"silver"` only when `language === "en"`).
- **Strict News language lock**: Lock `Noticias` cache and fetches strictly to the active language so Spanish news can never be overwritten mid-screen by English news.
- **Hide broken zero metadata**: Never show meaningless zero footnotes when `item_value === 0`.

## 5. Native Desktop Feel & Lightweight Micro-Animations

- **Global native selection lock**: Apply `user-select: none` globally across the app shell, titles, buttons, tabs, and cards so dragging the mouse never highlights UI text like a web page. Re-enable `user-select: text` strictly on `input`, `textarea`, and an explicit copyable utility class (`.selectable-text`) for player names, Discord handles, and copyable records.
- **GPU-friendly motion**: Animate `transform` and `opacity` (plus smooth flex/width expansion on `Elige tu servidor` strips and meter fills) using `150–220ms` `cubic-bezier(0.22, 1, 0.36, 1)`. Preserve `prefers-reduced-motion`.
- **Zero startup flashes**: Gate initial app hydration cleanly and reserve exact portrait/image dimensions with subtle dark placeholders and smooth opacity fade-ins.
- **No harsh diagonal glare sweeps and never animate `backdrop-filter`**. Reuse existing CSS helpers in `src/index.css` (`wl-animate-card`, `wl-animate-fade`, `wl-animate-toast`, `wl-bar-smooth`).

## 6. Shared Primitives, Protected Core & Zero-Cost Data Architecture

- **Surfaces & Navigation**: `Panel`, `SubTabBar`, `InlineEmptyState` (`src/components/ui.tsx`), `TopNav`, `PandoraShieldMark` (`src/components/TopNav.tsx`).
- **Game Visuals & Inputs**: `AlbionItemIcon`, `PlayerAvatar`, `ChestIcon`, `SilverInput`.
- **Formatting**: `formatSilver`, `formatCompactSilver`, `formatCompactFame`, `formatHumanTimestamp`, `serverLabel` (`src/lib/i18n.ts`).
- **Protected features & engine boundary**:
  - Never alter the capture engine, Photon opcodes, loot whitelist, or verified Rust loot-split calculation engines unless explicitly instructed.
  - Never break `Armas principales` (click-to-filter combats), the anatomical kill duel (paper-doll with 10 slots + victim inventory), the `+` sign on redistributed fines in `Repartir Loot` / PNG receipt, or `Control de loot CTA`.
- **Local-first & zero-cost data sources**: Persist player history locally in SQLite. Treat external community APIs (Murder Ledger, AODP) as cached, non-blocking enrichers with automatic fallback to official Albion GameInfo data.

## 7. Surgical Scope & Fast Verification (Codex Discipline)

- **Surgical sessions**: 1 session = 1 concrete objective = 2 to 6 files maximum. Strictly obey the prompt's `NO TOCAR` list.
- **Validation commands**:
  - Frontend/UI turns: run **only** `pnpm exec tsc --noEmit && pnpm run build`.
  - Rust turns (`src-tauri/` modified): also run `cargo test`.
  - **Strictly prohibited**: Never run headless Firefox/Playwright tests or unrelated repo-wide refactors during UI turns. Visual QA is performed manually in `pnpm tauri dev`.

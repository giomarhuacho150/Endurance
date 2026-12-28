---
name: pandora-ui
description: >-
  Pandora desktop UI design system and engineering standards. Use whenever creating,
  editing, refactoring, or polishing any React view, component, layout, CSS token,
  Spanish/English copy string, or micro-animation in Pandora.
---

# Pandora Desktop UI Design System

Pandora is a native dark slate-graphite desktop companion for Albion Online built with Tauri, React, and Tailwind CSS. Every view must feel like a calm, high-signal PC gaming client (Steam/Riot-grade) — never pitch-black, cramped, or styled like an AI SaaS template.

## 1. Layout & Desktop Ergonomics

- **True edge-to-edge desktop canvas**: Never wrap the primary application shell or analytical views in narrow centered tunnels (no `max-w-*` on the main container in `src/App.tsx`) that leave 25–35% dead margins on 1440p/4K monitors.
- **Aligned shell gutters**: `TopNav` (`src/components/TopNav.tsx`) and `<main>` (`src/App.tsx`) share identical horizontal padding: `w-full px-5 xl:px-7`.
- **Natural vertical flow on showcase views**: Never cram rich profile views (`Inicio`) into a single tight viewport. Allow comfortable vertical scrolling with generous spacing, larger readable cards, and full breathing room for detailed modules like the anatomical kill duel.
- **Epic, minimal profile launcher (`¿Quién juega hoy?`)**: Keep the character selector clean and iconic like a game launcher — show only the character portrait with its prestige frame and the player name underneath (plus the clean `+ Añadir personaje` tile). Never repeat server/region tabs above the cards once a server has already been selected (keep `Ver servidores` quietly in the top bar), and never clutter profile cards with guild tags or PvP fame already shown inside `Inicio`.
- **Non-destructive card expansion & zero scroll hijacking**: Clicking a card inside a multi-column grid (`Armas principales`, `Trayectoria`) must render expanded details in a full-width inline panel directly beneath the row — never stretch sibling cards vertically leaving empty gaps, and never trigger an automatic scroll jump to another section unless the user clicks an explicit jump action.
- **Intentional local bounds only where proximity matters**: Keep forms and toggle-heavy lists (`SettingsView` beside its sticky left sidebar) bounded around `max-w-[1120px]` so switches and buttons stay visually tied to their labels.
- **Balanced vertical weight & sparse-data adaptation**: Sparse 2-column utilities (`MobileQrView`) should vertically center within the desktop viewport (`min-h-[calc(100vh-120px)] flex items-center`). Time-series cards (`Profit Mensual`) must adapt cleanly when only 1–3 days of data exist instead of rendering wide empty timelines or blank chart blocks.
- **Multi-column analytical grids**: Use spacious asymmetric grids (`xl:grid-cols-12`, `xl:grid-cols-[minmax(0,1.45fr)_minmax(380px,0.85fr)]`, master-detail sidebars `lg:w-[360px] xl:w-[410px]`) so wide monitors reveal more data cleanly without squeezing controls.
- **Keyboard ergonomics**: Preserve passive global navigation (`Alt+1..7`) and ensure every modal, drawer, or expandable panel closes cleanly with `Esc`.

## 2. Dark Slate-Graphite Palette

Target **~90% calm slate-monochrome** across every screen so item icons, ranks, prestige frames, and real outcomes stand out with lower visual fatigue than pitch-black.

| Role | Token / Value | Usage |
| :--- | :--- | :--- |
| Canvas / Frame | `#12141B` (`--wl-frame`, `--wl-canvas`) | App background, unboxed KPI strips, top nav |
| Inset / Input | `#161922` | Table headers, inputs (`.wl-input`), subtle panel sub-headers |
| Primary Surface | `#1A1E28` (`--wl-surface`, `.wl-panel`) | Cards, modals, sidebars |
| Elevated / Active | `#232836` (`--wl-surface-elevated`) | Active list rows, hovered interactive surfaces, secondary chips |
| Hairline Border | `rgba(255, 255, 255, 0.08)` (`border-white/[0.08]`) | Structural dividers, panel outlines |
| Border Hover | `rgba(255, 255, 255, 0.14)` (`border-white/[0.14]`) | Interactive hover borders |
| Text Primary | `#F4F4F5` (`text-zinc-100` / `text-white`) | Headings, player/guild names, primary values |
| Text Secondary | `#A1A1AA` (`text-zinc-400`) | Labels, descriptions, alliance tags (`[TAG]`) |
| Text Muted | `#71717A` (`text-zinc-500`) | Timestamps, secondary metadata, units |
| Sand-Gold Accent | `#D4B475` (`--wl-silver`) | Primary value, rank #1, prestige highlights, primary CTA |
| Positive Outcome | `#52B788` (`--wl-green`) | Strictly for real profit, wins, connected live status, resolved items |
| Negative Outcome | `#D9535F` (`--wl-red`) | Strictly for real loss, missing items, suspicious withdrawals, penalties |

- Primary CTA button (`.wl-btn-primary`): crisp monochrome white or sand-gold (`#D4B475`) with `#12141B` dark text.
- Secondary button (`.wl-btn-secondary`): translucent neutral (`rgba(255,255,255,0.06)` with `rgba(255,255,255,0.08)` border).
- Never add rainbow pill tags, neon gradients, or decorative glow shadows behind generic cards.

## 3. Offline Typography & Numeric Discipline

- Use offline Plus Jakarta Sans for copy and Space Grotesk for headings and hero figures (`--font-ui` / `--font-display`) defined in `src/index.css`.
- Apply `tabular-nums` to **every** numeric readout: silver totals, fame, K/D, IP, percentages, timestamps, timers, ranks, and table columns.
- Apply `-0.02em` tracking (`tracking-[-0.02em]` or `.font-display`) on section headings, battle headlines, and large hero KPI numbers.
- Establish clear visual hierarchy:
  - Hero headlines & primary KPIs: `text-2xl xl:text-3xl` (or `text-3xl xl:text-4xl` on solo session counters), `font-semibold leading-none`.
  - Section headings: `text-lg` to `text-xl font-semibold tracking-tight` (or `text-[15px]` inside dense panels).
  - Prominent entity names (guilds, players, donors): `text-[15px]`–`text-lg font-semibold text-zinc-100`; pair alliance tags (`[P1SCO]`) in muted `text-zinc-400 font-medium` for instant scan contrast.
  - Body/descriptions: `text-[13px]`–`text-[13.5px] text-zinc-400`.

## 4. Anti-AI-Template, Artwork & Copy Rules

- **No boxes-inside-boxes**: Prefer flat hairline dividers (`border-b border-white/[0.08]`, `divide-y divide-white/[0.06]`, `divide-x divide-white/[0.08]`) directly on the `#12141B` canvas for top toolbars and KPI strips. Reserve `<Panel>` (`#1A1E28`) for distinct content workspaces — never nest bordered cards inside bordered cards.
- **Intentional artwork hierarchy**:
  - **Profile banners (`Editar portada`)**: Keep a concise curated gallery of 5–6 watermark-free artworks with a prominent first-class `"Pon tu fondo"` custom upload card placed first in the grid (preserving drag-to-frame, vertical framing, zoom sliders, and persistence).
  - **Atmospheric discipline cards (`Trayectoria`)**: Use rich thematic background artwork on each discipline card paired with a controlled dark gradient scrim so titles, icons, and fame numbers remain sharp while the grid feels alive.
  - **Weapon & analytical cards (`Armas principales`)**: Keep backgrounds clean and understated (subtle dark gradients, no busy photos) so weapon icons, ranks, and combat numbers read instantly.
- **No redundant page titles**: Never place a large H1 repeating the active `TopNav` tab label.
- **No marketing fluff**: Never add promotional feature cards, onboarding hype banners, or decorative stat badges.
- **Zero emojis**: Never use Unicode emojis anywhere in UI labels, buttons, empty states, or headings. Use crisp `lucide-react` icons or Albion game icons instead.
- **Zero vertical pipes (`|`)**: Never use `|` as an inline text separator. Use the middle dot (`·`) or CSS hairline borders (`divide-x`).
- **Natural player copy (zero developer jargon)**:
  - Write Spanish UI copy in natural `Sentence case` or clean `Title Case` — never ALL CAPS headers, broken concatenation (write `"7 en grupo"` rather than `"7 participantes · el grupo"`), or ambiguous repeated totals under every roster row.
  - Never expose terms like *SQLite*, *JSON*, *AODP*, *endpoint*, *cache TTL*, *parser*, *captura pasiva*, or *offline-first* in user-facing text. Use plain player language.
- **Unified currency wording**: Always write **`"plata"`** in Spanish UI strings (never mix `"silver"` into Spanish copy). Use `"silver"` only in English (`language === "en"`).
- **Hide broken zero metadata**: Never show meaningless zero footnotes (e.g., hide `"Valor base: 0 · Tasa estación: 0"` when `item_value === 0`).

## 5. Lightweight Micro-Animations & Hydration Discipline

- Animate **only** GPU-composited `transform` and `opacity` (plus bar width transitions where appropriate) using `150–220ms` `cubic-bezier(0.22, 1, 0.36, 1)`.
- **Zero startup flashes**: Gate initial app hydration cleanly so stray avatars or unstyled fragments never flash before `Elige tu servidor` or `¿Quién juega hoy?` renders. Reserve exact portrait/image container dimensions with subtle dark placeholders and smooth opacity fade-ins.
- **No harsh diagonal glare/glint sweeps**: Avoid aggressive diagonal light sweeps across hover cards. Rely on crisp border highlights (`rgba(255, 255, 255, 0.14)`) and gentle elevation lift.
- **Never animate `backdrop-filter`**. Static `backdrop-blur` is allowed only on modal backdrops (`.wl-modal-backdrop`) and the fixed `TopNav` bar.
- Reuse existing CSS helpers in `src/index.css` (`wl-animate-card`, `wl-animate-fade`, `wl-animate-toast`, `wl-bar-smooth`) and preserve `prefers-reduced-motion` support.

## 6. Shared Primitives, Protected Core & Zero-Cost Data Architecture

- **Surfaces & Navigation**: `Panel`, `SubTabBar`, `InlineEmptyState` (`src/components/ui.tsx`), `TopNav`, `PandoraShieldMark` (`src/components/TopNav.tsx`).
- **Game Visuals & Inputs**: `AlbionItemIcon`, `PlayerAvatar`, `ChestIcon`, `SilverInput`.
- **Formatting**: `formatSilver`, `formatCompactSilver`, `formatCompactFame`, `formatHumanTimestamp`, `serverLabel` (`src/lib/i18n.ts`).
- **Protected engine boundary**: Never alter the capture engine, Photon opcodes, loot whitelist, or verified Rust loot-split calculation engines unless explicitly instructed.
- **Local-first & zero-cost data sources**: Persist player history locally in SQLite so the app works reliably at zero infrastructure cost. Treat external community APIs (Murder Ledger, AODP) as cached, non-blocking enrichers with automatic fallback to official Albion GameInfo data (`Histórico` vs `Recientes`), never blocking or breaking views on HTTP 403 or timeouts. Keep direct combat contributors distinct from full credited group rosters.

## 7. Desktop Density & Verification Checks

- Use `150–220ms cubic-bezier(0.22, 1, 0.36, 1)` for `transform` and `opacity`. Limit width transitions to meter fills. Respect reduced motion and avoid idle loops, bounce, or aggressive hover glare.
- Pair `32–40px` Space Grotesk hero KPIs with quiet `11–12px` Plus Jakarta Sans labels. Keep figures tabular.
- Verify `1280x720` and `1920x1080` layouts plus `cargo test`, `cargo clippy --all-targets -- -D warnings`, `pnpm exec tsc --noEmit`, and `pnpm run build` on every UI/data turn.

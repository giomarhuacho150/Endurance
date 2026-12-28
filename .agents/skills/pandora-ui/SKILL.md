---
name: pandora-ui
description: >-
  Pandora desktop UI design system and engineering standards. Use whenever creating,
  editing, refactoring, or polishing any React view, component, layout, CSS token,
  Spanish/English copy string, or micro-animation in Pandora.
---

# Pandora Desktop UI Design System

Pandora is a native matte-black OLED desktop companion for Albion Online built with Tauri, React, and Tailwind CSS. Every view must feel like a calm, high-signal PC gaming client — never a generic centered SaaS dashboard or an AI template.

## 1. Layout & Desktop Ergonomics

- **True edge-to-edge desktop canvas**: Never wrap the primary application shell or analytical views in narrow centered tunnels (no `max-w-*` on `src/App.tsx`'s main container) that leave 25–35% dead margins on 1440p/4K monitors.
- **Aligned shell gutters**: `TopNav` (`src/components/TopNav.tsx`) and `<main>` (`src/App.tsx`) share identical horizontal padding: `w-full px-5 xl:px-7`.
- **Intentional local bounds only where proximity matters**: Keep forms and toggle-heavy lists (such as `SettingsView` beside its sticky left sidebar) cleanly bounded around `max-w-[1120px]` so switches and buttons stay visually tied to their labels.
- **Balanced vertical weight**: Sparse 2-column utilities (such as `MobileQrView`) should vertically center within the desktop viewport (`min-h-[calc(100vh-120px)] flex items-center`) rather than leaving the bottom half blank.
- **Multi-column analytical grids**: Use spacious asymmetric grids (`xl:grid-cols-12`, `xl:grid-cols-[minmax(0,1.45fr)_minmax(380px,0.85fr)]`, master-detail sidebars `lg:w-[360px] xl:w-[410px]`) so wide monitors reveal more data at a glance instead of stretching single-column cards.

## 2. Matte-Black OLED Palette

Target **~90% monochrome** across every screen so data, item icons, and real outcomes stand out effortlessly.

| Role | Token / Value | Usage |
| :--- | :--- | :--- |
| Canvas / Frame | `#09090B` (`--wl-frame`, `--wl-canvas`) | App background, unboxed KPI strips, top nav |
| Inset / Input | `#0D0D10` | Table headers, inputs (`.wl-input`), subtle panel sub-headers |
| Primary Surface | `#111114` (`--wl-surface`, `.wl-panel`) | Cards, modals, sidebars |
| Elevated / Active | `#16161A` (`--wl-surface-elevated`) | Active list rows, hovered interactive surfaces, secondary chips |
| Hairline Border | `rgba(255, 255, 255, 0.08)` (`border-white/[0.08]`) | Structural dividers, panel outlines |
| Border Hover | `rgba(255, 255, 255, 0.16)` (`border-white/[0.16]`) | Interactive hover borders |
| Text Primary | `#F4F4F5` (`text-zinc-100` / `text-white`) | Headings, player/guild names, primary values |
| Text Secondary | `#A1A1AA` (`text-zinc-400`) | Labels, descriptions, alliance tags (`[TAG]`) |
| Text Muted | `#71717A` (`text-zinc-500`) | Timestamps, secondary metadata, units |
| Sand-Gold Accent | `#D4B475` (`--wl-silver`) | Primary value, rank #1 and primary action only |
| Positive Outcome | `#52B788` (`--wl-green`) | Strictly for real profit, wins, connected live status, resolved items |
| Negative Outcome | `#D9535F` (`--wl-red`) | Strictly for real loss, missing items, suspicious withdrawals, penalties |

- Primary CTA button (`.wl-btn-primary`): crisp monochrome white or sand-gold with `#09090B` text.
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

## 4. Anti-AI-Template & Copy Rules

- **No boxes-inside-boxes**: Prefer flat hairline dividers (`border-b border-white/[0.08]`, `divide-y divide-white/[0.06]`, `divide-x divide-white/[0.08]`) directly on the `#09090B` canvas for top toolbars and KPI strips. Reserve `<Panel>` (`#111114`) for distinct content workspaces — never nest bordered cards inside bordered cards.
- **No redundant page titles**: Never place a large H1 repeating the active `TopNav` tab label (e.g. don't put `<h1>Batallas</h1>` when `Batallas` is already underlined in `TopNav`).
- **No marketing fluff**: Never add promotional feature cards, onboarding hype banners, or decorative stat badges.
- **Zero emojis**: Never use Unicode emojis anywhere in UI labels, buttons, empty states, or headings. Use crisp `lucide-react` icons or Albion game icons instead.
- **Zero vertical pipes (`|`)**: Never use `|` as an inline text separator. Use the middle dot (`·`) or CSS hairline borders (`divide-x`).
- **Natural player copy (zero developer jargon)**:
  - Write Spanish UI copy in natural `Sentence case` or clean `Title Case` — never ALL CAPS headers or raw technical vocabulary.
  - Never expose terms like *SQLite*, *JSON*, *AODP*, *endpoint*, *cache TTL*, *parser*, *captura pasiva*, or *offline-first* in user-facing text. Use plain player language (e.g., *"Lectura automática en vivo"*, *"Precios guardados"*, *"Tus datos se guardan en tu equipo"*).
- **Unified currency wording**: Always write **`"plata"`** in Spanish UI strings (never mix `"silver"` into Spanish copy). Use `"silver"` only in English (`language === "en"`).
- **Hide broken zero metadata**: Never show meaningless zero footnotes (e.g., hide `"Valor base: 0 · Tasa estación: 0"` when `item_value === 0`).

## 5. Lightweight Micro-Animations

- Animate **only** GPU-composited `transform` and `opacity` (plus bar width transitions where appropriate) using `150–220ms` `cubic-bezier(0.22, 1, 0.36, 1)`.
- **Never animate `backdrop-filter`**. Static `backdrop-blur` is allowed only on modal backdrops (`.wl-modal-backdrop`) and the fixed `TopNav` bar.
- Reuse existing CSS helpers in `src/index.css` (`wl-animate-card`, `wl-animate-fade`, `wl-animate-toast`, `wl-bar-smooth`) and preserve `prefers-reduced-motion` support.

## 6. Shared Primitives Reference

- **Surfaces & Navigation**: `Panel`, `SubTabBar`, `InlineEmptyState` (`src/components/ui.tsx`), `TopNav`, `PandoraShieldMark` (`src/components/TopNav.tsx`).
- **Game Visuals & Inputs**: `AlbionItemIcon`, `PlayerAvatar`, `ChestIcon`, `SilverInput`.
- **Formatting**: `formatSilver`, `formatCompactSilver`, `formatCompactFame`, `formatHumanTimestamp`, `serverLabel` (`src/lib/i18n.ts`).

## 7. Desktop density and motion checks

- Use 150–220ms cubic-bezier(0.22, 1, 0.36, 1) for transform and opacity. Limit width transitions to meter fills. Respect reduced motion and avoid idle loops or bounce.
- Pair 32–40px Space Grotesk hero KPIs with quiet 11–12px Plus Jakarta Sans labels. Keep figures tabular.
- Check 1280×720 and 1920×1080. Fill the available height with independently scrolling data columns, keep key actions visible and balance standby states with expanded, usable controls.

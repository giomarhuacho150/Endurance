---
name: endurance-ui
description: >-
  Obsidian Glass & Caller-First art direction for Endurance. Use whenever
  creating or modifying React views, CSS, navigation, Albion artwork,
  combat/loot/split workflows, PNG receipts, motion, or player-facing copy.
---

# Endurance · Obsidian Glass & Caller-First Design Bible

Endurance is a native desktop companion for Albion Online built by veteran
officers for callers, guild leaders, and solo players. Official Albion art
carries the soul of the client; the interface stays quiet, fast, and
effortless to read mid-CTA or post-fight.

## Law 1 — Living Atmosphere, Never Flat Opaque Slabs

- **Layer 0 (Living Painting):** Keep one full-bleed official Albion painting
  fixed behind the viewport (`inset-0`) so the wallpaper softly tints every
  screen from top to bottom. Never fade into a dead black void or show seams.
- **Reference Standard (`Inicio` & `Individual`):**
  - Keep `Inicio` untouched in spirit: full-bleed artwork cards with crisp,
    bold white numbers floating directly on the art, zero visual clutter, and
    no decorative chrome.
  - Every other workspace (`Individual`, `Grupo`, `ZvZ`, `Repartir Loot`,
    `Ítems y cofre`, `Batallas`, `Mercado`, `Móvil / QR`) MUST inherit the
    same translucent wallpaper-tinted dark obsidian glass so the active theme
    bleeds subtly through the panels. NEVER use heavy, flat opaque navy/grey
    slabs (`#090C12`, `#161B26`) that kill the ambient tint.
- **WebKitGTK Performance Rule:** Apply `backdrop-filter: blur(...)` ONLY to
  top-level workspace containers and modals. NEVER place `backdrop-filter` on
  repeated rows inside scrolling lists (`Botín en vivo`, 400+ item logs, 25+
  `Noticias` cards). Use translucent dark surfaces (`rgba(12, 14, 20, 0.72)`),
  `loading="lazy"`, `decoding="async"`, and `content-visibility: auto`.
- **Opaque Floating Menus:** Custom dropdowns and popovers (`1. Actividad`,
  filters) are the one exception: use solid obsidian (`rgba(14, 16, 22, 0.98)`),
  a `1px` `rgba(255, 255, 255, 0.14)` border, soft elevation shadow, and high
  `z-index` so underlying text NEVER bleeds through.

## Law 2 — Color Discipline (Pearl, Sapphire, Crimson — No Cyan, No Yellow)

- **ZERO neon cyan / Celeste Hielo** (`#BAE6FD`, `#7DD3FC`, `#38BDF8`,
  `sky-*`, `cyan-*`).
- **ZERO yellow or champagne-gold on silver totals or prices.** All silver
  amounts, fame totals, KPI figures, and receipt totals MUST be **crisp
  pearl-white (`#F4F6FB`)**.
- **Restrained Sapphire-Blue (`#4F86F7` / `#60A5FA`):** Use strictly for
  active navigation underlines, selected states, subtle focus beams, and the
  winning/allied force in `Batallas`.
- **Muted Crimson (`#E05D6F`):** Use strictly for losses, opposing force in
  `Batallas`, fines, withdrawals, and pending/missing loot (`Falta loot`).
- **Authentic Albion Tactical Role Colors (Non-Negotiable):**
  - **Tanque / Tank:** steel-blue (`#5B8DEF`) — NEVER purple.
  - **Healer:** emerald green (`#3FB97C`).
  - **DPS:** crimson red (`#DC6470`).
  - **Soporte / Support:** warm amber (`#D9AA52`).
- **Battle Dominance Bar:** Render clear blue-vs-red polarity so winning vs
  losing reads instantly, with subtle motion respecting `prefers-reduced-motion`.

## Law 3 — Zero AI Clutter (No Bordered Pills, No Box-in-Box, No Obvious Copy)

- **Ban Bordered Status Pills:** NEVER wrap warnings or status tags (`Falta
  loot`, `Faltan 1`, `En combate`) in rounded boxes with bright colored
  borders. Render them as clean, borderless tinted text right beside the
  player's name.
- **Ban Box-in-Box Lists:** Inside a glass container, separate rows with
  generous spacing and whisper-thin hairlines (`rgba(255, 255, 255, 0.06)`),
  NOT individual bordered cards stacked inside a card.
- **Ban Obvious Albion Labels:** Players recognize Albion icons in a split
  second. Do NOT clutter compact rows or headers with redundant text the icon
  already communicates (e.g., omit verbose weapon names/tiers like
  `Arco largo · 7.1` beside a clear 7.1 Longbow icon, and omit obvious filler
  labels when an icon + bold figure is already unmistakable).
- **Ban Native Browser Radio Circles:** Always use sleek obsidian segmented
  controls (`Repartir entre jugadores | 100 % al gremio`).
- **Strict Baseline & Scale Alignment:** Every KPI in a horizontal summary
  strip (`Tiempo`, `Plata`, `Fama`, `Daño`) MUST sit on the exact same
  horizontal baseline with matching typography scale and aligned icon slots.
  Never let one metric (such as `Daño`) appear smaller, higher, or crooked.
- **Zero Repetition:** Never show the same information, player list, selector,
  or warning twice on one screen or inside one PNG (e.g., if `Falta loot` is
  marked inline beside a player's name, NEVER repeat a footer list of those
  same names; do not show duplicate tabs returning the exact same loot list).

## Law 4 — Fewest Steps, Caller-First Signal & Impact Sorting

- **One-to-Two Click Flows:** Common actions must require zero bureaucracy
  (`Reparto rápido` / Auto-Split in 1 click; synchronized state between
  `Ítems y cofre` and `Reparto`). Tuck secondary or rarely-edited controls
  inside collapsible `Opciones avanzadas` (collapsed by default unless active).
- **No Dead Controls:** Every visible toggle, filter, or tab MUST produce an
  immediate, unmistakable change in the data shown. If two modes look
  identical, delete the redundant switch.
- **Sort by Money / Impact, Never Alphabetically:**
  - `Pendientes` in chest audits MUST sort by **highest missing silver first**
    (descending), displaying the missing silver figure large and unmistakable
    so `-5.0M` stands out immediately from `-24K`.
  - `Entregados` MUST sort by **highest deposited value / count first**.
  - Battle headline tie-breakers MUST use one shared deterministic rule
    (`players -> kills -> kill fame -> name`) across both sidebar and detail
    header so both sides ALWAYS match.
- **Non-Shifting Detail Inspection:** Clicking a player row to inspect their
  loot opens a clean, lightweight modal/popover without expanding inline or
  pushing rows below.
- **Instant Action Feedback:** Export/download buttons MUST transition clearly
  (`Generando...` -> `Guardado ✓`) so users never wonder if a click worked.

## Law 5 — "The Ants": Micro-Craft in PNGs, Typography & Motion

- **Typography:** Offline `Space Grotesk` for display numbers/headings and
  `Plus Jakarta Sans` for body copy. Enforce `tabular-nums` on every silver,
  fame, damage, IP, and percentage column so figures align cleanly vertically.
- **PNG Receipts & Audit PNGs (`src-tauri/src/economy/receipt/`):**
  - Follow the exact same obsidian-glass art direction: dark translucent
    backdrop over official art, pearl-white figures, borderless muted-crimson
    `Falta loot` inline beside pending players, zero duplicate footers, zero
    `...` truncation on standard labels (`Castillos / Roaming`, `Scout`,
    `Caller`), and tight balanced margins with zero wasted dead space.
  - Audit PNGs MUST list the concrete missing item(s) and quantity for each
    pending player so Discord screenshots answer *what* is missing at a glance.
- **Zero Preview Flicker:** Keep the last rendered PNG mounted while
  recalculating instead of flashing back to a plain HTML list. Clicking the
  PNG toggles full-size zoom only; keep per-player copy actions on dedicated
  row icons.
- **Calm Glide Physics:** Animate only `transform` and `opacity` over
  `280–420ms` with `cubic-bezier(0.16, 1, 0.3, 1)`. Honor
  `prefers-reduced-motion` everywhere by disabling shimmer, lifts, and slides.

## Law 6 — Authentic Albion Copy & Engineering Boundaries

- **Natural Albion Spanish + 100% ES/EN Parity (`src/lib/i18n.ts`):**
  - Use real Albion terms: `plata`, `Fama PvE`, `Scout` (NEVER
    `Guardaespaldas`; hide `Scout` when activity is `ZvZ / CTA`),
    `100 % al gremio` (NEVER `Banco del gremio`), `Perdido en combate`,
    `Sacó del cofre (-1)`, `Falta loot`.
  - Keep internal/technical strings (`AODP`, `JSON`, `SQLite`, `Photon`, raw
    item IDs) out of player-facing UI. ZERO emojis anywhere.
- **Desktop Feel:** Keep `user-select: none` except inside inputs, textareas,
  and `.selectable-text`. Preserve keyboard shortcuts (`Alt+number`), Escape
  dismissal, and focus return.
- **Architecture & Verification:** Preserve Rust capture, pricing, and economy
  invariants independently of UI changes. Verify UI/Rust work via
  `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm run build`, `cargo clippy
  --all-targets -- -D warnings`, and `cargo test`. Never spawn Playwright or
  headless browser harnesses; leave final visual review to the native client.

---
name: pandora-ui
description: >-
  Hielo y Luz art direction for Pandora. Use when creating or changing React
  screens, navigation, game artwork, CSS, motion or player-facing copy.
---

# Pandora · Hielo y Luz (Serene Living Glass) Design Bible

Pandora is a native desktop companion for Albion Online. Carry the atmosphere
of WelcomeGate into the client with official paintings, portraits and equipment.

## Law 1 — Never Drop Into a Dead Black Void

Layer 0 is one living painting, fixed inset-0 behind the entire viewport.
On Inicio, keep global ambient art invisible. Let the player's crisp hero
blend into a full-screen copy of their cover diffused with blur(16px)
saturate(1.25) and a translucent rgba(10, 17, 30, 0.38) twilight veil.
On other views, keep the ambient backdrop luminous at brightness(0.92)–0.98
and saturate(1.18) behind a light neutral veil, using a slow dual-layer
crossfade when themes change. Keep the landscape luminous through the last
combat row at any scroll depth. Preserve the player's framing and BannerArt's
logo-free crop. Never fade to black or join wallpapers at a visible seam.

## Law 2 — Neutral Frosted Glass and Restrained Celeste Hielo

Layer 1 uses clean, bright neutral frosted glass. Use .pandora-glass or
.pandora-glass-elevated with rgba(16, 20, 30, 0.30) to 0.40,
backdrop-filter: blur(22px) saturate(140%), a 1px solid rgba(255, 255, 255, 0.12)
border, inset 0 1px 0 rgba(255, 255, 255, 0.18) top specular rim and a soft
ambient shadow. Keep one surface per workspace. Separate content with spacing
and fine rules. Avoid heavy dark navy washes and opaque #090C12 / #161B26 boxes.

Keep Celeste Hielo restrained, calm and understated strictly for active
indicators, selected tabs and focus cues. Use #BAE6FD for active text and
#7DD3FC for the sliding beam. Use soft neutral hover highlights and subtle
inset sky-blue rims on active selections without loud neon cyan glows or
over-dyed blue panels. Reserve green and red for outcomes or gains and losses.
Include a sign or legible description.

Layer 2 isolates every modal with .pandora-scrim, rgba(12, 16, 24, 0.44) and
blur(24px) saturate(135%) so modals feel bright and cohesive while keeping
underlying text softened. Preserve keyboard focus, Escape dismissal and focus return.

## Law 3 — Typographic Serenity (No Redundant Small Icons)

Use text alone in primary navigation and sub-tabs. Protect navigation over
bright skies with a borderless #060C18 wash fading from 70% through 30%
to transparent and a subtle text shadow. Keep utility icons for
actions such as search and settings. Give authentic Albion art 48–120px
at showcase scale. Center weapons without frames and reveal names on hover
and keyboard focus. Use curated official galleries only. Never offer uploads.

Use offline Space Grotesk for titles and Plus Jakarta Sans for copy. Support
white type with subtle text shadows. Align tabular figures and keep exact
values accessible when compacting fame or plata. Use honest empty states.

## Law 4 — Ice-Glide Physics

Glide for 320–480ms with cubic-bezier(0.16, 1, 0.3, 1) on sliding tabs,
hover lifts and view or selection crossfades. Animate transform and opacity.
Keep filters and shadows static. Measure persistent indicators on selection
and resize. Avoid per-frame React updates. Reserve image and card sizes.
Reveal details inside fixed-height cards so later rows never move.

Honor prefers-reduced-motion throughout. Stop breathing, lifts and transitions.
Show labels and selection changes immediately.

## Product boundaries and review

- Write natural Spanish. Use “plata”, middle dots and familiar Albion terms.
  Keep AODP, JSON, SQLite and diagnostics out of player copy. No vertical
  pipes or emojis. Preserve the English locale and shared formatters.
- Keep desktop selection disabled with `user-select: none` except for inputs,
  textareas and `.selectable-text`. Suppress the browser context menu.
  Preserve Alt+number navigation, keyboard focus and accessible control names.
- Preserve Rust capture, calculation and loot rules. Keep data fetching,
  caching, profile persistence and API behavior independent of visual changes.
  Retain the anatomical loadouts, victim inventory and combat filters.
- Review bright and dark covers, sparse histories, long names, narrow windows,
  fast tab changes and reduced motion. For UI work run
  `pnpm exec tsc --noEmit && pnpm run build`. Leave visual checks to the
  native client. Do not run headless Firefox or Playwright.

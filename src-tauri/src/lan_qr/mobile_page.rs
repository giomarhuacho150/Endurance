use crate::core::i18n::Language;

/// Builds the self-contained, strictly read-only, responsive "Hielo y Luz" glass
/// second-screen web app served by Pandora's local LAN QR server.
/// Automatically adapts between a thumb-friendly 1-column mobile companion (< 768px)
/// and a full 2-column tablet / second-monitor dashboard (>= 768px or landscape).
/// Preserves desktop-synced view modes (`solo`, `party`, `loot`), SSE/snapshot APIs,
/// and the browser Screen Wake Lock API.
pub fn render_mobile_html(token: &str, language: Language, nonce: &str) -> String {
    let safe_token = escape_js_string(token);
    let lang_code = match language {
        Language::Es => "es",
        Language::En => "en",
    };
    let page_title = match language {
        Language::Es => "Pandora · Segunda pantalla",
        Language::En => "Pandora · Second screen",
    };

    format!(
        r##"<!DOCTYPE html>
<html lang="{lang_code}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#0d1321" />
  <title>{page_title}</title>
  <style>
    :root {{
      --bg: #0b111e;
      --glass: rgba(16, 22, 34, 0.46);
      --glass-strong: rgba(20, 27, 42, 0.58);
      --glass-inner: rgba(255, 255, 255, 0.045);
      --border: rgba(255, 255, 255, 0.12);
      --border-soft: rgba(255, 255, 255, 0.08);
      --rim: inset 0 1px 0 rgba(255, 255, 255, 0.18);
      --shadow: 0 14px 36px rgba(4, 8, 16, 0.34);
      --text: #f8fafc;
      --sub: #cbd5e1;
      --muted: #94a3b8;
      --ice: #bae6fd;
      --ice-sky: #7dd3fc;
      --dps: #f87171;
      --healer: #34d399;
      --tank: #38bdf8;
      --support: #fbbf24;
      --purple: #c084fc;
      --gold: #f5c06b;
      --red: #f87171;
      --ease: cubic-bezier(0.16, 1, 0.3, 1);
    }}
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    html {{
      color-scheme: dark;
      background: var(--bg);
      -webkit-text-size-adjust: 100%;
    }}
    body {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
      color: var(--text);
      min-height: 100dvh;
      background:
        radial-gradient(ellipse 80% 55% at 12% 0%, rgba(56, 189, 248, 0.16), transparent 62%),
        radial-gradient(ellipse 70% 50% at 88% 8%, rgba(99, 102, 241, 0.12), transparent 60%),
        radial-gradient(ellipse 85% 60% at 50% 100%, rgba(14, 165, 233, 0.10), transparent 65%),
        linear-gradient(165deg, #101829 0%, #0d1424 46%, #0a101c 100%);
      background-attachment: fixed;
      padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
      -webkit-font-smoothing: antialiased;
    }}

    .shell {{
      max-width: 540px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }}

    .glass {{
      background: var(--glass);
      -webkit-backdrop-filter: blur(22px) saturate(140%);
      backdrop-filter: blur(22px) saturate(140%);
      border: 1px solid var(--border);
      box-shadow: var(--rim), var(--shadow);
      border-radius: 18px;
      overflow: hidden;
    }}

    /* Header */
    .hdr {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px 14px;
      padding: 12px 14px;
      border-radius: 18px;
    }}
    .brand-group {{
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }}
    .shield {{
      width: 34px;
      height: 34px;
      border-radius: 10px;
      background: linear-gradient(145deg, rgba(125, 211, 252, 0.22), rgba(56, 189, 248, 0.06));
      border: 1px solid rgba(186, 230, 253, 0.28);
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }}
    .brand-text {{ min-width: 0; }}
    .brand-title {{
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.02em;
      line-height: 1.15;
    }}
    .brand-sub {{
      font-size: 11.5px;
      color: var(--sub);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-top: 2px;
    }}

    .hdr-right {{
      display: flex;
      align-items: center;
      gap: 8px;
      margin-left: auto;
    }}
    .timer-badge {{
      font-variant-numeric: tabular-nums;
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.01em;
      color: var(--text);
      padding: 5px 10px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.055);
      border: 1px solid var(--border-soft);
    }}
    .pill {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--border-soft);
      background: rgba(255, 255, 255, 0.05);
      color: var(--sub);
      white-space: nowrap;
    }}
    .pill.live {{
      border-color: rgba(125, 211, 252, 0.36);
      background: rgba(56, 189, 248, 0.14);
      color: var(--ice);
    }}
    .pill.warn {{
      border-color: rgba(248, 113, 113, 0.34);
      background: rgba(248, 113, 113, 0.14);
      color: #fecaca;
    }}
    .dot {{
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--muted);
    }}
    .pill.live .dot {{
      background: var(--ice-sky);
      box-shadow: 0 0 8px rgba(125, 211, 252, 0.8);
    }}
    .pill.warn .dot {{ background: var(--red); }}

    /* Segmented mode switch */
    .tabs-wrap {{
      padding: 4px;
      border-radius: 999px;
      background: rgba(15, 22, 34, 0.56);
      border: 1px solid var(--border);
      box-shadow: var(--rim);
    }}
    .tabs {{
      position: relative;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
    }}
    .tab-indicator {{
      position: absolute;
      inset: 0 auto 0 0;
      width: 33.3333%;
      border-radius: 999px;
      background: linear-gradient(180deg, rgba(186, 230, 253, 0.18), rgba(125, 211, 252, 0.10));
      border: 1px solid rgba(186, 230, 253, 0.34);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
      transform: translate3d(0%, 0, 0);
      transition: transform 340ms var(--ease);
      pointer-events: none;
    }}
    .tab-btn {{
      position: relative;
      z-index: 1;
      border: 0;
      background: transparent;
      color: var(--sub);
      padding: 9px 8px;
      border-radius: 999px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: color 200ms ease;
    }}
    .tab-btn.active {{ color: var(--ice); }}

    /* Responsive Dashboard Grid */
    .board {{
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
      align-items: start;
    }}
    .col-left, .col-right {{
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }}

    /* Cards */
    .card-hd {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 12px 15px;
      border-bottom: 1px solid var(--border-soft);
      background: rgba(255, 255, 255, 0.025);
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }}
    .muted {{ color: var(--muted); font-size: 12px; font-weight: 500; }}
    .sub {{ color: var(--sub); font-size: 12px; font-weight: 500; }}
    .num {{ font-variant-numeric: tabular-nums; }}
    .ice {{ color: var(--ice); }}
    .gold {{ color: var(--gold); }}
    .green {{ color: var(--healer); }}

    /* KPI Grid */
    .kpi-grid {{
      display: grid;
      grid-template-columns: repeat(2, 1fr);
    }}
    .kpi {{
      padding: 13px 15px;
      border-right: 1px solid var(--border-soft);
      border-bottom: 1px solid var(--border-soft);
      min-width: 0;
    }}
    .kpi:nth-child(2n) {{ border-right: 0; }}
    .kpi.kpi-wide {{ grid-column: span 2; border-right: 0; display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }}
    .kpi-sub-strip {{
      display: grid;
      grid-template-columns: repeat(3, 1fr);
    }}
    .kpi-mini {{
      padding: 10px 12px;
      border-right: 1px solid var(--border-soft);
      min-width: 0;
    }}
    .kpi-mini:last-child {{ border-right: 0; }}
    .kpi-lbl {{ font-size: 11px; color: var(--muted); font-weight: 500; }}
    .kpi-val {{
      font-size: 23px;
      font-weight: 700;
      margin-top: 3px;
      letter-spacing: -0.025em;
      line-height: 1.1;
      color: var(--text);
    }}
    .kpi-mini .kpi-val {{ font-size: 16px; }}
    .kpi-rate {{ font-size: 11.5px; color: var(--ice); margin-top: 3px; font-weight: 600; }}

    /* Live Pace Chart */
    .chart-box {{
      padding: 12px 15px 14px;
    }}
    .chart-svg {{
      width: 100%;
      height: 118px;
      display: block;
    }}
    .chart-legend {{
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 6px;
      font-size: 11px;
      color: var(--muted);
    }}

    /* Chests & Bags */
    .chest-grid {{
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
      padding: 12px 14px;
    }}
    .chest-item {{
      padding: 10px 12px;
      border-radius: 12px;
      background: var(--glass-inner);
      border: 1px solid var(--border-soft);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }}
    .chest-top {{ display: flex; justify-content: space-between; align-items: baseline; }}
    .bar {{
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }}
    .bar-fill {{
      height: 100%;
      border-radius: 999px;
      transition: width 360ms var(--ease);
    }}
    .bags-grid {{
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      border-top: 1px solid var(--border-soft);
      background: rgba(255, 255, 255, 0.02);
    }}
    .bag-cell {{
      padding: 10px 4px;
      text-align: center;
      border-right: 1px solid var(--border-soft);
    }}
    .bag-cell:last-child {{ border-right: 0; }}
    .bag-lbl {{ font-size: 10px; color: var(--muted); }}
    .bag-val {{ font-size: 14.5px; font-weight: 700; margin-top: 3px; }}

    /* Lists & Loot Feed */
    .list {{ display: flex; flex-direction: column; }}
    .loot-scroll {{ max-height: 420px; overflow-y: auto; scrollbar-width: none; }}
    .loot-scroll::-webkit-scrollbar {{ display: none; }}
    .row {{
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      border-top: 1px solid var(--border-soft);
      transition: background 180ms ease;
    }}
    .row:first-child {{ border-top: 0; }}
    .item-ico {{
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      opacity: 0;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.055);
      border: 1px solid var(--border-soft);
      object-fit: contain;
      flex-shrink: 0;
    }}
    .item-ico-fallback {{
      position: relative;
      width: 36px;
      height: 36px;
      border-radius: 9px;
      background: rgba(255, 255, 255, 0.055);
      border: 1px solid var(--border-soft);
      display: grid;
      place-items: center;
      font-size: 10px;
      font-weight: 700;
      color: var(--muted);
      flex-shrink: 0;
    }}
    .row-main {{ min-width: 0; flex: 1; }}
    .row-title {{
      font-size: 13px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .row-sub {{ font-size: 11px; color: var(--muted); margin-top: 2px; }}
    .row-val {{ text-align: right; flex-shrink: 0; }}
    .row-silver {{ font-size: 13px; font-weight: 700; color: var(--ice); }}
    .row-src {{ font-size: 10.5px; color: var(--muted); margin-top: 1px; }}

    /* Party Performance Table with Role Colors */
    .player-row {{
      position: relative;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      border-top: 1px solid var(--border-soft);
      overflow: hidden;
    }}
    .player-row:first-child {{ border-top: 0; }}
    .player-bar {{
      position: absolute;
      inset: 0;
      transform-origin: left center;
      pointer-events: none;
      transition: transform 380ms var(--ease);
    }}
    .player-accent {{
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 3px;
      pointer-events: none;
    }}
    .player-rank {{
      position: relative;
      width: 22px;
      text-align: center;
      font-size: 11.5px;
      font-weight: 700;
      color: var(--muted);
      flex-shrink: 0;
    }}
    .player-info {{ position: relative; min-width: 0; flex: 1; }}
    .player-name-line {{
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }}
    .player-name {{
      font-size: 13px;
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .role-badge {{
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      padding: 1.5px 6px;
      border-radius: 999px;
      border: 1px solid currentColor;
      flex-shrink: 0;
      opacity: 0.92;
    }}
    .player-metrics {{
      position: relative;
      text-align: right;
      flex-shrink: 0;
    }}
    .player-primary {{ font-size: 13.5px; font-weight: 700; }}
    .player-secondary {{ font-size: 10.5px; color: var(--sub); margin-top: 1px; }}

    .empty {{
      padding: 24px 16px;
      text-align: center;
      font-size: 12.5px;
      color: var(--muted);
    }}
    .foot {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted);
      padding: 2px 6px 0;
    }}

    /* Mobile-only visibility rules (single column tab focus) */
    @media (max-width: 767px) and (orientation: portrait), (max-width: 639px) {{
      .mode-hidden-mobile {{ display: none !important; }}
    }}

    /* Tablet / Second-Monitor 2-Column Dashboard */
    @media (min-width: 768px), (orientation: landscape) and (min-width: 640px) {{
      body {{ padding: 18px 22px 28px; }}
      .shell {{ max-width: 1280px; gap: 14px; }}
      .hdr {{
        flex-wrap: nowrap;
        padding: 12px 18px;
      }}
      .hdr-tabs {{
        flex: 0 1 320px;
        margin: 0 auto;
      }}
      .board {{
        grid-template-columns: minmax(0, 1.18fr) minmax(0, 1fr);
        gap: 16px;
      }}
      .kpi-grid {{
        grid-template-columns: repeat(3, 1fr);
      }}
      .kpi {{
        border-right: 1px solid var(--border-soft);
        border-bottom: 1px solid var(--border-soft);
      }}
      .kpi:nth-child(2n) {{ border-right: 1px solid var(--border-soft); }}
      .kpi:nth-child(3n) {{ border-right: 0; }}
      .kpi.kpi-wide {{ grid-column: auto; display: block; }}
      .kpi-val {{ font-size: 25px; }}
      .chart-svg {{ height: 146px; }}
      .chest-grid {{ grid-template-columns: repeat(4, 1fr); }}
      .loot-scroll {{ max-height: 520px; }}
    }}

    @media (prefers-reduced-motion: reduce) {{
      *, *::before, *::after {{ transition: none !important; animation: none !important; }}
    }}
  </style>
</head>
<body>
  <div class="shell">
    <header class="glass hdr">
      <div class="brand-group">
        <div class="shield" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path d="M12 2.5L4.5 5.8V11.8C4.5 16.5 7.7 20.6 12 22C16.3 20.6 19.5 16.5 19.5 11.8V5.8L12 2.5Z" stroke="#BAE6FD" stroke-width="1.8" stroke-linejoin="round" fill="rgba(125,211,252,0.14)"/>
            <path d="M12 6.8L15 12L12 17.2L9 12L12 6.8Z" fill="#BAE6FD"/>
          </svg>
        </div>
        <div class="brand-text">
          <div class="brand-title">Pandora</div>
          <div id="zone-line" class="brand-sub">—</div>
        </div>
      </div>

      <div class="tabs-wrap hdr-tabs" role="tablist">
        <div class="tabs">
          <span id="tab-indicator" class="tab-indicator" aria-hidden="true"></span>
          <button id="tab-solo" class="tab-btn active" type="button" role="tab" aria-selected="true"></button>
          <button id="tab-party" class="tab-btn" type="button" role="tab" aria-selected="false"></button>
          <button id="tab-loot" class="tab-btn" type="button" role="tab" aria-selected="false"></button>
        </div>
      </div>

      <div class="hdr-right">
        <span id="val-timer" class="timer-badge num">00:00:00</span>
        <div id="status-pill" class="pill">
          <span class="dot"></span>
          <span id="status-text">…</span>
        </div>
      </div>
    </header>

    <main class="board">
      <div class="col-left">
        <!-- KPIs -->
        <section id="card-kpis" class="glass">
          <div class="kpi-grid">
            <div class="kpi">
              <div id="lbl-silver-hr" class="kpi-lbl"></div>
              <div id="val-silver-hr" class="kpi-val num ice">—</div>
              <div id="val-silver" class="kpi-rate num">0</div>
            </div>
            <div class="kpi">
              <div id="lbl-fame-hr" class="kpi-lbl"></div>
              <div id="val-fame-hr" class="kpi-val num">—</div>
              <div id="val-fame" class="kpi-rate num" style="color:var(--sub)">0</div>
            </div>
            <div class="kpi kpi-wide">
              <div id="lbl-dps" class="kpi-lbl"></div>
              <div id="val-dps" class="kpi-val num">0</div>
              <div id="val-dmg" class="kpi-rate num" style="color:var(--sub)">0</div>
            </div>
          </div>
          <div class="kpi-sub-strip">
            <div class="kpi-mini">
              <div id="lbl-dungeons" class="kpi-lbl"></div>
              <div id="val-dungeons" class="kpi-val num">0</div>
            </div>
            <div class="kpi-mini">
              <div id="lbl-chests-mini" class="kpi-lbl"></div>
              <div id="val-chests-mini" class="kpi-val num">0</div>
            </div>
            <div class="kpi-mini">
              <div id="lbl-party-mini" class="kpi-lbl"></div>
              <div id="val-party-mini" class="kpi-val num">0</div>
            </div>
          </div>
        </section>

        <!-- Live Pace Chart -->
        <section id="card-chart" class="glass">
          <div class="card-hd">
            <span id="lbl-chart"></span>
            <span id="val-chart-peak" class="muted num">—</span>
          </div>
          <div class="chart-box">
            <svg id="pace-svg" class="chart-svg" viewBox="0 0 480 140" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="paceGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#7DD3FC" stop-opacity="0.34" />
                  <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.02" />
                </linearGradient>
              </defs>
              <line x1="0" y1="35" x2="480" y2="35" stroke="rgba(255,255,255,0.06)" stroke-dasharray="4 4"/>
              <line x1="0" y1="70" x2="480" y2="70" stroke="rgba(255,255,255,0.06)" stroke-dasharray="4 4"/>
              <line x1="0" y1="105" x2="480" y2="105" stroke="rgba(255,255,255,0.06)" stroke-dasharray="4 4"/>
              <path id="pace-area" d="" fill="url(#paceGrad)"></path>
              <path id="pace-line" d="" fill="none" stroke="#7DD3FC" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path>
            </svg>
            <div class="chart-legend">
              <span id="lbl-chart-sub"></span>
              <span id="val-chart-now" class="ice num">—</span>
            </div>
          </div>
        </section>

        <!-- Party Performance Table -->
        <section id="card-party" class="glass">
          <div class="card-hd">
            <span id="lbl-party"></span>
            <span id="val-party-cnt" class="muted num">0</span>
          </div>
          <div id="party-list" class="list"></div>
        </section>
      </div>

      <div class="col-right">
        <!-- Chests & Bags Summary -->
        <section id="card-chests" class="glass">
          <div class="card-hd">
            <span id="lbl-chests"></span>
            <span id="val-chests-total" class="muted num">0</span>
          </div>
          <div id="chests-grid" class="chest-grid"></div>
          <div class="bags-grid">
            <div class="bag-cell"><div id="lbl-bags" class="bag-lbl"></div><div id="val-bags" class="bag-val num">0</div></div>
            <div class="bag-cell"><div id="lbl-bag-items" class="bag-lbl"></div><div id="val-bag-items" class="bag-val num">0</div></div>
            <div class="bag-cell"><div id="lbl-runes" class="bag-lbl" style="color:var(--ice-sky)"></div><div id="val-runes" class="bag-val num">0</div></div>
            <div class="bag-cell"><div id="lbl-souls" class="bag-lbl" style="color:var(--purple)"></div><div id="val-souls" class="bag-val num">0</div></div>
            <div class="bag-cell"><div id="lbl-relics" class="bag-lbl" style="color:var(--gold)"></div><div id="val-relics" class="bag-val num">0</div></div>
          </div>
        </section>

        <!-- Live Loot Feed -->
        <section id="card-loot" class="glass">
          <div class="card-hd">
            <span id="lbl-loot-feed"></span>
            <span id="val-loot-cnt" class="muted num">0</span>
          </div>
          <div id="loot-list" class="list loot-scroll"></div>
        </section>
      </div>
    </main>

    <footer class="foot">
      <span id="foot-note"></span>
      <span id="wakelock-state"></span>
    </footer>
  </div>

  <script nonce="{nonce}">
    (function () {{
      var TOKEN = "{safe_token}";
      var LANG = "{lang_code}";
      var T = LANG === "es" ? {{
        tabSolo: "En solitario",
        tabParty: "Grupo",
        tabLoot: "Botín",
        connected: "En vivo",
        waiting: "En espera",
        permNeeded: "Permiso necesario",
        disabled: "En pausa",
        silverHr: "Plata / hora",
        fameHr: "Fama / hora",
        dps: "DPS",
        totalPrefix: "Total: ",
        dungeons: "Mazmorras",
        chests: "Cofres",
        partyMini: "Grupo",
        chartTitle: "Ritmo de la sesión",
        chartSub: "Evolución de plata estimada",
        bags: "Bolsas",
        bagItems: "Objetos",
        runes: "Runas",
        souls: "Almas",
        relics: "Reliquias",
        lootFeed: "Botín en vivo",
        noPickups: "Todavía no hay objetos recogidos en esta sesión.",
        party: "Rendimiento del grupo",
        noParty: "Esperando actividad de combate o grupo.",
        dmg: "Daño",
        heal: "Cura",
        roleHealer: "Healer",
        roleTank: "Tanque",
        roleSupport: "Soporte",
        roleDps: "DPS",
        srcChest: "Cofre",
        srcBag: "Bolsa",
        srcPickup: "Recogido",
        green: "Verde",
        blue: "Azul",
        purple: "Morado",
        gold: "Dorado",
        zoneFallback: "Red local · Solo lectura",
        footer: "Solo lectura · Pandora · Segunda pantalla",
        wakeOn: "Pantalla activa",
        wakeOff: ""
      }} : {{
        tabSolo: "Solo",
        tabParty: "Party",
        tabLoot: "Loot",
        connected: "Live",
        waiting: "Standby",
        permNeeded: "Permission needed",
        disabled: "Paused",
        silverHr: "Silver / hour",
        fameHr: "Fame / hour",
        dps: "DPS",
        totalPrefix: "Total: ",
        dungeons: "Dungeons",
        chests: "Chests",
        partyMini: "Party",
        chartTitle: "Session pace",
        chartSub: "Estimated silver trend",
        bags: "Bags",
        bagItems: "Items",
        runes: "Runes",
        souls: "Souls",
        relics: "Relics",
        lootFeed: "Live loot",
        noPickups: "No items picked up yet in this session.",
        party: "Party performance",
        noParty: "Waiting for party or combat activity.",
        dmg: "Dmg",
        heal: "Heal",
        roleHealer: "Healer",
        roleTank: "Tank",
        roleSupport: "Support",
        roleDps: "DPS",
        srcChest: "Chest",
        srcBag: "Bag",
        srcPickup: "Pickup",
        green: "Green",
        blue: "Blue",
        purple: "Purple",
        gold: "Gold",
        zoneFallback: "Local Wi-Fi · Read-only",
        footer: "Read-only · Pandora · Second screen",
        wakeOn: "Screen awake",
        wakeOff: ""
      }};

      function $(id) {{ return document.getElementById(id); }}
      $("tab-solo").textContent = T.tabSolo;
      $("tab-party").textContent = T.tabParty;
      $("tab-loot").textContent = T.tabLoot;
      $("lbl-silver-hr").textContent = T.silverHr;
      $("lbl-fame-hr").textContent = T.fameHr;
      $("lbl-dps").textContent = T.dps;
      $("lbl-dungeons").textContent = T.dungeons;
      $("lbl-chests-mini").textContent = T.chests;
      $("lbl-party-mini").textContent = T.partyMini;
      $("lbl-chart").textContent = T.chartTitle;
      $("lbl-chart-sub").textContent = T.chartSub;
      $("lbl-chests").textContent = T.chests;
      $("lbl-bags").textContent = T.bags;
      $("lbl-bag-items").textContent = T.bagItems;
      $("lbl-runes").textContent = T.runes;
      $("lbl-souls").textContent = T.souls;
      $("lbl-relics").textContent = T.relics;
      $("lbl-loot-feed").textContent = T.lootFeed;
      $("lbl-party").textContent = T.party;
      $("foot-note").textContent = T.footer;

      var activeMode = "solo";
      var lastSyncedDesktopMode = null;
      var wakeLockDesired = true;
      var wakeLockSentinel = null;
      var paceSamples = [];

      function applyViewMode(mode) {{
        activeMode = (mode === "party" || mode === "loot") ? mode : "solo";
        var idx = activeMode === "party" ? 1 : (activeMode === "loot" ? 2 : 0);
        var indicator = $("tab-indicator");
        if (indicator) indicator.style.transform = "translate3d(" + (idx * 100) + "%,0,0)";
        ["solo", "party", "loot"].forEach(function (m) {{
          var btn = $("tab-" + m);
          if (btn) {{
            btn.classList.toggle("active", m === activeMode);
            btn.setAttribute("aria-selected", m === activeMode ? "true" : "false");
          }}
        }});
        // Mobile portrait switches focused cards; tablet/landscape always shows the 2-column dashboard.
        $("card-kpis").classList.toggle("mode-hidden-mobile", activeMode !== "solo");
        $("card-chart").classList.toggle("mode-hidden-mobile", activeMode !== "solo");
        $("card-chests").classList.toggle("mode-hidden-mobile", activeMode === "party");
        $("card-party").classList.toggle("mode-hidden-mobile", activeMode !== "party");
        $("card-loot").classList.toggle("mode-hidden-mobile", activeMode === "party");
      }}

      $("tab-solo").addEventListener("click", function () {{ applyViewMode("solo"); }});
      $("tab-party").addEventListener("click", function () {{ applyViewMode("party"); }});
      $("tab-loot").addEventListener("click", function () {{ applyViewMode("loot"); }});
      applyViewMode("solo");

      function syncWakeLock(shouldKeepAwake) {{
        wakeLockDesired = !!shouldKeepAwake;
        if (!("wakeLock" in navigator)) {{
          $("wakelock-state").textContent = "";
          return;
        }}
        if (wakeLockDesired) {{
          if (!wakeLockSentinel && document.visibilityState === "visible") {{
            navigator.wakeLock.request("screen").then(function (sentinel) {{
              wakeLockSentinel = sentinel;
              $("wakelock-state").textContent = T.wakeOn;
              sentinel.addEventListener("release", function () {{
                wakeLockSentinel = null;
                if (!wakeLockDesired) $("wakelock-state").textContent = T.wakeOff;
              }});
            }}).catch(function () {{}});
          }}
        }} else {{
          if (wakeLockSentinel) {{
            wakeLockSentinel.release().catch(function () {{}});
            wakeLockSentinel = null;
          }}
          $("wakelock-state").textContent = T.wakeOff;
        }}
      }}

      document.addEventListener("visibilitychange", function () {{
        if (document.visibilityState === "visible" && wakeLockDesired) {{
          syncWakeLock(true);
        }}
      }});

      function fmtCompact(v) {{
        var n = Number.isFinite(Number(v)) ? Number(v) : 0;
        var abs = Math.abs(n);
        if (abs >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
        if (abs >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
        if (abs >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
        return String(Math.trunc(n));
      }}
      function fmtHms(ms) {{
        var s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
        var h = Math.floor(s / 3600);
        var m = Math.floor((s % 3600) / 60);
        var sec = s % 60;
        return [h, m, sec].map(function (x) {{ return String(x).padStart(2, "0"); }}).join(":");
      }}
      function esc(str) {{
        return String(str || "").replace(/[&<>"']/g, function (c) {{
          return ({{ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }})[c];
        }});
      }}
      document.addEventListener("load", function (event) {{
        var image = event.target;
        if (image instanceof HTMLImageElement && image.classList.contains("item-ico") && image.naturalWidth) {{
          image.style.opacity = "1";
          image.previousElementSibling.style.visibility = "hidden";
        }}
      }}, true);
      function itemIconUrl(id, quality) {{
        var clean = String(id || "").trim().toUpperCase();
        if (clean.length > 128 || !/^[A-Z0-9_]+(@[0-4])?$/.test(clean) ||
            /^ITEM_|^UNIQUE_UNLOCK_|^T(?:0|9|\d{{2,}})_|^T\d+_$/.test(clean)) return "";
        clean = clean.replace(/@0$/, "");
        var resource = clean.match(/^(T[1-8]_(?:ORE|WOOD|FIBER|HIDE|PLANKS|METALBAR|CLOTH|LEATHER))(?:_LEVEL([1-4]))?(?:@([1-4]))?$/);
        if (resource) {{
          var level = resource[3] || resource[2];
          clean = resource[1] + (level ? "_LEVEL" + level + "@" + level : "");
          quality = 1;
        }}
        var q = Math.min(5, Math.max(1, Math.trunc(Number(quality)) || 1));
        return "https://render.albiononline.com/v1/item/" + encodeURIComponent(clean) + ".png?quality=" + q + "&size=64";
      }}
      function iconHtml(id, quality, label) {{
        var url = itemIconUrl(id, quality);
        var glyph = /_(2H|MAIN)_/i.test(id)
          ? 'M4 3l3 1 11 11-3 3L4 7z M12 19l7-7 M17 17l4 4'
          : 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10';
        var svg = '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="' + glyph + '"/></svg>';
        var img = url ? '<img class="item-ico" src="' + esc(url) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : "";
        return '<span class="item-ico-fallback" role="img" aria-label="' + esc(label) + '">' + svg + img + '</span>';
      }}
      function classifyRole(member) {{
        if (member.role === "healer") {{
          return {{ id: "healer", label: T.roleHealer, color: "#34d399", tint: "rgba(52,211,153,0.16)" }};
        }}
        if (member.role === "support") {{
          return {{ id: "support", label: T.roleSupport, color: "#fbbf24", tint: "rgba(251,191,36,0.16)" }};
        }}
        if (member.role === "tank") {{
          return {{ id: "tank", label: T.roleTank, color: "#38bdf8", tint: "rgba(56,189,248,0.16)" }};
        }}
        if (member.role === "unknown") {{
          return {{ id: "unknown", label: "—", color: "#cbd5e1", tint: "rgba(255,255,255,0.08)" }};
        }}
        return {{ id: "dps", label: T.roleDps, color: "#f87171", tint: "rgba(239,68,68,0.16)" }};
      }}

      function updatePaceChart(silver) {{
        var val = Math.max(0, Number(silver) || 0);
        if (!paceSamples.length) {{
          if (val > 0) {{
            paceSamples = [val, val];
          }} else {{
            paceSamples = [0, 0, 0, 0, 0, 0];
          }}
        }} else {{
          var last = paceSamples[paceSamples.length - 1];
          if (val < last) {{
            paceSamples = [0, val];
          }} else if (val !== last || paceSamples.length < 18) {{
            paceSamples.push(val);
            if (paceSamples.length > 24) paceSamples.shift();
          }}
        }}
        var max = Math.max.apply(null, [1].concat(paceSamples));
        var w = 480;
        var h = 132;
        var padTop = 10;
        var usableH = h - padTop - 4;
        var step = paceSamples.length > 1 ? w / (paceSamples.length - 1) : w;
        var pts = paceSamples.map(function (v, i) {{
          var x = (i * step).toFixed(1);
          var y = (padTop + usableH - (v / max) * usableH).toFixed(1);
          return [x, y];
        }});
        var lineD = pts.map(function (p, i) {{ return (i === 0 ? "M" : "L") + p[0] + " " + p[1]; }}).join(" ");
        var areaD = lineD + " L" + pts[pts.length - 1][0] + " " + h + " L" + pts[0][0] + " " + h + " Z";
        $("pace-line").setAttribute("d", lineD);
        $("pace-area").setAttribute("d", areaD);
        $("val-chart-peak").textContent = val > 0 ? (fmtCompact(max) + " max") : "—";
        $("val-chart-now").textContent = fmtCompact(val);
      }}

      var latestSnap = null;
      var syncBaseClientMs = Date.now();

      function renderTimer() {{
        if (!latestSnap || !latestSnap.session) return;
        var s = latestSnap.session;
        var elapsed = Number(s.elapsedMs) || 0;
        if (s.status === "active" && s.startedAt) {{
          elapsed = Math.max(elapsed, elapsed + (Date.now() - syncBaseClientMs));
        }}
        $("val-timer").textContent = fmtHms(elapsed);
        $("val-dps").textContent = fmtCompact(elapsed > 0 ? Math.round((s.damageDealt || 0) * 1000 / elapsed) : 0);
        var silver = Number(s.estimatedSilver) || 0;
        var fame = Number(s.totalFame) || 0;
        $("val-silver-hr").textContent = elapsed < 60000 ? "—" : (fmtCompact(Math.round(silver * 3600000 / elapsed)) + "/h");
        $("val-fame-hr").textContent = elapsed < 60000 ? "—" : (fmtCompact(Math.round(fame * 3600000 / elapsed)) + "/h");
      }}

      function renderLootListHtml(items) {{
        if (!items.length) {{
          return '<div class="empty">' + esc(T.noPickups) + '</div>';
        }}
        return items.map(function (it) {{
          var name = LANG === "es" ? (it.nameEs || it.name_es || it.itemId || it.item_id) : (it.nameEn || it.name_en || it.itemId || it.item_id);
          var id = it.itemId || it.item_id || "";
          var qty = Math.max(1, Math.trunc(Number(it.quantity)) || 1);
          var silver = Number(it.estimatedSilver != null ? it.estimatedSilver : it.total_price) || 0;
          var src = it.player_name ? esc(it.player_name) : (it.source === "chest" ? T.srcChest : (it.source === "bag" ? T.srcBag : T.srcPickup));
          return '<div class="row">' +
            iconHtml(id, it.quality, name) +
            '<div class="row-main"><div class="row-title">' + esc(name) + ' <span class="muted num">×' + qty + '</span></div>' +
            '<div class="row-sub">' + src + '</div></div>' +
            '<div class="row-val">' +
              (silver > 0 ? '<div class="row-silver num">' + esc(fmtCompact(silver)) + '</div>' : '<div class="row-src">—</div>') +
            '</div>' +
            '</div>';
        }}).join("");
      }}

      var previousMarkup = new Map();
      function replaceList(id, html) {{
        if (previousMarkup.get(id) === html) return;
        previousMarkup.set(id, html);
        $(id).innerHTML = html;
      }}
      function render(snap) {{
        latestSnap = snap;
        syncBaseClientMs = Date.now();
        var s = snap.session || {{}};
        var c = snap.combat_loot || {{}};
        var st = snap.listener_status || {{}};
        var prefs = snap.mobile_prefs || null;

        if (prefs) {{
          if (prefs.view_mode && prefs.view_mode !== lastSyncedDesktopMode) {{
            lastSyncedDesktopMode = prefs.view_mode;
            applyViewMode(prefs.view_mode);
          }}
          syncWakeLock(prefs.keep_screen_awake !== false);
        }}

        var pill = $("status-pill");
        pill.classList.remove("live", "warn");
        if (st.state === "connected" || s.status === "active") {{
          pill.classList.add("live");
          $("status-text").textContent = T.connected;
        }} else if (st.state === "permission_required" || st.state === "error") {{
          pill.classList.add("warn");
          $("status-text").textContent = T.permNeeded;
        }} else if (st.state === "disabled") {{
          $("status-text").textContent = T.disabled;
        }} else {{
          $("status-text").textContent = T.waiting;
        }}

        $("zone-line").textContent = s.zoneName || c.zone_name || T.zoneFallback;
        $("val-silver").textContent = T.totalPrefix + fmtCompact(s.estimatedSilver || 0);
        $("val-fame").textContent = T.totalPrefix + fmtCompact(s.totalFame || 0);
        $("val-dmg").textContent = T.dmg + ": " + fmtCompact(s.damageDealt || 0);
        $("val-dungeons").textContent = String(s.dungeonsCompleted || 0);
        updatePaceChart(s.estimatedSilver || 0);
        renderTimer();

        var chests = s.chests || {{ green: 0, blue: 0, purple: 0, gold: 0 }};
        var totalChests = (chests.green || 0) + (chests.blue || 0) + (chests.purple || 0) + (chests.gold || 0);
        $("val-chests-total").textContent = String(totalChests);
        $("val-chests-mini").textContent = String(totalChests);
        var rarities = [
          {{ k: "green", lbl: T.green, col: "#34d399" }},
          {{ k: "blue", lbl: T.blue, col: "#38bdf8" }},
          {{ k: "purple", lbl: T.purple, col: "#c084fc" }},
          {{ k: "gold", lbl: T.gold, col: "#f5c06b" }}
        ];
        replaceList("chests-grid", rarities.map(function (r) {{
          var cnt = Number(chests[r.k]) || 0;
          var pct = totalChests > 0 ? Math.round((cnt / totalChests) * 100) : 0;
          return '<div class="chest-item">' +
            '<div class="chest-top"><span style="font-size:11.5px;font-weight:600;color:' + r.col + '">' + r.lbl + '</span>' +
            '<span class="num" style="font-size:15px;font-weight:700">' + cnt + '</span></div>' +
            '<div class="bar"><div class="bar-fill" style="width:' + pct + '%;background:' + r.col + '"></div></div>' +
            '</div>';
        }}).join(""));

        var bags = s.lootBags || {{}};
        $("val-bags").textContent = String(bags.bagsOpened || 0);
        $("val-bag-items").textContent = String(bags.itemsCount || 0);
        $("val-runes").textContent = String(bags.runes || 0);
        $("val-souls").textContent = String(bags.souls || 0);
        $("val-relics").textContent = String(bags.relics || 0);

        var sessionItems = (s.recentPickups && s.recentPickups.length) ? s.recentPickups : (s.highlightedLoot || []);
        var feedItems = (c.in_party && c.party_loot_feed && c.party_loot_feed.length) ? c.party_loot_feed : sessionItems;
        $("val-loot-cnt").textContent = String(feedItems.length);
        replaceList("loot-list", renderLootListHtml(feedItems));

        var members = c.in_party ? (c.party_members || []).slice() : [];
        $("val-party-cnt").textContent = String(members.length);
        $("val-party-mini").textContent = String(members.length);
        if (!members.length) {{
          replaceList("party-list", '<div class="empty">' + esc(T.noParty) + '</div>');
        }} else {{
          function metric(m) {{
            var n = Number(m.role === "healer" ? m.healing : m.damage);
            return Number.isFinite(n) ? Math.max(0, n) : 0;
          }}
          members.sort(function (a, b) {{ return metric(b) - metric(a); }});
          var maxMetric = Math.max(1, metric(members[0]));
          replaceList("party-list", members.map(function (m, idx) {{
            var role = classifyRole(m);
            var primaryVal = metric(m);
            var primaryLbl = role.id === "healer" ? T.heal : T.dmg;
            var pct = primaryVal / maxMetric;
            var lootSilver = Number(m.estimated_silver) || 0;
            var secondaryTxt = lootSilver > 0 ? (fmtCompact(lootSilver) + " loot") : (((m.looted_items || []).length) + " loot");
            return '<div class="player-row">' +
              '<span class="player-bar" style="transform:scaleX(' + pct.toFixed(3) + ');background:' + role.tint + '"></span>' +
              '<span class="player-accent" style="background:' + role.color + '"></span>' +
              '<span class="player-rank num">#' + (idx + 1) + '</span>' +
              iconHtml(m.weapon_id || "", 1, m.player_name) +
              '<div class="player-info">' +
                '<div class="player-name-line">' +
                  '<span class="player-name">' + esc(m.player_name) + '</span>' +
                  '<span class="role-badge" style="color:' + role.color + ';background:' + role.tint + '">' + esc(role.label) + '</span>' +
                '</div>' +
                '<div class="row-sub num">' + esc(secondaryTxt) + '</div>' +
              '</div>' +
              '<div class="player-metrics">' +
                '<div class="player-primary num" style="color:' + role.color + '">' + fmtCompact(primaryVal) + '</div>' +
                '<div class="player-secondary">' + esc(primaryLbl) + '</div>' +
              '</div>' +
            '</div>';
          }}).join(""));
        }}
      }}

      // The stream sends a full snapshot on connect. A concurrent HTTP
      // snapshot could arrive later and overwrite a newer combat update.
      var es, timer, frame, pending;
      function connectSse() {{
        if (es) return;
        timer = setInterval(renderTimer, 1000);
        es = new EventSource("/events?t=" + encodeURIComponent(TOKEN));
        es.onmessage = function (ev) {{
          try {{ pending = JSON.parse(ev.data); }} catch (_) {{ return; }}
          if (!frame) frame = requestAnimationFrame(function () {{
            frame = 0;
            render(pending);
          }});
        }};
        // EventSource retries network failures and stops on revoked tokens.
        es.onerror = function () {{
          latestSnap = null;
          $("status-pill").classList.remove("live");
          $("status-text").textContent = es.readyState === EventSource.CLOSED ? T.disabled : T.waiting;
        }};
      }}
      window.addEventListener("pagehide", function () {{
        if (es) es.close();
        es = null;
        clearInterval(timer);
        cancelAnimationFrame(frame);
        frame = 0;
      }});
      window.addEventListener("pageshow", connectSse);
      connectSse();
    }})();
  </script>
</body>
</html>
"##
    )
}

fn escape_js_string(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\'' => out.push_str("\\'"),
            '<' => out.push_str("\\u003C"),
            '>' => out.push_str("\\u003E"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(ch),
        }
    }
    out
}

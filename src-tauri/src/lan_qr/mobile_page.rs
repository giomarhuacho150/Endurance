use crate::core::i18n::Language;

/// Builds the self-contained, strictly read-only, responsive dark OLED mobile companion HTML page.
/// Supports desktop-synced view modes (`solo`, `party`, `loot`) and the browser Screen Wake Lock API.
pub fn render_mobile_html(token: &str, language: Language) -> String {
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
  <meta name="theme-color" content="#09090B" />
  <title>{page_title}</title>
  <style>
    :root {{
      --bg: #09090b;
      --surface: #111113;
      --surface-2: #161619;
      --border: rgba(255, 255, 255, 0.08);
      --text: #f4f4f5;
      --muted: #a1a1aa;
      --dim: #71717a;
      --gold: #f5c06b;
      --green: #34d399;
      --sky: #38bdf8;
      --purple: #c084fc;
      --red: #f87171;
    }}
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100dvh;
      padding: 14px 14px 28px;
      -webkit-font-smoothing: antialiased;
    }}
    .wrap {{ max-width: 560px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }}
    .hdr {{
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; border-radius: 14px;
      background: var(--surface); border: 1px solid var(--border);
    }}
    .brand {{ display: flex; flex-direction: column; gap: 2px; min-width: 0; }}
    .brand-title {{ font-size: 16px; font-weight: 700; letter-spacing: -0.02em; }}
    .brand-sub {{ font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .pill {{
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
      border: 1px solid var(--border); background: rgba(255,255,255,0.04); color: var(--muted);
      white-space: nowrap;
    }}
    .pill.live {{ border-color: rgba(52,211,153,0.32); background: rgba(52,211,153,0.12); color: var(--green); }}
    .pill.warn {{ border-color: rgba(248,113,113,0.32); background: rgba(248,113,113,0.12); color: var(--red); }}
    .dot {{ width: 7px; height: 7px; border-radius: 999px; background: var(--dim); }}
    .pill.live .dot {{ background: var(--green); }}
    .pill.warn .dot {{ background: var(--red); }}

    .tabs {{
      display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;
      padding: 4px; border-radius: 12px;
      background: var(--surface); border: 1px solid var(--border);
    }}
    .tab-btn {{
      border: 0; background: transparent; color: var(--muted);
      padding: 8px 6px; border-radius: 8px; font-size: 12px; font-weight: 600;
      cursor: pointer; transition: background 0.15s, color 0.15s;
    }}
    .tab-btn.active {{ background: #f4f4f5; color: #09090b; }}

    .card {{
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 14px; overflow: hidden;
    }}
    .card-hd {{
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 11px 14px; border-bottom: 1px solid rgba(255,255,255,0.06);
      font-size: 13px; font-weight: 600;
    }}
    .muted {{ color: var(--muted); font-size: 12px; font-weight: 500; }}
    .num {{ font-variant-numeric: tabular-nums; }}

    .kpi-grid {{ display: grid; grid-template-columns: repeat(3, 1fr); }}
    .kpi {{ padding: 12px; border-right: 1px solid rgba(255,255,255,0.06); }}
    .kpi:last-child {{ border-right: 0; }}
    .kpi-lbl {{ font-size: 11px; color: var(--muted); }}
    .kpi-val {{ font-size: 19px; font-weight: 700; margin-top: 4px; letter-spacing: -0.02em; }}
    .kpi-sub {{ font-size: 11px; color: var(--gold); margin-top: 2px; font-weight: 600; }}
    .gold {{ color: var(--gold); }}
    .green {{ color: var(--green); }}

    .chest-grid {{ display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; padding: 12px 14px; }}
    .chest-item {{
      padding: 10px 12px; border-radius: 10px;
      background: var(--surface-2); border: 1px solid rgba(255,255,255,0.06);
      display: flex; flex-direction: column; gap: 6px;
    }}
    .chest-top {{ display: flex; justify-content: space-between; align-items: baseline; }}
    .bar {{ height: 4px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }}
    .bar-fill {{ height: 100%; border-radius: 999px; transition: width 0.35s ease; }}

    .bags-grid {{ display: grid; grid-template-columns: repeat(5, 1fr); border-top: 1px solid rgba(255,255,255,0.06); }}
    .bag-cell {{ padding: 10px 6px; text-align: center; border-right: 1px solid rgba(255,255,255,0.06); }}
    .bag-cell:last-child {{ border-right: 0; }}
    .bag-lbl {{ font-size: 10px; color: var(--muted); }}
    .bag-val {{ font-size: 15px; font-weight: 700; margin-top: 3px; }}

    .list {{ display: flex; flex-direction: column; }}
    .row {{
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 14px; border-top: 1px solid rgba(255,255,255,0.06);
    }}
    .row:first-child {{ border-top: 0; }}
    .row-main {{ min-width: 0; flex: 1; }}
    .row-title {{ font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .row-sub {{ font-size: 11px; color: var(--muted); margin-top: 2px; }}
    .tag {{
      font-size: 10.5px; font-weight: 600; padding: 2px 7px; border-radius: 6px;
      background: rgba(255,255,255,0.06); color: var(--muted);
    }}

    .player-card {{
      padding: 12px 14px; border-top: 1px solid rgba(255,255,255,0.06);
      display: flex; flex-direction: column; gap: 8px;
    }}
    .player-card:first-child {{ border-top: 0; }}
    .player-head {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; }}
    .player-name {{ font-size: 14px; font-weight: 700; }}
    .meters {{ display: flex; flex-direction: column; gap: 5px; }}
    .meter-row {{ display: flex; align-items: center; gap: 8px; font-size: 11.5px; }}
    .meter-lbl {{ width: 64px; font-weight: 600; }}
    .meter-track {{ flex: 1; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.07); overflow: hidden; }}
    .loot-chips {{ display: flex; flex-wrap: wrap; gap: 6px; }}
    .chip {{
      font-size: 11.5px; padding: 4px 8px; border-radius: 8px;
      background: var(--surface-2); border: 1px solid rgba(255,255,255,0.08);
    }}
    .empty {{ padding: 18px 14px; text-align: center; font-size: 12.5px; color: var(--muted); }}
    .foot {{
      display: flex; align-items: center; justify-content: space-between;
      font-size: 11px; color: var(--dim); padding: 4px 4px 0;
    }}
    .hidden {{ display: none !important; }}
  </style>
</head>
<body>
  <div class="wrap">
    <header class="hdr">
      <div class="brand">
        <div class="brand-title">Pandora</div>
        <div id="zone-line" class="brand-sub">—</div>
      </div>
      <div id="status-pill" class="pill">
        <span class="dot"></span>
        <span id="status-text">…</span>
      </div>
    </header>

    <div class="tabs" role="tablist">
      <button id="tab-solo" class="tab-btn active" type="button"></button>
      <button id="tab-party" class="tab-btn" type="button"></button>
      <button id="tab-loot" class="tab-btn" type="button"></button>
    </div>

    <section id="view-solo" class="wrap" style="gap:12px;">
      <div class="card">
        <div class="kpi-grid">
          <div class="kpi">
            <div id="lbl-timer" class="kpi-lbl"></div>
            <div id="val-timer" class="kpi-val num">00:00:00</div>
          </div>
          <div class="kpi">
            <div id="lbl-dungeons" class="kpi-lbl"></div>
            <div id="val-dungeons" class="kpi-val num">0</div>
          </div>
          <div class="kpi">
            <div id="lbl-silver" class="kpi-lbl"></div>
            <div id="val-silver" class="kpi-val num gold">0</div>
            <div id="val-silver-hr" class="kpi-sub num">0/h</div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-hd">
          <span id="lbl-chests"></span>
          <span id="val-chests-total" class="muted num">0</span>
        </div>
        <div id="chests-grid" class="chest-grid"></div>
        <div class="bags-grid">
          <div class="bag-cell"><div id="lbl-bags" class="bag-lbl"></div><div id="val-bags" class="bag-val num">0</div></div>
          <div class="bag-cell"><div id="lbl-bag-items" class="bag-lbl"></div><div id="val-bag-items" class="bag-val num">0</div></div>
          <div class="bag-cell"><div id="lbl-runes" class="bag-lbl" style="color:var(--sky)"></div><div id="val-runes" class="bag-val num">0</div></div>
          <div class="bag-cell"><div id="lbl-souls" class="bag-lbl" style="color:var(--purple)"></div><div id="val-souls" class="bag-val num">0</div></div>
          <div class="bag-cell"><div id="lbl-relics" class="bag-lbl" style="color:var(--gold)"></div><div id="val-relics" class="bag-val num">0</div></div>
        </div>
      </div>

      <div class="card">
        <div class="card-hd">
          <span id="lbl-pickups"></span>
          <span id="val-pickups-cnt" class="muted num">0</span>
        </div>
        <div id="pickups-list" class="list"></div>
      </div>
    </section>

    <section id="view-party" class="wrap hidden" style="gap:12px;">
      <div class="card">
        <div class="card-hd">
          <span id="lbl-party"></span>
          <span id="val-party-cnt" class="muted num">0</span>
        </div>
        <div id="party-list" class="list"></div>
      </div>
    </section>

    <section id="view-loot" class="wrap hidden" style="gap:12px;">
      <div class="card">
        <div class="kpi-grid">
          <div class="kpi">
            <div id="lbl-loot-silver" class="kpi-lbl"></div>
            <div id="val-loot-silver" class="kpi-val num gold">0</div>
          </div>
          <div class="kpi">
            <div id="lbl-loot-hr" class="kpi-lbl"></div>
            <div id="val-loot-hr" class="kpi-val num">0/h</div>
          </div>
          <div class="kpi">
            <div id="lbl-loot-chests" class="kpi-lbl"></div>
            <div id="val-loot-chests" class="kpi-val num">0</div>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-hd">
          <span id="lbl-loot-feed"></span>
          <span id="val-loot-cnt" class="muted num">0</span>
        </div>
        <div id="loot-only-list" class="list"></div>
      </div>
    </section>

    <footer class="foot">
      <span id="foot-note"></span>
      <span id="wakelock-state"></span>
    </footer>
  </div>

  <script>
    (function () {{
      var TOKEN = "{safe_token}";
      var LANG = "{lang_code}";
      var T = LANG === "es" ? {{
        tabSolo: "Farmeo Solo",
        tabParty: "Grupo",
        tabLoot: "Solo Botín",
        connected: "Conectado",
        waiting: "Esperando a Albion",
        permNeeded: "Permiso necesario",
        disabled: "En pausa",
        timer: "Tiempo",
        dungeons: "Mazmorras",
        silver: "Plata est.",
        silverHr: "Plata / hora",
        chests: "Cofres",
        bags: "Bolsas",
        bagItems: "Objetos",
        runes: "Runas",
        souls: "Almas",
        relics: "Reliquias",
        pickups: "Recogido recientemente",
        lootFeed: "Drops de la sesión",
        noPickups: "Todavía no hay objetos recogidos en esta sesión.",
        party: "CombatLoot Grupo",
        noParty: "Esperando actividad de combate o grupo.",
        dmg: "Daño",
        heal: "Cura",
        srcChest: "Cofre",
        srcBag: "Bolsa",
        srcPickup: "Recogido",
        green: "Verde",
        blue: "Azul",
        purple: "Morado",
        gold: "Dorado",
        zoneFallback: "Red local · Solo lectura",
        footer: "Solo lectura · Pandora",
        wakeOn: "Pantalla activa",
        wakeOff: ""
      }} : {{
        tabSolo: "Solo Farming",
        tabParty: "Party",
        tabLoot: "Loot Only",
        connected: "Connected",
        waiting: "Waiting for Albion",
        permNeeded: "Permission needed",
        disabled: "Paused",
        timer: "Timer",
        dungeons: "Dungeons",
        silver: "Est. silver",
        silverHr: "Silver / hour",
        chests: "Chests",
        bags: "Bags",
        bagItems: "Items",
        runes: "Runes",
        souls: "Souls",
        relics: "Relics",
        pickups: "Recent pickups",
        lootFeed: "Session drops",
        noPickups: "No items picked up yet in this session.",
        party: "Party CombatLoot",
        noParty: "Waiting for party or combat activity.",
        dmg: "Dmg",
        heal: "Heal",
        srcChest: "Chest",
        srcBag: "Bag",
        srcPickup: "Pickup",
        green: "Green",
        blue: "Blue",
        purple: "Purple",
        gold: "Gold",
        zoneFallback: "Local Wi-Fi · Read-only",
        footer: "Read-only · Pandora",
        wakeOn: "Screen awake",
        wakeOff: ""
      }};

      function $(id) {{ return document.getElementById(id); }}
      $("tab-solo").textContent = T.tabSolo;
      $("tab-party").textContent = T.tabParty;
      $("tab-loot").textContent = T.tabLoot;
      $("lbl-timer").textContent = T.timer;
      $("lbl-dungeons").textContent = T.dungeons;
      $("lbl-silver").textContent = T.silver;
      $("lbl-chests").textContent = T.chests;
      $("lbl-bags").textContent = T.bags;
      $("lbl-bag-items").textContent = T.bagItems;
      $("lbl-runes").textContent = T.runes;
      $("lbl-souls").textContent = T.souls;
      $("lbl-relics").textContent = T.relics;
      $("lbl-pickups").textContent = T.pickups;
      $("lbl-party").textContent = T.party;
      $("lbl-loot-silver").textContent = T.silver;
      $("lbl-loot-hr").textContent = T.silverHr;
      $("lbl-loot-chests").textContent = T.chests;
      $("lbl-loot-feed").textContent = T.lootFeed;
      $("foot-note").textContent = T.footer;

      var activeMode = "solo";
      var lastSyncedDesktopMode = null;
      var wakeLockDesired = true;
      var wakeLockSentinel = null;

      function applyViewMode(mode) {{
        activeMode = (mode === "party" || mode === "loot") ? mode : "solo";
        ["solo", "party", "loot"].forEach(function (m) {{
          var btn = $("tab-" + m);
          var sec = $("view-" + m);
          if (btn) btn.classList.toggle("active", m === activeMode);
          if (sec) sec.classList.toggle("hidden", m !== activeMode);
        }});
      }}

      $("tab-solo").addEventListener("click", function () {{ applyViewMode("solo"); }});
      $("tab-party").addEventListener("click", function () {{ applyViewMode("party"); }});
      $("tab-loot").addEventListener("click", function () {{ applyViewMode("loot"); }});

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
        var n = Number(v) || 0;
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
        var silver = Number(s.estimatedSilver) || 0;
        var perHr = silver <= 0 || elapsed <= 0 ? 0 : (elapsed < 60000 ? silver : Math.round(silver / (elapsed / 3600000)));
        $("val-silver-hr").textContent = fmtCompact(perHr) + "/h";
        $("val-loot-hr").textContent = fmtCompact(perHr) + "/h";
      }}

      function renderLootListHtml(items) {{
        if (!items.length) {{
          return '<div class="empty">' + esc(T.noPickups) + '</div>';
        }}
        return items.map(function (it) {{
          var name = LANG === "es" ? (it.nameEs || it.itemId) : (it.nameEn || it.itemId);
          var src = it.source === "chest" ? T.srcChest : (it.source === "bag" ? T.srcBag : T.srcPickup);
          var valTxt = it.estimatedSilver > 0 ? fmtCompact(it.estimatedSilver) : "";
          return '<div class="row">' +
            '<div class="row-main"><div class="row-title">' + esc(name) + ' <span class="muted num">×' + (it.quantity || 1) + '</span></div>' +
            '<div class="row-sub">' + esc(src) + '</div></div>' +
            (valTxt ? '<span class="num gold" style="font-size:13px;font-weight:700">' + esc(valTxt) + '</span>' : '<span class="tag">' + esc(src) + '</span>') +
            '</div>';
        }}).join("");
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
        $("val-dungeons").textContent = String(s.dungeonsCompleted || 0);
        $("val-silver").textContent = fmtCompact(s.estimatedSilver || 0);
        $("val-loot-silver").textContent = fmtCompact(s.estimatedSilver || 0);
        renderTimer();

        var chests = s.chests || {{ green: 0, blue: 0, purple: 0, gold: 0 }};
        var totalChests = (chests.green || 0) + (chests.blue || 0) + (chests.purple || 0) + (chests.gold || 0);
        $("val-chests-total").textContent = String(totalChests);
        $("val-loot-chests").textContent = String(totalChests);
        var rarities = [
          {{ k: "green", lbl: T.green, col: "#34d399" }},
          {{ k: "blue", lbl: T.blue, col: "#38bdf8" }},
          {{ k: "purple", lbl: T.purple, col: "#c084fc" }},
          {{ k: "gold", lbl: T.gold, col: "#f5c06b" }}
        ];
        $("chests-grid").innerHTML = rarities.map(function (r) {{
          var cnt = chests[r.k] || 0;
          var pct = totalChests > 0 ? Math.round((cnt / totalChests) * 100) : 0;
          return '<div class="chest-item">' +
            '<div class="chest-top"><span style="font-size:12px;font-weight:600;color:' + r.col + '">' + r.lbl + '</span>' +
            '<span class="num" style="font-size:15px;font-weight:700">' + cnt + '</span></div>' +
            '<div class="bar"><div class="bar-fill" style="width:' + pct + '%;background:' + r.col + '"></div></div>' +
            '</div>';
        }}).join("");

        var bags = s.lootBags || {{}};
        $("val-bags").textContent = String(bags.bagsOpened || 0);
        $("val-bag-items").textContent = String(bags.itemsCount || 0);
        $("val-runes").textContent = String(bags.runes || 0);
        $("val-souls").textContent = String(bags.souls || 0);
        $("val-relics").textContent = String(bags.relics || 0);

        var items = (s.recentPickups && s.recentPickups.length) ? s.recentPickups : (s.highlightedLoot || []);
        $("val-pickups-cnt").textContent = String(items.length);
        $("val-loot-cnt").textContent = String(items.length);
        var lootHtml = renderLootListHtml(items);
        $("pickups-list").innerHTML = lootHtml;
        $("loot-only-list").innerHTML = lootHtml;

        var members = c.party_members || [];
        $("val-party-cnt").textContent = String(members.length);
        if (!members.length) {{
          $("party-list").innerHTML = '<div class="empty">' + esc(T.noParty) + '</div>';
        }} else {{
          var maxDmg = Math.max.apply(null, [1].concat(members.map(function (m) {{ return m.damage || 0; }})));
          var maxHeal = Math.max.apply(null, [1].concat(members.map(function (m) {{ return m.healing || 0; }})));
          $("party-list").innerHTML = members.map(function (m) {{
            var dmg = m.damage || 0;
            var heal = m.healing || 0;
            var dmgPct = dmg > 0 ? Math.max(8, Math.round((dmg / maxDmg) * 100)) : 0;
            var healPct = heal > 0 ? Math.max(8, Math.round((heal / maxHeal) * 100)) : 0;
            var lChips = (m.looted_items || []).slice(0, 8).map(function (li) {{
              var nm = LANG === "es" ? (li.name_es || li.item_id) : (li.name_en || li.item_id);
              return '<span class="chip">' + esc(nm) + ' ×' + (li.quantity || 1) + '</span>';
            }}).join("");
            return '<div class="player-card">' +
              '<div class="player-head"><span class="player-name">' + esc(m.player_name) + '</span>' +
              '<span class="muted num">' + ((m.looted_items || []).length) + ' loot</span></div>' +
              '<div class="meters">' +
                (dmg > 0 ? '<div class="meter-row"><span class="meter-lbl num" style="color:var(--red)">' + T.dmg + ' ' + fmtCompact(dmg) + '</span><div class="meter-track"><div class="bar-fill" style="width:' + dmgPct + '%;background:linear-gradient(90deg,#f59e0b,#f87171)"></div></div></div>' : '') +
                (heal > 0 ? '<div class="meter-row"><span class="meter-lbl num" style="color:var(--green)">' + T.heal + ' ' + fmtCompact(heal) + '</span><div class="meter-track"><div class="bar-fill" style="width:' + healPct + '%;background:linear-gradient(90deg,#10b981,#2dd4bf)"></div></div></div>' : '') +
              '</div>' +
              (lChips ? '<div class="loot-chips">' + lChips + '</div>' : '') +
              '</div>';
          }}).join("");
        }}
      }}

      setInterval(renderTimer, 1000);

      function connectSse() {{
        var es = new EventSource("/events?t=" + encodeURIComponent(TOKEN));
        es.onmessage = function (ev) {{
          try {{ render(JSON.parse(ev.data)); }} catch (_) {{}}
        }};
        es.onerror = function () {{
          es.close();
          setTimeout(connectSse, 2500);
        }};
      }}

      fetch("/api/snapshot?t=" + encodeURIComponent(TOKEN))
        .then(function (r) {{ return r.ok ? r.json() : null; }})
        .then(function (data) {{ if (data) render(data); }})
        .catch(function () {{}});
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

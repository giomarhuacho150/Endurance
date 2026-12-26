use crate::core::i18n::Language;

/// Builds the self-contained, strictly read-only, responsive dark OLED mobile companion HTML page.
/// Uses zero external scripts/fonts so it works offline on any local Wi-Fi network.
pub fn render_mobile_html(token: &str, language: Language) -> String {
    let safe_token = escape_js_string(token);
    let lang_code = match language {
        Language::Es => "es",
        Language::En => "en",
    };

    format!(
        r##"<!DOCTYPE html>
<html lang="{lang_code}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#050506" />
  <title>Pandora · Pantalla en vivo</title>
  <style>
    :root {{
      --bg: #050506;
      --surface: rgba(16, 16, 20, 0.88);
      --surface-2: rgba(24, 24, 30, 0.85);
      --border: rgba(255, 255, 255, 0.09);
      --text: #fafafa;
      --muted: #98989f;
      --dim: #71717a;
      --gold: #e2b866;
      --green: #34d399;
      --sky: #38bdf8;
      --purple: #c084fc;
      --red: #f87171;
    }}
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background:
        radial-gradient(ellipse 90% 45% at 50% 0%, rgba(226, 184, 102, 0.08), transparent 65%),
        var(--bg);
      color: var(--text);
      min-height: 100dvh;
      padding: 14px 14px 28px;
      -webkit-font-smoothing: antialiased;
    }}
    .wrap {{ max-width: 560px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }}
    .hdr {{
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; border-radius: 16px;
      background: var(--surface); border: 1px solid var(--border);
    }}
    .brand {{ display: flex; flex-direction: column; gap: 2px; min-width: 0; }}
    .brand-title {{ font-size: 17px; font-weight: 700; letter-spacing: -0.02em; }}
    .brand-sub {{ font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .pill {{
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 10px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
      border: 1px solid var(--border); background: rgba(255,255,255,0.04); color: var(--muted);
      white-space: nowrap;
    }}
    .pill.live {{ border-color: rgba(52,211,153,0.35); background: rgba(52,211,153,0.12); color: var(--green); }}
    .pill.warn {{ border-color: rgba(248,113,113,0.35); background: rgba(248,113,113,0.12); color: var(--red); }}
    .dot {{ width: 7px; height: 7px; border-radius: 999px; background: var(--gold); }}
    .pill.live .dot {{ background: var(--green); box-shadow: 0 0 8px var(--green); }}
    .pill.warn .dot {{ background: var(--red); }}

    .tabs {{
      display: grid; grid-template-columns: 1fr 1fr; gap: 6px;
      padding: 4px; border-radius: 14px;
      background: var(--surface); border: 1px solid var(--border);
    }}
    .tab-btn {{
      border: 0; background: transparent; color: var(--muted);
      padding: 9px 10px; border-radius: 10px; font-size: 13px; font-weight: 600;
      cursor: pointer; transition: background 0.15s, color 0.15s;
    }}
    .tab-btn.active {{ background: #fafafa; color: #08080a; }}

    .card {{
      background: var(--surface); border: 1px solid var(--border);
      border-top-color: rgba(255,255,255,0.13);
      border-radius: 16px; overflow: hidden;
    }}
    .card-hd {{
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 12px 14px; border-bottom: 1px solid rgba(255,255,255,0.06);
      font-size: 13px; font-weight: 600;
    }}
    .muted {{ color: var(--muted); font-size: 12px; font-weight: 500; }}
    .num {{ font-variant-numeric: tabular-nums; }}

    .kpi-grid {{
      display: grid; grid-template-columns: repeat(3, 1fr);
    }}
    .kpi {{
      padding: 13px 12px; border-right: 1px solid rgba(255,255,255,0.06);
    }}
    .kpi:last-child {{ border-right: 0; }}
    .kpi-lbl {{ font-size: 11px; color: var(--muted); }}
    .kpi-val {{ font-size: 20px; font-weight: 700; margin-top: 4px; letter-spacing: -0.02em; }}
    .kpi-sub {{ font-size: 11px; color: var(--gold); margin-top: 2px; font-weight: 600; }}
    .gold {{ color: var(--gold); }}
    .green {{ color: var(--green); }}

    .chest-grid {{ display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; padding: 12px 14px; }}
    .chest-item {{
      padding: 10px 12px; border-radius: 12px;
      background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06);
      display: flex; flex-direction: column; gap: 6px;
    }}
    .chest-top {{ display: flex; justify-content: space-between; align-items: baseline; }}
    .bar {{ height: 4px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }}
    .bar-fill {{ height: 100%; border-radius: 999px; transition: width 0.35s ease; }}

    .bags-grid {{
      display: grid; grid-template-columns: repeat(5, 1fr);
      border-top: 1px solid rgba(255,255,255,0.06);
    }}
    .bag-cell {{
      padding: 10px 6px; text-align: center;
      border-right: 1px solid rgba(255,255,255,0.06);
    }}
    .bag-cell:last-child {{ border-right: 0; }}
    .bag-lbl {{ font-size: 10.5px; color: var(--muted); }}
    .bag-val {{ font-size: 16px; font-weight: 700; margin-top: 3px; }}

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
    .meter-lbl {{ width: 58px; font-weight: 600; }}
    .meter-track {{ flex: 1; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.07); overflow: hidden; }}
    .loot-chips {{ display: flex; flex-wrap: wrap; gap: 6px; }}
    .chip {{
      font-size: 11.5px; padding: 4px 8px; border-radius: 8px;
      background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
    }}
    .empty {{ padding: 18px 14px; text-align: center; font-size: 12.5px; color: var(--muted); }}
    .foot {{
      text-align: center; font-size: 11px; color: var(--dim); padding-top: 4px;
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
      <button id="tab-session" class="tab-btn active" type="button"></button>
      <button id="tab-combat" class="tab-btn" type="button"></button>
    </div>

    <section id="view-session" class="wrap" style="gap:12px;">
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

    <section id="view-combat" class="wrap hidden" style="gap:12px;">
      <div class="card">
        <div class="card-hd">
          <span id="lbl-party"></span>
          <span id="val-party-cnt" class="muted num">0</span>
        </div>
        <div id="party-list" class="list"></div>
      </div>
    </section>

    <footer id="foot-note" class="foot"></footer>
  </div>

  <script>
    (function () {{
      var TOKEN = "{safe_token}";
      var LANG = "{lang_code}";
      var T = LANG === "es" ? {{
        tabSession: "Sesión en vivo",
        tabCombat: "CombatLoot",
        connected: "Conectado a Albion",
        waiting: "Esperando a Albion",
        permNeeded: "Permiso necesario",
        disabled: "En pausa",
        timer: "Tiempo",
        dungeons: "Mazmorras",
        silver: "Plata est.",
        chests: "Cofres abiertos",
        bags: "Bolsas",
        bagItems: "Objetos",
        runes: "Runas",
        souls: "Almas",
        relics: "Reliquias",
        pickups: "Recogido recientemente",
        noPickups: "Todavía no hay objetos recogidos en esta sesión.",
        party: "Grupo y combate en vivo",
        noParty: "Esperando actividad de combate o grupo. Si ya estabas en grupo, cambia de mapa para sincronizar.",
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
        footer: "Solo lectura en tu Wi-Fi local · Pandora"
      }} : {{
        tabSession: "Live session",
        tabCombat: "CombatLoot",
        connected: "Connected to Albion",
        waiting: "Waiting for Albion",
        permNeeded: "Permission needed",
        disabled: "Paused",
        timer: "Timer",
        dungeons: "Dungeons",
        silver: "Est. silver",
        chests: "Chests opened",
        bags: "Bags",
        bagItems: "Items",
        runes: "Runes",
        souls: "Souls",
        relics: "Relics",
        pickups: "Recent pickups",
        noPickups: "No items picked up yet in this session.",
        party: "Live party & combat",
        noParty: "Waiting for party or combat activity. If already in a party, change zones to sync.",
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
        footer: "Read-only on your local Wi-Fi · Pandora"
      }};

      function $(id) {{ return document.getElementById(id); }}
      $("tab-session").textContent = T.tabSession;
      $("tab-combat").textContent = T.tabCombat;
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
      $("foot-note").textContent = T.footer;

      $("tab-session").addEventListener("click", function () {{
        $("tab-session").classList.add("active");
        $("tab-combat").classList.remove("active");
        $("view-session").classList.remove("hidden");
        $("view-combat").classList.add("hidden");
      }});
      $("tab-combat").addEventListener("click", function () {{
        $("tab-combat").classList.add("active");
        $("tab-session").classList.remove("active");
        $("view-combat").classList.remove("hidden");
        $("view-session").classList.add("hidden");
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
      }}

      function render(snap) {{
        latestSnap = snap;
        syncBaseClientMs = Date.now();
        var s = snap.session || {{}};
        var c = snap.combat_loot || {{}};
        var st = snap.listener_status || {{}};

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
        renderTimer();

        var chests = s.chests || {{ green: 0, blue: 0, purple: 0, gold: 0 }};
        var totalChests = (chests.green || 0) + (chests.blue || 0) + (chests.purple || 0) + (chests.gold || 0);
        $("val-chests-total").textContent = String(totalChests);
        var rarities = [
          {{ k: "green", lbl: T.green, col: "#34d399" }},
          {{ k: "blue", lbl: T.blue, col: "#38bdf8" }},
          {{ k: "purple", lbl: T.purple, col: "#c084fc" }},
          {{ k: "gold", lbl: T.gold, col: "#e2b866" }}
        ];
        $("chests-grid").innerHTML = rarities.map(function (r) {{
          var cnt = chests[r.k] || 0;
          var pct = totalChests > 0 ? Math.round((cnt / totalChests) * 100) : 0;
          return '<div class="chest-item">' +
            '<div class="chest-top"><span style="font-size:12px;font-weight:600;color:' + r.col + '">' + r.lbl + '</span>' +
            '<span class="num" style="font-size:16px;font-weight:700">' + cnt + '</span></div>' +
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
        if (!items.length) {{
          $("pickups-list").innerHTML = '<div class="empty">' + esc(T.noPickups) + '</div>';
        }} else {{
          $("pickups-list").innerHTML = items.map(function (it) {{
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
            var lootHtml = (m.looted_items || []).slice(0, 8).map(function (li) {{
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
              (lootHtml ? '<div class="loot-chips">' + lootHtml + '</div>' : '') +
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

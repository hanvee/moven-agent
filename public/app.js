/*
 * Moven dashboard. Vanilla JS, no dependencies.
 *
 * HOW LIVE DATA HOOKS IN
 * ----------------------
 * 1. The server exposes GET /api/state (change STATE_URL if you use another path).
 * 2. It returns JSON in the shape documented under "State shape" below.
 * 3. loadState() fetches it every 15 seconds and passes it to render(state).
 * 4. DEMO_FALLBACK is off. The page only renders live data from the server.
 *
 *   ?all=1         expand the table to all rows
 *
 * State shape (all amounts are plain numbers in HBAR, times are ISO 8601 UTC):
 * {
 *   generatedAt: "2026-12-05T05:41:07Z",
 *   network: "testnet",
 *   operator: { account: "0.0.5284193", hashscanUrl: "https://hashscan.io/testnet/account/0.0.5284193" },
 *   topic:    { id: "0.0.5284221",      hashscanUrl: "https://hashscan.io/testnet/topic/0.0.5284221" },
 *   status: "active" | "paused",
 *   pausedReason: string | null,
 *   balance: 487.2227,
 *   reserve: 50,
 *   price: { current: 10, base: 10, underReserve: 15 },   // current is 15 when balance < reserve
 *   totals: {                                              // certified (non-incomplete) probes only
 *     income, costs, net,                                  // net = income - costs
 *     probes, pass, fail,                                  // pass + fail = probes, income = probes x price
 *     incomplete                                           // count of incomplete rows, excluded from the rest
 *   },
 *   certificates: [                                        // newest first
 *     {
 *       seq: 39,                                           // HCS sequence number
 *       time: "2026-12-05T05:41:03Z",                      // consensus time, ISO UTC
 *       consensusTimestamp: "1796449263.988134464",
 *       targetUrl: "https://agent.mosaic.dev/api",         // untrusted text, shown as text and never as a link
 *       verdict: "pass" | "fail",
 *       incomplete: false,                                 // true: income or cost record missing
 *       income: 10 | null,                                 // null renders "Not recorded"
 *       cost: 0.0777 | null,
 *       hashscanUrl: "https://hashscan.io/testnet/transaction/1796449263.988134464"
 *     }
 *   ]
 * }
 */

(function () {
  "use strict";

  var STATE_URL = "/api/state";
  var REFRESH_SECONDS = 15;
  var DEMO_FALLBACK = false;
  var ROWS_DESKTOP = 20;
  var ROWS_MOBILE = 10;
  var mobileMq = window.matchMedia("(max-width: 760px)");
  function rowsCollapsed() { return mobileMq.matches ? ROWS_MOBILE : ROWS_DESKTOP; }

  var lastOk = null;      // Date of last successful load
  var nextAt = 0;         // ms timestamp of the next refresh
  var failed = false;
  var showAll = new URLSearchParams(location.search).get("all") === "1"; // ?all=1 expands the table (also handy for review)
  var current = null;     // last rendered state

  var $ = function (id) { return document.getElementById(id); };

  /* ---------- formatting ---------- */
  function fmt(n, d) {
    return Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function pct(part, whole) {
    return whole > 0 ? (part / whole * 100).toFixed(1) + "%" : "0.0%";
  }
  var localFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  var utcFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  function tzName() {
    var parts = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(new Date());
    for (var i = 0; i < parts.length; i++) if (parts[i].type === "timeZoneName") return parts[i].value;
    return "local";
  }
  function safeHashscan(url) {
    return typeof url === "string" && url.indexOf("https://hashscan.io/") === 0 ? url : null;
  }

  /* ---------- small DOM helpers (textContent only, never innerHTML with data) ---------- */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(id, cls) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", cls || "ico");
    svg.setAttribute("aria-hidden", "true");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }

  /* ---------- render(state): the only place the DOM is written ---------- */
  function render(state) {
    current = state;
    var t = state.totals;
    var surge = state.price.current > state.price.base;
    var low = state.balance < state.reserve;
    var paused = state.status === "paused";

    // Masthead
    $("operator-id").textContent = state.operator.account;
    var opUrl = safeHashscan(state.operator.hashscanUrl);
    if (opUrl) $("operator-link").href = opUrl;
    $("topic-id").textContent = state.topic.id;
    var tpUrl = safeHashscan(state.topic.hashscanUrl);
    if (tpUrl) $("topic-link").href = tpUrl;

    // Pay panel
    $("pay-price").textContent = state.price.current + " HBAR";
    $("pay-note").textContent = surge
      ? "Price is " + state.price.underReserve + " HBAR while the balance is under the " + state.reserve + " HBAR reserve. It returns to " + state.price.base + " HBAR above it."
      : "Price is " + state.price.base + " HBAR while the balance is at or above the " + state.reserve + " HBAR reserve, and " + state.price.underReserve + " HBAR below it.";
    document.querySelector(".pay").classList.toggle("is-surge", surge);

    // Ledger statement
    var feeIn = t.feeIn != null ? t.feeIn : t.income;
    var payouts = t.payouts != null ? t.payouts : t.costs;
    var aiCost = t.aiCost != null ? t.aiCost : 0;
    var kept = t.kept != null ? t.kept : t.net;
    $("income").textContent = fmt(feeIn, 4);
    $("costs").textContent = fmt(payouts, 4);
    $("ai-cost").textContent = fmt(aiCost, 4);
    var netStr = fmt(Math.abs(kept), 4);
    var dot = netStr.indexOf(".");
    $("net-int").textContent = (kept < 0 ? "\u2212" : "") + netStr.slice(0, dot);
    $("net-dec").textContent = netStr.slice(dot);
    $("net-wrap").classList.toggle("is-negative", kept < 0);
    $("income-how").textContent = t.probes + " certified probes";
    $("costs-how").textContent = t.probes > 0 ? fmt(payouts / t.probes, 4) + " HBAR per probe on average" : "No probes yet";
    $("ai-how").textContent = aiCost === 0 ? "Gemini free tier, no HBAR charged" : "Set by AI_COST_HBAR";
    $("net-how").textContent = feeIn > 0 ? pct(kept, feeIn) + " of fee in kept" : "No fee in yet";
    $("ledger-note").textContent = t.incomplete + (t.incomplete === 1 ? " incomplete row is" : " incomplete rows are") + " excluded.";

    // Balance + gauge (scale is the larger of the balance and 2x reserve; the tick marks the reserve)
    $("balance").textContent = fmt(state.balance, 4);
    var scale = Math.max(state.balance, state.reserve * 2);
    $("gauge-fill").style.width = Math.max(0, state.balance / scale * 100) + "%";
    $("gauge-tick").style.left = (state.reserve / scale * 100) + "%";
    $("gauge-label").textContent = "Reserve " + state.reserve;
    $("cell-balance").classList.toggle("is-low", low);
    $("balance-note").textContent = low
      ? fmt(state.reserve - state.balance, 4) + " HBAR under the " + state.reserve + " HBAR reserve."
      : fmt(state.balance - state.reserve, 4) + " HBAR above the " + state.reserve + " HBAR reserve.";

    // Price
    $("price").textContent = state.price.current;
    $("cell-price").classList.toggle("is-surge", surge);
    $("price-note").textContent = surge
      ? "Per probe. Raised from " + state.price.base + " HBAR because the balance is under the reserve."
      : "Per probe. Rises to " + state.price.underReserve + " HBAR under the " + state.reserve + " HBAR reserve.";

    // State
    $("cell-state").classList.toggle("is-paused", paused);
    $("state-text").textContent = paused ? "Paused" : "Active";
    $("state-icon").setAttribute("href", paused ? "#i-pause" : "#i-check");
    $("state-note").textContent = paused ? (state.pausedReason || "Not accepting probes.") : "Accepting paid probes.";

    // Results
    $("probes").textContent = t.probes;
    $("pass").textContent = t.pass;
    $("fail").textContent = t.fail;
    $("incomplete").textContent = t.incomplete;
    $("pass-rate").textContent = pct(t.pass, t.probes) + " of probes.";
    $("fail-rate").textContent = pct(t.fail, t.probes) + " of probes.";

    renderTable(state);
  }

  function renderTable(state) {
    var rows = state.certificates;
    var visible = showAll ? rows : rows.slice(0, rowsCollapsed());
    var tz = tzName();
    $("tz-label").textContent = "Local (" + tz + ") and UTC";
    $("certs-sub").textContent = (showAll || rows.length <= rowsCollapsed() ? "All " + rows.length : "Latest " + visible.length + " of " + rows.length) + ". Each one links to its message on the HCS topic.";

    var tb = $("cert-rows");
    tb.textContent = "";
    visible.forEach(function (c) {
      var d = new Date(c.time);
      var tr = el("tr", c.incomplete ? "is-incomplete" : "");

      var tdTime = el("td", "c-time");
      var time = el("time");
      time.setAttribute("datetime", c.time);
      time.title = c.time + " (consensus " + c.consensusTimestamp + ")";
      time.appendChild(el("span", "t-local", localFmt.format(d)));
      time.appendChild(el("span", "t-utc", utcFmt.format(d) + " UTC"));
      tdTime.appendChild(time);

      var tdTarget = el("td", "c-target");
      var url = el("span", "url", c.targetUrl);
      url.title = c.targetUrl;
      tdTarget.appendChild(url);

      var tdV = el("td", "c-verdict");
      var wrap = el("div", "verdict-cell");
      var pass = c.verdict === "pass";
      var pill = el("span", "pill " + (pass ? "pill--pass" : "pill--fail"));
      pill.appendChild(icon(pass ? "i-check" : "i-x"));
      pill.appendChild(document.createTextNode(pass ? "Pass" : "Fail"));
      wrap.appendChild(pill);
      if (c.incomplete) wrap.appendChild(el("span", "tag tag--incomplete", "Incomplete"));
      tdV.appendChild(wrap);

      var tdTrust = el("td", "c-num c-trust num");
      tdTrust.setAttribute("data-label", "Trust");
      if (c.trustScore == null) {
        tdTrust.className += " num--missing";
        tdTrust.textContent = "Not scored";
      } else {
        tdTrust.textContent = String(c.trustScore) + " / 10";
      }
      var tdIn = money(c.feeIn != null ? c.feeIn : c.income, "c-num c-income", "Fee in");
      var tdCost = money(c.payout != null ? c.payout : c.cost, "c-num c-cost", "Payout");

      var tdLink = el("td", "c-link");
      var href = safeHashscan(c.hashscanUrl);
      if (href) {
        var a = el("a", "link hcs");
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener";
        a.appendChild(document.createTextNode("Message #" + c.seq));
        a.appendChild(icon("i-ext"));
        var sr = el("span", "sr", ", opens HashScan");
        a.appendChild(sr);
        tdLink.appendChild(a);
      }

      tr.appendChild(tdTime); tr.appendChild(tdTarget); tr.appendChild(tdV);
      tr.appendChild(tdTrust); tr.appendChild(tdIn); tr.appendChild(tdCost); tr.appendChild(tdLink);
      tb.appendChild(tr);
    });

    var btn = $("toggle-all");
    btn.hidden = rows.length <= rowsCollapsed();
    btn.textContent = showAll ? "Show latest " + rowsCollapsed() : "Show all " + rows.length;
    btn.setAttribute("aria-expanded", String(showAll));
  }

  function money(v, cls, label) {
    var td = el("td", cls + " num");
    td.setAttribute("data-label", label);
    if (v == null) {
      td.className += " num--missing";
      td.textContent = "Not recorded";
    } else {
      td.textContent = fmt(v, 4);
    }
    return td;
  }

  /* ---------- data loading ---------- */
  function demoState() {
    var s = JSON.parse(JSON.stringify(window.MOVEN_DEMO_STATE));
    var q = new URLSearchParams(location.search).get("demo");
    if (q === "low") {
      s.balance = 38.6412;
      s.price.current = s.price.underReserve;
    } else if (q === "paused") {
      s.status = "paused";
      s.pausedReason = "Paused by the operator. Payments resume when it is switched back on.";
    }
    s.generatedAt = new Date().toISOString();
    return s;
  }

  function loadState() {
    return fetch(STATE_URL, { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .catch(function (err) {
        if (DEMO_FALLBACK && window.MOVEN_DEMO_STATE) return demoState();
        throw err;
      });
  }

  function refresh() {
    nextAt = Date.now() + REFRESH_SECONDS * 1000; // restart the countdown even if this attempt fails
    return loadState().then(function (s) {
      failed = false;
      lastOk = new Date();
      render(s);
    }).catch(function () {
      failed = true; // keep showing the last good data
    }).then(tick);
  }

  /* ---------- refresh indicator ---------- */
  function tick() {
    var now = Date.now();
    var left = Math.max(0, Math.ceil((nextAt - now) / 1000));
    var box = $("refresh");
    var text;
    if (failed) {
      text = "Update failed, showing older data. Retrying in " + left + "s.";
    } else if (lastOk) {
      var ago = Math.max(0, Math.floor((now - lastOk.getTime()) / 1000));
      text = "Updated " + (ago === 0 ? "just now" : ago + "s ago") + ". Next refresh in " + left + "s.";
    } else {
      text = "Loading.";
    }
    box.classList.toggle("is-error", failed);
    $("refresh-text").textContent = text;
    var elapsed = REFRESH_SECONDS * 1000 - (nextAt - now);
    $("progress-bar").style.transform = "scaleX(" + Math.max(0, Math.min(1, elapsed / (REFRESH_SECONDS * 1000))) + ")";
  }

  $("toggle-all").addEventListener("click", function () {
    showAll = !showAll;
    if (current) renderTable(current);
  });
  $("refresh-now").addEventListener("click", refresh);
  mobileMq.addEventListener("change", function () { if (current) renderTable(current); });

  refresh();
  setInterval(function () { if (Date.now() >= nextAt) refresh(); else tick(); }, 250);
})();

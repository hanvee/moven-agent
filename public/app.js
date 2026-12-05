/*
 * Moven dashboard v2. Vanilla JS, no dependencies.
 *
 * HOW LIVE DATA HOOKS IN
 * ----------------------
 * 1. The server exposes GET /api/state (change STATE_URL if you use another path).
 * 2. It returns JSON in the shape documented under "State shape" below.
 * 3. refresh() fetches it every 15 seconds and passes it to render(state).
 *    render() is the only function that writes the page.
 * 4. If a refresh fails, the last good data stays on screen.
 *
 * Preview helpers (they change only what the page shows, not the server):
 *   ?demo=low      pretend the balance is under the reserve, so the price is raised
 *   ?demo=paused   pretend Moven is paused
 *   ?all=1         expand the certificates table
 *
 * State shape (amounts are plain numbers in HBAR, times are ISO 8601 UTC):
 * {
 *   generatedAt: "2026-12-05T05:41:07Z",     // server time, ends the chart window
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
 *     incomplete                                           // number of incomplete rows, excluded from the rest
 *   },
 *   certificates: [                                        // newest first. Include at least the last 72 hours.
 *     {
 *       seq: 39,                                           // HCS sequence number
 *       time: "2026-12-05T05:41:03Z",                      // consensus time, ISO UTC
 *       consensusTimestamp: "1796449263.988134464",
 *       targetUrl: "https://agent.mosaic.dev/api",         // untrusted text: always shown as text, never as a link
 *       verdict: "pass" | "fail",
 *       incomplete: false,                                 // true: income or cost record missing
 *       income: 10 | null,                                 // null renders "Not recorded"
 *       cost: 0.0777 | null,
 *       trustScore: 7.3 | null,                            // number out of 10, one decimal; null on incomplete rows, renders "Not scored"
 *       summary: string | null,                            // short report text
 *       checks: [{ id, score, reason, latencyMs }] | null, // four quality checks; latencyMs is set for speed when the reason includes ms
 *       fixes: string[] | null,
 *       paymentInUrl: string | null,                       // HashScan link for the fee-in payment
 *       payoutUrl: string | null,                          // HashScan link for the payout
 *       hashscanUrl: "https://hashscan.io/testnet/transaction/1796449263.988134464"
 *     }
 *   ],
 *   incomeBuckets: [ { start: "2026-12-05T03:00:00Z", income: 20 } ]   // OPTIONAL, see below
 * }
 *
 * CHART: income per 3 hours (UTC aligned), last 72 hours = 24 bars.
 * By default the bars are derived in the browser from state.certificates: every
 * non-incomplete row with a non-null income is added to the bucket that holds its
 * time. The window ends at the 3 hour boundary after generatedAt. If the server
 * would rather send pre-computed bars (for example because it returns fewer
 * than 72 hours of certificates), it can send incomeBuckets: 24 entries, oldest
 * first, each with a UTC start time on a 3 hour boundary and an income number.
 * Bars from certificates outside the window are not drawn, so the bars add up to
 * the Income total only while all certified rows are younger than 72 hours.
 *
 * TICKER: the 8 newest non-incomplete certificates, derived from state.certificates.
 * After the verdict it shows the trust score as "7.3/10" (omitted if null).
 *
 * TRUST SCORE
 * A number out of 10 with one decimal, or null (renders "Not scored").
 * Bands: 8.0 and above is strong (--pass #43CC85), 5.0 to 7.9 is mid (--amber #F2A93B),
 * under 5 is weak (--fail #FF7468). The number, the /10 label and the 10-segment
 * meter all carry the value, so colour is never the only signal.
 * Localhost target URLs are shown like any other URL, with no special styling.
 */

(function () {
  "use strict";

  var STATE_URL = "/api/state";
  var REFRESH_SECONDS = 15;
  var ROWS_DESKTOP = 20;
  var ROWS_MOBILE = 10;
  var BUCKET_HOURS = 3;
  var BUCKET_COUNT = 24;
  var TICKER_ITEMS = 8;

  var mobileMq = window.matchMedia("(max-width: 700px)");
  var lastOk = null;
  var nextAt = 0;
  var failed = false;
  var showAll = new URLSearchParams(location.search).get("all") === "1";
  var current = null;
  var tickerKey = "";

  var $ = function (id) { return document.getElementById(id); };
  var SVGNS = "http://www.w3.org/2000/svg";

  /* ---------- formatting ---------- */
  function fmt(n, d) { return Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function pct(part, whole) { return whole > 0 ? (part / whole * 100).toFixed(1) + "%" : "0.0%"; }
  var localFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  var utcFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  var utcDay = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
  var utcHM = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  function tzName() {
    var parts = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(new Date());
    for (var i = 0; i < parts.length; i++) if (parts[i].type === "timeZoneName") return parts[i].value;
    return "local";
  }
  function safeHashscan(url) { return typeof url === "string" && url.indexOf("https://hashscan.io/") === 0 ? url : null; }
  function hostOf(url) { return String(url).replace(/^https?:\/\//, "").split(/[\/?#]/)[0]; }

  /* ---------- DOM helpers (textContent only, never innerHTML with data) ---------- */
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function icon(id, cls) {
    var svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("class", cls || "ico"); svg.setAttribute("aria-hidden", "true");
    var use = document.createElementNS(SVGNS, "use"); use.setAttribute("href", "#" + id);
    svg.appendChild(use); return svg;
  }
  function svgEl(tag, attrs) { var e = document.createElementNS(SVGNS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  function rowsCollapsed() { return mobileMq.matches ? ROWS_MOBILE : ROWS_DESKTOP; }

  /* ---------- render(state): the only place the DOM is written ---------- */
  function render(state) {
    current = state;
    var t = state.totals;
    var surge = state.price.current > state.price.base;
    var low = state.balance < state.reserve;
    var paused = state.status === "paused";
    var root = document.documentElement;
    root.classList.toggle("is-paused", paused);
    root.classList.toggle("is-low", low);

    // Masthead
    $("operator-id").textContent = state.operator.account;
    var opUrl = safeHashscan(state.operator.hashscanUrl); if (opUrl) $("operator-link").href = opUrl;
    $("topic-id").textContent = state.topic.id;
    var tpUrl = safeHashscan(state.topic.hashscanUrl); if (tpUrl) $("topic-link").href = tpUrl;
    $("network").textContent = state.network || "testnet";
    $("state-text").textContent = paused ? "Paused" : "Active";
    $("state-icon").setAttribute("href", paused ? "#i-pause" : "#i-check");

    // Notice bar
    var msgs = [];
    if (paused) msgs.push(["Paused.", " " + (state.pausedReason || "Moven is not accepting probes right now.")]);
    if (low) msgs.push(["Under reserve.", " The balance is below the " + state.reserve + " HBAR reserve, so the price is " + state.price.underReserve + " HBAR per probe until it recovers."]);
    var notice = $("notice"), nt = $("notice-text");
    notice.hidden = msgs.length === 0;
    nt.textContent = "";
    msgs.forEach(function (m, i) {
      if (i) nt.appendChild(document.createTextNode(" "));
      nt.appendChild(el("b", null, m[0])); nt.appendChild(document.createTextNode(m[1]));
    });
    $("notice-icon").setAttribute("href", paused ? "#i-pause" : "#i-alert");

    // Hero
    var netStr = fmt(Math.abs(t.net), 4), dot = netStr.indexOf(".");
    $("net-int").textContent = (t.net < 0 ? "\u2212" : "") + netStr.slice(0, dot);
    $("net-dec").textContent = netStr.slice(dot);
    $("net-sub").textContent = "Certified probes only. " + t.incomplete + (t.incomplete === 1 ? " incomplete row" : " incomplete rows") + " excluded.";
    $("income").textContent = fmt(t.income, 4);
    $("costs").textContent = fmt(t.costs, 4);
    $("net").textContent = (t.net < 0 ? "\u2212" : "") + netStr;
    $("income-how").textContent = t.probes + " x " + state.price.base + " HBAR";
    $("costs-how").textContent = t.probes > 0 ? fmt(t.costs / t.probes, 4) + " per probe" : "No probes yet";
    $("net-how").textContent = t.income > 0 ? pct(t.net, t.income) + " margin" : "No income yet";

    // Pay panel
    $("pay-line").textContent = "pay " + state.price.current + " HBAR over x402, then retry";
    $("price").textContent = state.price.current;
    $("pay").classList.toggle("is-surge", surge);
    $("price-note").textContent = paused
      ? "Paused. Probes are not accepted right now."
      : surge
        ? "Raised from " + state.price.base + " HBAR because the balance is under the " + state.reserve + " HBAR reserve."
        : state.price.base + " HBAR at or above the " + state.reserve + " HBAR reserve, " + state.price.underReserve + " HBAR below it.";

    // Treasury
    var scale = Math.max(state.balance, state.reserve * 2);
    var tickPct = state.reserve / scale * 100;
    $("gauge-fill").style.width = Math.max(0, state.balance / scale * 100) + "%";
    $("gauge-tick").style.left = tickPct + "%";
    $("gauge").style.setProperty("--tick-left", tickPct + "%");
    $("gauge").parentNode.querySelector(".gauge__scale").style.setProperty("--tick-left", tickPct + "%");
    $("gauge").setAttribute("aria-label", "Balance " + fmt(state.balance, 4) + " HBAR, reserve " + state.reserve + " HBAR");
    $("gauge-reserve").textContent = "Reserve " + state.reserve;
    $("treasury").classList.toggle("is-low", low);
    $("tre-chip").hidden = !low;
    $("balance").textContent = fmt(state.balance, 4);
    $("reserve").textContent = state.reserve;
    $("headroom-label").textContent = low ? "Short by" : "Headroom";
    $("headroom").textContent = fmt(Math.abs(state.balance - state.reserve), 4);
    $("surge-price").textContent = "price " + state.price.underReserve + " HBAR";
    $("headroom").parentNode.classList.toggle("hl", low);

    // Stats
    $("probes").textContent = t.probes;
    $("pass").textContent = t.pass;
    $("fail").textContent = t.fail;
    $("incomplete").textContent = t.incomplete;
    $("pass-rate").textContent = pct(t.pass, t.probes) + " of probes";
    $("fail-rate").textContent = pct(t.fail, t.probes) + " of probes";

    renderChart(state);
    renderTicker(state);
    renderTable(state);
  }

  /* ---------- income chart ---------- */
  function buckets(state) {
    var step = BUCKET_HOURS * 3600e3;
    var end = Math.ceil(new Date(state.generatedAt).getTime() / step) * step;
    var start = end - BUCKET_COUNT * step;
    var out = [];
    for (var i = 0; i < BUCKET_COUNT; i++) out.push({ t: start + i * step, income: 0, n: 0 });
    if (state.incomeBuckets && state.incomeBuckets.length) {
      state.incomeBuckets.forEach(function (b) {
        var i = Math.round((new Date(b.start).getTime() - start) / step);
        if (out[i]) out[i].income = b.income;
      });
    } else {
      state.certificates.forEach(function (c) {
        if (c.incomplete || c.income == null) return;
        var i = Math.floor((new Date(c.time).getTime() - start) / step);
        if (out[i]) { out[i].income += c.income; out[i].n += 1; }
      });
    }
    return out;
  }

  function renderChart(state) {
    var host = $("chart");
    var W = host.clientWidth, H = host.clientHeight;
    if (!W || !H) return;
    var data = buckets(state), compact = W < 520;
    var maxV = 0; data.forEach(function (b) { if (b.income > maxV) maxV = b.income; });
    var step = [10, 20, 50, 100, 200, 500, 1000].filter(function (s) { return maxV / s <= 4; })[0] || 1000;
    var top = Math.max(step, Math.ceil(maxV / step) * step);
    var padL = 0, padB = 26, padT = 8;
    var plotH = H - padB - padT, y = function (v) { return padT + plotH - (v / top) * plotH; };
    var gap = compact ? 3 : 6, bw = (W - padL - 36) / data.length;

    var svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, role: "img" });
    var total = 0; data.forEach(function (b) { total += b.income; });
    svg.setAttribute("aria-label", "Income per 3 hours over the last 72 hours, " + fmt(total, 4) + " HBAR in total");

    for (var v = 0; v <= top; v += step) {
      svg.appendChild(svgEl("line", { x1: 0, x2: W, y1: y(v), y2: y(v), stroke: "#202227" }));
      if (v > 0) { var gl = svgEl("text", { x: W, y: y(v) - 5, "text-anchor": "end" }); gl.textContent = v; svg.appendChild(gl); }
    }
    data.forEach(function (b, i) {
      var x = padL + i * bw + gap / 2, w = Math.max(2, bw - gap);
      var zero = b.income <= 0;
      var r = svgEl("rect", { x: x, y: zero ? y(0) - 2 : y(b.income), width: w, height: zero ? 2 : y(0) - y(b.income), rx: 2, "class": zero ? "bar bar--zero" : "bar" });
      var tt = svgEl("title", {});
      tt.textContent = utcDay.format(b.t) + ", " + utcHM.format(b.t) + " to " + utcHM.format(b.t + BUCKET_HOURS * 3600e3) + " UTC: " + fmt(b.income, 4) + " HBAR" + (b.n ? " from " + b.n + (b.n === 1 ? " probe" : " probes") : "");
      r.appendChild(tt); svg.appendChild(r);
      var d = new Date(b.t);
      if (d.getUTCHours() === 0 || i === 0) {
        if (!(compact && i === 0 && d.getUTCHours() !== 0)) {
          var lt = svgEl("text", { x: x, y: H - 6 }); lt.textContent = utcDay.format(b.t); svg.appendChild(lt);
        }
      }
    });
    host.textContent = "";
    host.appendChild(svg);
  }

  /* ---------- ticker ---------- */
  function renderTicker(state) {
    var items = state.certificates.filter(function (c) { return !c.incomplete; }).slice(0, TICKER_ITEMS);
    var key = items.map(function (c) { return c.seq + ":" + normaliseTrust(c.trustScore); }).join(",");
    if (key === tickerKey) return;           // do not rebuild (and restart the animation) when nothing is new
    tickerKey = key;
    var ul = $("ticker"); ul.textContent = "";
    [false, true].forEach(function (dup) {     // second copy makes the marquee loop seamlessly
      items.forEach(function (c) {
        var li = el("li", "ticker__item" + (dup ? " ticker__dup" : ""));
        if (dup) li.setAttribute("aria-hidden", "true");
        var href = safeHashscan(c.hashscanUrl);
        var a = el("a"); if (href) { a.href = href; a.target = "_blank"; a.rel = "noopener"; }
        if (dup) a.tabIndex = -1;
        a.appendChild(el("span", "t-seq", "#" + c.seq));
        a.appendChild(el("span", "t-host", hostOf(c.targetUrl)));
        var pass = c.verdict === "pass";
        var v = el("span", "t-v " + (pass ? "pass" : "fail")); v.appendChild(icon(pass ? "i-check" : "i-x")); v.appendChild(document.createTextNode(pass ? "Pass" : "Fail"));
        a.appendChild(v);
        var score = normaliseTrust(c.trustScore);
        if (score != null) {
          a.appendChild(el("span", "t-score " + trustBand(score), score.toFixed(1) + "/10"));
        }
        a.appendChild(el("span", "t-amt", c.income == null ? "" : "+" + fmt(c.income, 4)));
        li.appendChild(a); ul.appendChild(li);
      });
    });
  }

  /* ---------- trust score ---------- */
  /* Scores are out of 10. If a value is clearly on a 0-100 scale, bring it to 0-10. */
  function normaliseTrust(score) {
    if (score == null || score === "") return null;
    var n = Number(score);
    if (!isFinite(n)) return null;
    if (n > 10 && n <= 100) n = n / 10;
    n = Math.max(0, Math.min(10, n));
    return Math.round(n * 10) / 10;
  }
  /* 8.0+ strong, 5.0 to 7.9 mid, under 5 weak. */
  function trustBand(score) {
    if (score >= 8) return "strong";
    if (score >= 5) return "mid";
    return "weak";
  }
  function trustLabel(band) { return band === "strong" ? "strong" : band === "mid" ? "mid" : "weak"; }
  function reportHref(seq) { return "/report/" + encodeURIComponent(String(seq)); }
  function trustCell(score, seq) {
    var td = el("td", "c-trust");
    td.setAttribute("data-label", "Trust");
    var n = normaliseTrust(score);
    var wrap;
    if (n == null) {
      wrap = el("a", "trust trust--na");
      wrap.textContent = "Not scored";
    } else {
      var band = trustBand(n);
      wrap = el("a", "trust trust--" + band);
      wrap.setAttribute("title", n.toFixed(1) + " out of 10, " + trustLabel(band) + ". Open the report.");
      wrap.appendChild(el("span", "sr", n.toFixed(1) + " out of 10, " + trustLabel(band) + ", open the report"));
      var val = el("span", "trust__value"); val.setAttribute("aria-hidden", "true");
      val.appendChild(el("span", "trust__num", n.toFixed(1)));
      val.appendChild(el("span", "trust__of", "/10"));
      wrap.appendChild(val);
      var meter = el("span", "trust__meter");
      meter.setAttribute("aria-hidden", "true");
      var filled = Math.max(0, Math.min(10, n));
      for (var i = 0; i < 10; i++) {
        var part = Math.max(0, Math.min(1, filled - i));
        var seg = el("i", "trust__seg" + (part >= 1 ? " is-full" : part > 0 ? " is-part" : ""));
        if (part > 0 && part < 1) seg.style.setProperty("--part", (part * 100) + "%");
        meter.appendChild(seg);
      }
      wrap.appendChild(meter);
    }
    wrap.href = reportHref(seq);
    td.appendChild(wrap);
    return td;
  }

  /* ---------- certificates table ---------- */
  function money(v, cls, label) {
    var td = el("td", cls + " num"); td.setAttribute("data-label", label);
    if (v == null) { td.className += " num--missing"; td.textContent = "Not recorded"; } else td.textContent = fmt(v, 4);
    return td;
  }
  function renderTable(state) {
    var rows = state.certificates, n = rowsCollapsed();
    var visible = showAll ? rows : rows.slice(0, n);
    $("tz-label").textContent = tzName() + " and UTC";
    $("certs-sub").textContent = (showAll || rows.length <= n ? "All " + rows.length : "Latest " + visible.length + " of " + rows.length) + ". Each row opens its report. The HCS column links to the certificate on HashScan.";
    var tb = $("cert-rows"); tb.textContent = "";
    visible.forEach(function (c) {
      var d = new Date(c.time);
      var tr = el("tr", c.incomplete ? "is-incomplete" : "");
      var tdTime = el("td", "c-time"); var time = el("time"); time.setAttribute("datetime", c.time);
      time.title = c.time + " (consensus " + c.consensusTimestamp + ")";
      time.appendChild(el("span", "tl", localFmt.format(d))); time.appendChild(el("span", "tu", utcFmt.format(d) + " UTC")); tdTime.appendChild(time);
      var tdUrl = el("td", "c-url"); var url = el("span", "url"); url.title = c.targetUrl;
      String(c.targetUrl).split(/(?<=[\/.])/).forEach(function (part) { url.appendChild(document.createTextNode(part)); url.appendChild(document.createElement("wbr")); }); // safe text, with soft break points
      tdUrl.appendChild(url);
      var tdV = el("td", "c-ver"); var wrap = el("div", "vcell"); var pass = c.verdict === "pass";
      var pill = el("span", "pill " + (pass ? "pill--pass" : "pill--fail")); pill.appendChild(icon(pass ? "i-check" : "i-x")); pill.appendChild(document.createTextNode(pass ? "Pass" : "Fail"));
      wrap.appendChild(pill); if (c.incomplete) wrap.appendChild(el("span", "tag", "Incomplete")); tdV.appendChild(wrap);
      var tdLink = el("td", "c-link");
      var links = el("div", "linkcol");
      var report = el("a", "report-link", "Report");
      report.href = reportHref(c.seq);
      links.appendChild(report);
      var href = safeHashscan(c.hashscanUrl);
      if (href) {
        var a = el("a", "hcs"); a.href = href; a.target = "_blank"; a.rel = "noopener";
        a.appendChild(document.createTextNode("#" + c.seq)); a.appendChild(icon("i-ext")); a.appendChild(el("span", "sr", ", opens HashScan on message " + c.seq));
        links.appendChild(a);
      }
      tdLink.appendChild(links);
      tr.appendChild(tdTime); tr.appendChild(tdUrl); tr.appendChild(tdV);
      tr.appendChild(trustCell(c.trustScore, c.seq));
      tr.appendChild(money(c.income, "c-num c-income", "Income")); tr.appendChild(money(c.cost, "c-num c-cost", "Cost")); tr.appendChild(tdLink);
      tb.appendChild(tr);
    });
    var btn = $("toggle-all"); btn.hidden = rows.length <= n;
    btn.textContent = showAll ? "Show latest " + n : "Show all " + rows.length;
    btn.setAttribute("aria-expanded", String(showAll));
  }

  /* ---------- data loading ---------- */
  function previewState(s) {
    var q = new URLSearchParams(location.search).get("demo");
    if (q === "low") { s.balance = Math.min(s.balance, s.reserve * 0.77); s.price.current = s.price.underReserve; }
    else if (q === "paused") { s.status = "paused"; s.pausedReason = "Preview of the paused state. Probes are not accepted right now."; }
    return s;
  }
  function loadState() {
    return fetch(STATE_URL, { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(previewState);
  }
  function refresh() {
    nextAt = Date.now() + REFRESH_SECONDS * 1000;
    return loadState().then(function (s) { failed = false; lastOk = new Date(); render(s); })
      .catch(function () { failed = true; })       // keep showing the last good data
      .then(tick);
  }

  /* ---------- refresh indicator ---------- */
  function tick() {
    var now = Date.now(), left = Math.max(0, Math.ceil((nextAt - now) / 1000)), text;
    if (failed) text = "Update failed, showing older data. Retrying in " + left + "s.";
    else if (lastOk) { var ago = Math.max(0, Math.floor((now - lastOk.getTime()) / 1000)); text = "Updated " + (ago === 0 ? "just now" : ago + "s ago") + ". Next refresh in " + left + "s."; }
    else text = "Loading.";
    $("refresh").classList.toggle("is-error", failed);
    $("refresh-text").textContent = text;
    var elapsed = REFRESH_SECONDS * 1000 - (nextAt - now);
    $("progress-bar").style.transform = "scaleX(" + Math.max(0, Math.min(1, elapsed / (REFRESH_SECONDS * 1000))) + ")";
  }

  $("toggle-all").addEventListener("click", function () { showAll = !showAll; if (current) renderTable(current); });
  $("refresh-now").addEventListener("click", refresh);
  mobileMq.addEventListener("change", function () { if (current) renderTable(current); });
  var rt; window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { if (current) renderChart(current); }, 120); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (current) renderChart(current); });

  refresh();
  setInterval(function () { if (Date.now() >= nextAt) refresh(); else tick(); }, 250);
})();

/*
 * Readable report for one Moven certificate.
 * Loads GET /api/state and shows /report/:seq or /report.html?seq=.
 * Target URLs are always shown as text, never as a link.
 */
(function () {
  "use strict";

  var STATE_URL = "/api/state";
  var CHECK_LABEL = {
    correctness: "Correctness",
    completeness: "Completeness",
    speed: "Speed",
    value: "Value"
  };

  var $ = function (id) { return document.getElementById(id); };
  var SVGNS = "http://www.w3.org/2000/svg";

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(id, cls) {
    var svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("class", cls || "ico");
    svg.setAttribute("aria-hidden", "true");
    var use = document.createElementNS(SVGNS, "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }
  function fmt(n, d) {
    return Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function safeHashscan(url) {
    return typeof url === "string" && url.indexOf("https://hashscan.io/") === 0 ? url : null;
  }
  function seqFromLocation() {
    var q = new URLSearchParams(location.search).get("seq");
    if (q && /^\d+$/.test(q)) return q;
    var m = location.pathname.match(/^\/report\/(\d+)\/?$/);
    return m ? m[1] : null;
  }
  function normaliseTrust(score) {
    if (score == null || score === "") return null;
    var n = Number(score);
    if (!isFinite(n)) return null;
    if (n > 10 && n <= 100) n = n / 10;
    n = Math.max(0, Math.min(10, n));
    return Math.round(n * 10) / 10;
  }
  function trustBand(score) {
    if (score >= 8) return "strong";
    if (score >= 5) return "mid";
    return "weak";
  }
  function utcStamp(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var fmtUtc = new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
    return fmtUtc.format(d) + " UTC";
  }
  function relativeFrom(iso) {
    var t = new Date(iso).getTime();
    if (!isFinite(t)) return "";
    var sec = Math.round((Date.now() - t) / 1000);
    if (sec < 45) return "just now";
    if (sec < 3600) {
      var m = Math.round(sec / 60);
      return m + (m === 1 ? " minute ago" : " minutes ago");
    }
    if (sec < 86400) {
      var h = Math.round(sec / 3600);
      return h + (h === 1 ? " hour ago" : " hours ago");
    }
    var d = Math.round(sec / 86400);
    if (d < 45) return d + (d === 1 ? " day ago" : " days ago");
    return "";
  }
  function moneyText(v) {
    return v == null ? null : fmt(v, 4) + " HBAR";
  }
  function extLink(href, label) {
    var a = el("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    a.appendChild(document.createTextNode(label));
    a.appendChild(icon("i-ext"));
    a.appendChild(el("span", "sr", ", opens HashScan"));
    return a;
  }
  function meter(score, className) {
    var bar = el("span", className || "rpt-meter");
    bar.setAttribute("aria-hidden", "true");
    var filled = Math.max(0, Math.min(10, score));
    for (var i = 0; i < 10; i++) {
      var part = Math.max(0, Math.min(1, filled - i));
      var seg = el("i", part >= 1 ? "is-full" : part > 0 ? "is-part" : "");
      if (part > 0 && part < 1) seg.style.setProperty("--part", (part * 100) + "%");
      bar.appendChild(seg);
    }
    return bar;
  }
  function setMeta(state) {
    if (!state) return;
    if (state.operator) {
      $("operator-id").textContent = state.operator.account;
      var op = safeHashscan(state.operator.hashscanUrl);
      if (op) $("operator-link").href = op;
    }
    if (state.topic) {
      $("topic-id").textContent = state.topic.id;
      var topic = safeHashscan(state.topic.hashscanUrl);
      if (topic) $("topic-link").href = topic;
    }
    if (state.network) $("network").textContent = state.network;
  }
  function showMessage(text) {
    var main = $("report");
    main.textContent = "";
    main.appendChild(el("p", "rpt-status", text));
    var back = el("p");
    var a = el("a", "back", "Back to the dashboard");
    a.href = "/";
    back.appendChild(a);
    main.appendChild(back);
  }

  function render(state, seq) {
    setMeta(state);
    var row = null;
    var list = state.certificates || [];
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].seq) === String(seq)) { row = list[i]; break; }
    }
    if (!row) {
      document.title = "Certificate not found | Moven";
      showMessage("Certificate #" + seq + " was not found.");
      return;
    }

    var scored = !row.incomplete && normaliseTrust(row.trustScore) != null;
    var score = scored ? normaliseTrust(row.trustScore) : null;
    var band = score != null ? trustBand(score) : null;
    document.title = (scored ? score.toFixed(1) + " / 10" : "Not scored") + " · Certificate #" + row.seq + " · Moven";

    var main = $("report");
    main.textContent = "";

    main.appendChild(el("p", "rpt-kicker", "Certificate #" + row.seq));

    var head = el("div", "rpt-head");
    var pass = row.verdict === "pass";
    var pill = el("span", "pill " + (pass ? "pill--pass" : "pill--fail"));
    pill.appendChild(icon(pass ? "i-check" : "i-x"));
    pill.appendChild(document.createTextNode(pass ? "Pass" : "Fail"));
    head.appendChild(pill);
    if (row.incomplete) head.appendChild(el("span", "tag", "Incomplete"));
    else head.appendChild(el("span", "tag", "Complete"));
    var time = el("p", "rpt-time");
    var utc = utcStamp(row.time);
    var rel = relativeFrom(row.time);
    if (utc) {
      var t = el("time");
      t.setAttribute("datetime", row.time);
      t.appendChild(el("strong", "", utc));
      if (rel) t.appendChild(document.createTextNode(" · " + rel));
      time.appendChild(t);
    }
    head.appendChild(time);
    main.appendChild(head);

    var hero = el("section", "rpt-hero");
    hero.setAttribute("aria-labelledby", "score-label");
    hero.appendChild(el("p", "lab", "Trust score")).id = "score-label";
    if (score == null) {
      hero.appendChild(el("p", "rpt-score--na", "Not scored"));
    } else {
      var wrap = el("div", "rpt-score rpt-score--" + band);
      wrap.appendChild(el("span", "rpt-score__num", score.toFixed(1)));
      wrap.appendChild(el("span", "rpt-score__of", "/ 10"));
      wrap.setAttribute("aria-label", score.toFixed(1) + " out of 10, " + band);
      hero.appendChild(wrap);
      hero.appendChild(meter(score, "rpt-meter rpt-score--" + band));
    }
    if (row.summary) hero.appendChild(el("p", "rpt-summary", row.summary));
    main.appendChild(hero);

    var grid = el("div", "rpt-grid");
    var checksMissing = row.incomplete || !row.checks || !row.checks.length;
    if (checksMissing) grid.classList.add("rpt-grid--noscore");

    var checksPanel = el("section", "rpt-panel");
    checksPanel.setAttribute("aria-labelledby", "checks-title");
    checksPanel.appendChild(el("h2", "", "Checks")).id = "checks-title";
    if (checksMissing) {
      checksPanel.appendChild(el("p", "rpt-empty", row.incomplete ? "Not scored" : "No checks were recorded for this certificate."));
    } else {
      row.checks.forEach(function (check) {
        var n = normaliseTrust(check.score);
        if (n == null) return;
        var cband = trustBand(n);
        var item = el("div", "check check--" + cband);
        var line = el("div", "check__row");
        var name = CHECK_LABEL[check.id] || check.id;
        line.appendChild(el("span", "check__name", name));
        if (check.id === "speed" && check.latencyMs != null) {
          line.appendChild(el("span", "check__ms", Math.round(check.latencyMs) + " ms"));
        }
        line.appendChild(el("span", "check__score", n.toFixed(1) + "/10"));
        item.appendChild(line);
        var bar = el("span", "check__bar");
        var fill = el("i");
        fill.style.setProperty("--w", (n / 10 * 100) + "%");
        bar.appendChild(fill);
        item.appendChild(bar);
        if (check.reason) item.appendChild(el("p", "check__reason", check.reason));
        checksPanel.appendChild(item);
      });
    }
    grid.appendChild(checksPanel);

    var side = el("div", "rpt-side");
    var fixesPanel = el("section", "rpt-panel");
    fixesPanel.setAttribute("aria-labelledby", "fixes-title");
    fixesPanel.appendChild(el("h2", "", "Fixes")).id = "fixes-title";
    if (!row.fixes || !row.fixes.length) {
      fixesPanel.appendChild(el("p", "rpt-empty", "No fixes were listed for this certificate."));
    } else {
      var ol = el("ul", "fixes");
      row.fixes.forEach(function (fix, i) {
        var li = el("li", "", fix);
        li.setAttribute("data-n", String(i + 1).padStart(2, "0"));
        ol.appendChild(li);
      });
      fixesPanel.appendChild(ol);
    }
    side.appendChild(fixesPanel);

    var details = el("section", "rpt-panel");
    details.setAttribute("aria-labelledby", "details-title");
    details.appendChild(el("h2", "", "Probe")).id = "details-title";
    var dl = el("dl", "kv-report");
    function kv(label, nodeOrText, missing) {
      dl.appendChild(el("dt", "", label));
      var dd = el("dd");
      if (missing || nodeOrText == null) {
        dd.className = "missing";
        dd.textContent = "Not recorded";
      } else if (typeof nodeOrText === "string") {
        dd.textContent = nodeOrText;
      } else {
        dd.appendChild(nodeOrText);
      }
      dl.appendChild(dd);
    }
    var urlNode = el("span", "url");
    String(row.targetUrl || "").split(/(?<=[\/.])/).forEach(function (part) {
      urlNode.appendChild(document.createTextNode(part));
      urlNode.appendChild(document.createElement("wbr"));
    });
    kv("Target URL", row.targetUrl ? urlNode : null, !row.targetUrl);
    kv("Fee in", moneyText(row.feeIn), row.feeIn == null);
    kv("Payout", moneyText(row.payout), row.payout == null);
    kv("Kept", moneyText(row.kept), row.kept == null);
    details.appendChild(dl);

    var links = el("div", "rpt-links");
    var pay = safeHashscan(row.paymentInUrl);
    var payout = safeHashscan(row.payoutUrl);
    var cert = safeHashscan(row.hashscanUrl);
    if (pay) links.appendChild(extLink(pay, "Payment on HashScan"));
    if (payout) links.appendChild(extLink(payout, "Payout on HashScan"));
    if (cert) links.appendChild(extLink(cert, "Certificate on HashScan"));
    if (links.childNodes.length) details.appendChild(links);
    side.appendChild(details);

    grid.appendChild(side);
    main.appendChild(grid);
  }

  var seq = seqFromLocation();
  if (!seq) {
    document.title = "Trust report | Moven";
    showMessage("Choose a certificate from the dashboard to open its report.");
    return;
  }

  fetch(STATE_URL, { cache: "no-store" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (state) { render(state, seq); })
    .catch(function () {
      showMessage("The report could not be loaded right now.");
    });
})();

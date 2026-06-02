/* Flare Sandbox front-end. Vanilla + Monaco from CDN. The heavy lifting
   (bundling via esbuild-wasm, dynamic-worker instantiation) is all server-side
   in the Flare Worker; this file is the editor loop and the request/log panels. */

const MONACO_CDN = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min";

// Monaco's language workers must load from the CDN too.
self.MonacoEnvironment = {
  getWorkerUrl() {
    return `data:text/javascript;charset=utf-8,${encodeURIComponent(
      `self.MonacoEnvironment={baseUrl:'${MONACO_CDN}/'};importScripts('${MONACO_CDN}/vs/base/worker/workerMain.js');`
    )}`;
  },
};

// ── small DOM helpers ─────────────────────────────────────────────────────────
const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

// Render a route path with :params and *wildcards highlighted, WITHOUT ever
// treating the (user-controlled) route string as HTML. Literal segments are
// appended as text nodes; only the highlight spans are real elements. This is
// the one place a user-app string reaches the DOM, so it must never use
// innerHTML — see the security audit (self-XSS → stored XSS once links ship).
function appendRoutePath(pathEl, route) {
  const str = String(route);
  const re = /:[A-Za-z0-9_]+|\*[A-Za-z0-9_]*/g;
  let last = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) pathEl.append(document.createTextNode(str.slice(last, m.index)));
    pathEl.append(el("span", "param", m[0]));
    last = m.index + m[0].length;
  }
  if (last < str.length) pathEl.append(document.createTextNode(str.slice(last)));
}

let editor = null;
let programmatic = false; // guards setValue from re-triggering build
let buildTimer = null;
let lastBuildTiming = null;

// Editor models: the user's app.ts (editable) and the read-only sandbox-sink.ts
// shown in the second file tab. Build/run always read appModel, never the editor's
// currently-active model.
let appModel = null;
let sinkModel = null;

// Locked/dimmed pinned lines (the sandbox import + __sandboxSetup(host)).
let pinnedDecoIds = [];
let protectedLines = new Set();
let guardSnapshot = null;
const PINNED_RES = [/from\s*["']\.\/sandbox-sink["']/, /__sandboxSetup\s*\(\s*host\s*\)/];

function rangeTouchesProtected(range) {
  for (let ln = range.startLineNumber; ln <= range.endLineNumber; ln++) {
    if (protectedLines.has(ln)) return true;
  }
  return false;
}

// Rescan app.ts for pinned lines; refresh the lock decorations and snapshot.
// Decorations are applied directly to appModel so they survive tab switches.
function refreshPinned() {
  if (!appModel) return;
  const model = appModel;
  const lines = model.getLinesContent();
  protectedLines = new Set();
  const decos = [];
  lines.forEach((text, i) => {
    if (!PINNED_RES.some((re) => re.test(text))) return;
    const ln = i + 1;
    protectedLines.add(ln);
    decos.push({
      range: new monaco.Range(ln, 1, ln, Math.max(1, model.getLineMaxColumn(ln))),
      options: {
        isWholeLine: true,
        className: "pinned-line-bg",
        inlineClassName: "pinned-line-text",
        glyphMarginClassName: "pinned-lock",
        glyphMarginHoverMessage: { value: "Managed by the sandbox — leave this line in." },
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    });
  });
  pinnedDecoIds = model.deltaDecorations(pinnedDecoIds, decos);
  guardSnapshot = model.getValue();
}
// Monotonic op counter. Builds are debounced and slow (~1–2s), so a slow errored
// build can resolve AFTER a newer build/run. Each op captures the counter and
// drops its result if a newer op has started — so the latest edit always wins and
// a stale error can't clobber a clean build.
let opGen = 0;

// ── Turnstile bot-gate (inert unless the server returns a site key) ──────────
let sandboxPass = null;
let turnstileWidgetId = null;
function apiHeaders() {
  const h = { "content-type": "application/json" };
  if (sandboxPass) h["x-sandbox-pass"] = sandboxPass;
  return h;
}
async function exchangeToken(token) {
  try {
    const res = await fetch("/api/turnstile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    sandboxPass = (await res.json()).pass || null;
  } catch { sandboxPass = null; }
}
function refreshTurnstile() {
  sandboxPass = null;
  if (turnstileWidgetId != null && self.turnstile) self.turnstile.reset(turnstileWidgetId);
}
async function setupTurnstile() {
  let siteKey = null;
  try { siteKey = (await (await fetch("/api/config")).json()).turnstile; } catch { /* disabled */ }
  if (!siteKey) return;
  const holder = el("div", "turnstile-holder");
  document.body.append(holder);
  await new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true; s.defer = true; s.onload = resolve; s.onerror = resolve;
    document.head.append(s);
  });
  if (!self.turnstile) return;
  turnstileWidgetId = self.turnstile.render(holder, {
    sitekey: siteKey,
    callback: (token) => exchangeToken(token),
    "expired-callback": () => refreshTurnstile(),
    "error-callback": () => { sandboxPass = null; },
  });
}
// Handle a 401 (Turnstile pass missing/expired): re-solve and tell the user to retry.
function handleNeedsTurnstile(gen) {
  refreshTurnstile();
  if (gen === opGen) {
    setStatus("error", "Verify to continue");
    renderMessage("Verification needed", "Complete the verification (bottom-right), then build or send again.");
  }
}

// ── status helpers ──────────────────────────────────────────────────────────
function setStatus(tone, label) {
  const s = $("#status");
  s.className = `status status--${tone}`;
  s.querySelector(".status-label").textContent = label;
  const sb = $("#sb-state");
  sb.className = `sb-state ${tone === "live" ? "live" : tone === "error" ? "error" : tone === "building" ? "building" : ""}`;
  sb.textContent = label.toLowerCase();
}

function setStatusbarTiming(parts) {
  $("#sb-timing").textContent = parts.filter(Boolean).join("  ·  ");
}

// The honest-flex ticker: every successful build this session, with its compile
// time. The point is watching the number climb while the ms stays tiny.
let buildCount = 0;
function tickBuild(ms) {
  buildCount++;
  const t = $("#ticker");
  if (t) t.textContent = `⚡ build #${buildCount.toLocaleString()} · compiled in ${ms}ms`;
}

// ── Monaco markers from server compile diagnostics ────────────────────────────
function clearMarkers() {
  if (appModel) monaco.editor.setModelMarkers(appModel, "flare", []);
}
// Only the user's file (src/index.ts) is shown in the editor; a diagnostic in the
// injected sink module must not place a marker at a bogus line in the buffer.
function isUserFile(file) {
  return !file || file.includes("index.ts");
}
function setMarkers(diagnostics) {
  if (!appModel || !Array.isArray(diagnostics)) return;
  const markers = diagnostics
    .filter((d) => d.line != null && isUserFile(d.file))
    .map((d) => ({
      severity: monaco.MarkerSeverity.Error,
      message: d.message,
      startLineNumber: d.line,
      startColumn: d.column ?? 1,
      endLineNumber: d.line,
      endColumn: d.endColumn ?? (d.column ?? 1) + 1,
    }));
  monaco.editor.setModelMarkers(appModel, "flare", markers);
}

// ── error rendering (the headline feature) ────────────────────────────────────
function renderBuildError(error) {
  const view = $("#response-view");
  view.hidden = false;
  $("#response-empty").hidden = true;
  view.innerHTML = "";

  const kindLabel =
    error.kind === "compile" ? "Bundler / compile error" : "FlareHost.build() error";
  const box = el("div", "error-box");
  box.append(el("div", "error-kind", kindLabel));

  if (error.kind === "compile" && Array.isArray(error.diagnostics)) {
    for (const d of error.diagnostics) {
      box.append(el("pre", null, d.message));
      if (d.line != null) {
        const fname = isUserFile(d.file)
          ? "app.ts"
          : (d.file || "").replace(/^virtual:/, "").replace(/^src\//, "");
        box.append(el("div", "error-loc", `${fname}:${d.line}${d.column ? ":" + d.column : ""}`));
      }
    }
    setMarkers(error.diagnostics);
  } else {
    box.append(el("pre", null, error.message));
    if (error.stack) {
      const st = el("pre", null, error.stack);
      st.style.color = "var(--text-faint)";
      st.style.fontSize = "0.72rem";
      st.style.marginTop = "0.4rem";
      box.append(st);
    }
    clearMarkers();
  }
  view.append(box);
  switchTab("response");
}

// Neutral notice (e.g. rate limiting) — not a build error, not a success.
function renderMessage(label, text) {
  const view = $("#response-view");
  view.hidden = false;
  $("#response-empty").hidden = true;
  view.innerHTML = "";
  const box = el("div", "error-box");
  box.append(el("div", "error-kind", label));
  box.append(el("pre", null, text));
  view.append(box);
  switchTab("response");
}

async function readError(res, fallback) {
  try { return (await res.json()).error || fallback; } catch { return fallback; }
}

// ── build (debounced) ─────────────────────────────────────────────────────────
async function build() {
  const gen = ++opGen;
  const source = appModel.getValue();
  setStatus("building", "Building…");
  try {
    const res = await fetch("/api/build", {
      method: "POST",
      headers: apiHeaders(),
      body: JSON.stringify({ source }),
    });
    if (res.status === 401) { handleNeedsTurnstile(gen); return; }
    if (res.status === 429) {
      const msg = await readError(res, "Too many builds — wait a moment.");
      if (gen === opGen) { setStatus("error", "Rate limited"); renderMessage("Rate limited", msg); }
      return;
    }
    const data = await res.json();
    if (gen !== opGen) return; // a newer build/run started — drop this stale result
    syncPatchedSource(data.patchedSource, source);
    lastBuildTiming = data.timing;

    if (data.ok) {
      clearMarkers();
      setStatus("live", "Live");
      renderBuildOk(data);
      showGraph(data.graph);
      if (data.timing) tickBuild(data.timing.buildTime);
    } else {
      setStatus("error", "Build error");
      renderBuildError(data.error);
      // Keep the last good graph visible but dimmed/stale.
      if (currentGraph) renderGraph(currentGraph, true);
    }
    setStatusbarTiming([
      data.timing && `build ${data.timing.buildTime}ms`,
      data.timing && data.timing.loadTime ? `load ${data.timing.loadTime}ms` : null,
      data.timing && data.timing.prewarmTime ? `prewarm ${data.timing.prewarmTime}ms` : null,
    ]);
  } catch (e) {
    if (gen !== opGen) return;
    setStatus("error", "Build error");
    renderBuildError({ kind: "runtime", message: String(e) });
  }
}

function renderBuildOk(data) {
  const view = $("#response-view");
  view.hidden = false;
  $("#response-empty").hidden = true;
  view.innerHTML = "";
  const sec = el("div", "section");
  sec.append(el("p", "section-label", "Built & live"));
  sec.append(el("pre", "block", "The app compiled and instantiated. Send a request →"));
  if (data.bundle && data.bundle.warnings && data.bundle.warnings.length) {
    const w = el("div", "section");
    w.append(el("p", "section-label", "Warnings"));
    w.append(el("pre", "block", data.bundle.warnings.join("\n")));
    view.append(sec, w);
  } else {
    view.append(sec);
  }
}

function syncPatchedSource(patched, current) {
  if (!patched || patched === current) return;
  programmatic = true;
  const pos = editor.getPosition();
  editor.setValue(patched);
  if (pos) editor.setPosition(pos);
  programmatic = false;
  refreshPinned();
}

function scheduleBuild() {
  if (programmatic) return;
  clearTimeout(buildTimer);
  setStatus("building", "Editing…");
  buildTimer = setTimeout(build, 650);
}

// ── run a request ─────────────────────────────────────────────────────────────
function parseHeaders(text) {
  const headers = {};
  for (const line of (text || "").split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return headers;
}

async function send(e) {
  if (e) e.preventDefault();
  const gen = ++opGen;
  const source = appModel.getValue();
  const request = {
    method: $("#method").value,
    path: $("#path").value || "/",
    headers: parseHeaders($("#headers").value),
    body: $("#reqbody").value,
  };
  setStatus("building", "Running…");
  $("#send").disabled = true;
  try {
    const res = await fetch("/api/run", {
      method: "POST",
      headers: apiHeaders(),
      body: JSON.stringify({ source, request }),
    });
    if (res.status === 401) { handleNeedsTurnstile(gen); return; }
    if (res.status === 429) {
      const msg = await readError(res, "Too many requests — wait a moment.");
      if (gen === opGen) { setStatus("error", "Rate limited"); renderMessage("Rate limited", msg); }
      return;
    }
    const data = await res.json();
    if (gen !== opGen) return; // superseded by a newer op
    syncPatchedSource(data.patchedSource, source);

    if (data.buildError) {
      setStatus("error", "Build error");
      renderBuildError(data.buildError);
      renderLogs([]);
      return;
    }
    clearMarkers();
    renderRunResult(data);
    renderLogs(data.logs || []);
    setStatus(data.ok ? "live" : "error", data.ok ? "Live" : "Run error");
    setStatusbarTiming([
      lastBuildTiming && `build ${lastBuildTiming.buildTime}ms`,
      `load ${data.timing.loadTime}ms`,
      `run ${data.timing.runTime}ms`,
    ]);
  } catch (err) {
    if (gen === opGen) {
      setStatus("error", "Run error");
      renderBuildError({ kind: "runtime", message: String(err) });
    }
  } finally {
    $("#send").disabled = false;
  }
}

function prettyBody(body, ctype) {
  if (ctype && ctype.includes("json")) {
    try { return JSON.stringify(JSON.parse(body), null, 2); } catch { /* fall through */ }
  }
  return body;
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Token-highlight a pretty-printed JSON string into safe HTML.
function jsonHighlight(json) {
  return escapeHtml(json).replace(
    /("(\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+\-]?\d+)?)/g,
    (m) => {
      let cls = "jt-num";
      if (/^"/.test(m)) cls = /:\s*$/.test(m) ? "jt-key" : "jt-str";
      else if (/^(?:true|false)$/.test(m)) cls = "jt-bool";
      else if (m === "null") cls = "jt-null";
      return `<span class="${cls}">${m}</span>`;
    },
  );
}

function renderRunResult(data) {
  const view = $("#response-view");
  view.hidden = false;
  $("#response-empty").hidden = true;
  view.innerHTML = "";

  if (data.runError) {
    const box = el("div", "error-box");
    box.append(el("div", "error-kind", "Uncaught runtime error"));
    box.append(el("pre", null, data.runError.message));
    if (data.runError.stack) {
      const st = el("pre", null, data.runError.stack);
      st.style.color = "var(--text-faint)";
      st.style.fontSize = "0.72rem";
      box.append(st);
    }
    view.append(box);
    switchTab("response");
    return;
  }

  const r = data.response;
  const ctype = r.headers["content-type"] || r.headers["Content-Type"] || "text/plain";

  const resp = el("div", "section");
  const ok = r.status < 400;
  const isJson = ctype.includes("json");

  // Headline: label · status · content-type · copy
  const headline = el("div", "resp-headline");
  headline.append(el("p", "section-label", "Response"));
  const copyBtn = el("button", "copy-btn", "Copy");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(r.body); copyBtn.textContent = "Copied"; setTimeout(() => (copyBtn.textContent = "Copy"), 1200); } catch { /* */ }
  });
  headline.append(copyBtn);
  resp.append(headline);

  const line = el("div", "status-line");
  line.append(el("span", `http-status ${ok ? "ok" : "err"}`, `${r.status}`));
  line.append(el("span", "ctype", ctype));
  resp.append(line);

  const pretty = prettyBody(r.body, ctype) || "(empty body)";
  const bodyPre = el("pre", `block ${ok ? "body-ok" : ""}`);
  if (isJson && r.body) bodyPre.innerHTML = jsonHighlight(pretty);
  else bodyPre.textContent = pretty;
  resp.append(bodyPre);

  // Response headers
  const headerKeys = Object.keys(r.headers || {});
  if (headerKeys.length) {
    const det = el("details", "resp-headers");
    det.append(el("summary", null, `Headers (${headerKeys.length})`));
    const table = el("table");
    for (const k of headerKeys) {
      const tr = el("tr");
      tr.append(el("td", "hk", k));
      tr.append(el("td", null, r.headers[k]));
      table.append(tr);
    }
    det.append(table);
    resp.append(det);
  }

  const timing = el("div", "section");
  const tLabel = el("p", "section-label", "Timing");
  const warm = data.timing.loadTime <= 30;
  tLabel.append(el("span", `timing-badge ${warm ? "warm" : "cold"}`, warm ? "⚡ warm" : "cold"));
  timing.append(tLabel);
  const grid = el("div", "timing-grid");
  const cells = [
    ["Build", lastBuildTiming ? lastBuildTiming.buildTime : "—"],
    ["Load", data.timing.loadTime],
    ["Run", data.timing.runTime],
    ["Total", (lastBuildTiming ? lastBuildTiming.buildTime : 0) + data.timing.loadTime + data.timing.runTime],
  ];
  for (const [label, value] of cells) {
    const cell = el("div", "timing-cell");
    cell.append(el("div", "t-label", label));
    cell.append(el("div", "t-value", typeof value === "number" ? `${value}ms` : value));
    grid.append(cell);
  }
  timing.append(grid);

  view.append(resp, timing);
  switchTab("response");
}

// ── logs ──────────────────────────────────────────────────────────────────────
function renderLogs(logs) {
  const box = $("#logs-view");
  box.innerHTML = "";
  const badge = $("#log-count");
  if (!logs.length) {
    badge.hidden = true;
    box.append(el("p", "logs-empty", "No log records. Anything sent through Flare's logger appears here."));
    return;
  }
  badge.hidden = false;
  badge.textContent = String(logs.length);
  for (const rec of logs) {
    const row = el("div", "log-row");
    row.append(el("span", `log-level ${rec.level}`, rec.level));
    const msg = el("span", "log-msg");
    msg.append(document.createTextNode(rec.message ?? ""));
    if (rec.meta && Object.keys(rec.meta).length) {
      msg.append(el("span", "log-meta", "  " + JSON.stringify(rec.meta)));
    }
    if (rec.error) {
      msg.append(el("span", "log-meta", "  " + (rec.error.message || JSON.stringify(rec.error))));
    }
    row.append(msg);
    box.append(row);
  }
}

// ── compiled graph (real FlareHost.build() data) ─────────────────────────────
let currentGraph = null;

function showGraph(graph) {
  if (graph) {
    renderGraph(graph, false);
    return;
  }
  // Build succeeded but no graph (e.g. global middleware short-circuited the
  // introspection route, or nothing registered).
  currentGraph = null;
  $("#graph-view").hidden = true;
  const e = $("#graph-empty");
  e.hidden = false;
  e.innerHTML = "";
  e.append(el("p", null, "No graph for this build — a middleware may have short-circuited the introspection route."));
}

function computeDepth(services) {
  const byName = new Map(services.map((s) => [s.name, s]));
  const depth = new Map();
  const walk = (name, seen) => {
    if (depth.has(name)) return depth.get(name);
    const s = byName.get(name);
    if (!s || !s.deps.length || seen.has(name)) { depth.set(name, 0); return 0; }
    seen.add(name);
    const d = 1 + Math.max(0, ...s.deps.filter((x) => byName.has(x)).map((x) => walk(x, seen)));
    seen.delete(name);
    depth.set(name, d);
    return d;
  };
  for (const s of services) walk(s.name, new Set());
  return depth;
}

function graphCard(title, count) {
  const card = el("div", "graph-card");
  const head = el("div", "graph-card-head");
  head.append(el("span", "graph-card-title", title));
  if (count != null) head.append(el("span", "graph-card-count", String(count)));
  const body = el("div", "graph-card-body");
  card.append(head, body);
  return { card, body };
}

function renderGraph(graph, stale) {
  currentGraph = graph;
  const view = $("#graph-view");
  $("#graph-empty").hidden = true;
  view.hidden = false;
  view.className = "graph" + (stale ? " stale" : "");
  view.innerHTML = "";
  if (stale) view.append(el("div", "graph-stale-tag", "stale · last successful build"));

  const h = graph.host || {};
  const routes = graph.routes || [];
  const services = graph.services || [];

  // Host summary bar
  const summary = el("div", "graph-summary");
  summary.append(el("span", "state-dot" + (h.state === "ready" ? " ready" : "")));
  const stat = (text, accent) => el("span", "gstat" + (accent ? " accent" : ""), text);
  const sep = () => el("span", "gpill-sep", "·");
  const parts = [
    stat(h.state ?? "?", h.state === "ready"),
    stat(h.runtime ?? "?"),
    stat(h.lifecycle ?? "?"),
    stat(`${routes.length} route${routes.length === 1 ? "" : "s"}`),
    stat(`${services.length} service${services.length === 1 ? "" : "s"}`),
  ];
  if (h.configKeys && h.configKeys.length) parts.push(stat(`config: ${h.configKeys.join(", ")}`));
  parts.forEach((p, i) => {
    if (i) summary.append(sep());
    summary.append(p);
  });
  view.append(summary);

  // Routes card
  const rc = graphCard("Routes", routes.length);
  if (!routes.length) rc.body.append(el("p", "graph-note", "No routes registered."));
  for (const r of routes) {
    const row = el("div", "route-row");
    const path = el("span", "route-path");
    appendRoutePath(path, r.route);
    row.append(path);
    row.append(el("span", "gbadge", `${r.steps} step${r.steps === 1 ? "" : "s"}`));
    if (r.cors) row.append(el("span", "gbadge cors", "CORS"));
    rc.body.append(row);
  }
  view.append(rc.card);

  // Services & DI card
  const sc = graphCard("Services & DI", services.length);
  if (!services.length) {
    sc.body.append(el("p", "graph-note", "No registered services."));
  } else {
    const wrap = el("div", "svc-graph");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "svc-edges");
    const cols = el("div", "svc-cols");
    const depth = computeDepth(services);
    const maxD = Math.max(0, ...depth.values());
    for (let d = 0; d <= maxD; d++) {
      const col = el("div", "svc-col");
      for (const s of services.filter((x) => depth.get(x.name) === d)) {
        const node = el("div", "svc-node " + s.scope);
        node.dataset.svc = s.name;
        node.append(el("div", "svc-name", s.name));
        node.append(el("span", "svc-scope " + s.scope, s.scope));
        col.append(node);
      }
      if (col.children.length) cols.append(col);
    }
    wrap.append(svg, cols);
    sc.body.append(wrap);

    // Legend
    const legend = el("div", "svc-legend");
    const item = (cls, label) => {
      const s = el("span");
      s.append(el("i", cls));
      s.append(document.createTextNode(label));
      return s;
    };
    if (services.some((s) => s.scope === "singleton")) legend.append(item("singleton", "singleton"));
    if (services.some((s) => s.scope === "scoped")) legend.append(item("scoped", "scoped"));
    if (services.some((s) => s.deps && s.deps.length)) legend.append(item("edge", "depends on →"));
    if (legend.children.length) sc.body.append(legend);
  }
  view.append(sc.card);

  requestAnimationFrame(() => drawServiceEdges(view));
}

// Draws SVG dependency edges between service nodes (dependent → dep). Only works
// when the panel is visible (measurements are 0 when display:none), so it's also
// re-run on tab activation and resize.
function drawServiceEdges(view) {
  const wrap = view.querySelector(".svc-graph");
  if (!wrap) return;
  const svg = wrap.querySelector(".svc-edges");
  const base = wrap.getBoundingClientRect();
  if (!base.width) return;
  svg.setAttribute("width", base.width);
  svg.setAttribute("height", base.height);
  svg.setAttribute("viewBox", `0 0 ${base.width} ${base.height}`);
  const rectOf = (name) => {
    const node = wrap.querySelector(`.svc-node[data-svc="${CSS.escape(name)}"]`);
    if (!node) return null;
    const r = node.getBoundingClientRect();
    return { left: r.left - base.left, right: r.right - base.left, midY: r.top - base.top + r.height / 2 };
  };
  let paths = "";
  for (const s of currentGraph?.services || []) {
    const from = rectOf(s.name);
    if (!from) continue;
    for (const dep of s.deps) {
      const to = rectOf(dep);
      if (!to) continue;
      // dependent (left edge) → dependency (right edge); arrowhead points into the dep
      const x1 = from.left, y1 = from.midY, x2 = to.right + 6, y2 = to.midY;
      const mx = (x1 + x2) / 2;
      paths += `<path class="edge" d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" marker-end="url(#svc-arrow)"/>`;
    }
  }
  const defs =
    '<defs><marker id="svc-arrow" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="arrow" d="M0 0 L8 4 L0 8 z"/></marker></defs>';
  svg.innerHTML = defs + paths;
}

// ── tabs ────────────────────────────────────────────────────────────────────
function switchTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("tab--active", t.dataset.tab === name));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("tab-panel--active", p.id === `tab-${name}`));
  // Edges can only be measured once the panel is visible.
  if (name === "graph" && currentGraph) requestAnimationFrame(() => drawServiceEdges($("#graph-view")));
}
window.addEventListener("resize", () => {
  if (currentGraph) drawServiceEdges($("#graph-view"));
});

// ── Flare IntelliSense ────────────────────────────────────────────────────────
// Tiny ambient shim for the bindings module the user might import. Just enough so
// `import { env } from "cloudflare:workers"` resolves and doesn't error.
const CLOUDFLARE_WORKERS_DTS = `declare module "cloudflare:workers" {
  export const env: Record<string, any>;
  export const exports: any;
  export class WorkerEntrypoint<E = unknown, P = unknown> {
    readonly env: E;
    readonly ctx: { props: P; waitUntil(p: Promise<unknown>): void };
    fetch?(request: Request): Response | Promise<Response>;
  }
  export class DurableObject<E = unknown> {
    readonly ctx: any;
    readonly env: E;
  }
  export class RpcTarget {}
}`;

// Resolves the starter's `import { __sandboxSetup } from "./sandbox-sink"`. The
// real module is injected server-side at build; the editor only needs its shape.
const SANDBOX_SINK_DTS = `export function __sandboxSetup(host: any): void;
export const __sandboxSink: any;`;

async function setupFlareIntelliSense() {
  const ts = monaco.languages.typescript;
  ts.typescriptDefaults.setEagerModelSync(true);
  ts.typescriptDefaults.setCompilerOptions({
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    baseUrl: "file:///",
    paths: {
      "@flare-ts/core": ["node_modules/@flare-ts/core/dist/index.d.ts"],
      "@flare-ts/core/cloudflare": ["node_modules/@flare-ts/core/dist/cloudflare.d.ts"],
      "@flare-ts/core/*": ["node_modules/@flare-ts/core/dist/*.d.ts"],
      "@flare-ts/lib": ["node_modules/@flare-ts/lib/dist/index.d.ts"],
      "@flare-ts/lib/schema": ["node_modules/@flare-ts/lib/dist/schema/index.d.ts"],
      "@flare-ts/lib/*": ["node_modules/@flare-ts/lib/dist/*.d.ts"],
    },
    allowNonTsExtensions: true,
    skipLibCheck: true,
    strict: true,
    noEmit: true,
    lib: ["esnext", "dom"],
  });
  // Until the real Flare types load, keep semantic validation off so unresolved
  // imports don't flash phantom errors. Flip it on only once they're registered.
  ts.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
  ts.typescriptDefaults.addExtraLib(CLOUDFLARE_WORKERS_DTS, "file:///cloudflare-workers.d.ts");
  ts.typescriptDefaults.addExtraLib(SANDBOX_SINK_DTS, "file:///sandbox-sink.d.ts");

  try {
    const res = await fetch("/api/types");
    const { files } = await res.json();
    for (const [path, content] of Object.entries(files)) {
      ts.typescriptDefaults.addExtraLib(content, `file:///${path}`);
    }
    // Full Flare types are present — turn on real type-checking + JSDoc hovers.
    ts.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
  } catch {
    /* IntelliSense degrades to syntax-only; the server stays authoritative. */
  }
}

// ── boot ──────────────────────────────────────────────────────────────────────
require.config({ paths: { vs: `${MONACO_CDN}/vs` } });
require(["vs/editor/editor.main"], async () => {
  await setupFlareIntelliSense();

  let starter = "// loading…";
  try {
    const r = await fetch("/api/starter");
    starter = (await r.json()).source;
  } catch { /* keep placeholder */ }

  // app.ts lives at file:///index.ts so relative imports (./sandbox-sink) and the
  // node_modules type tree resolve correctly.
  appModel = monaco.editor.createModel(starter, "typescript", monaco.Uri.parse("file:///index.ts"));

  editor = monaco.editor.create($("#editor"), {
    model: appModel,
    theme: document.documentElement.dataset.theme === "light" ? "vs" : "vs-dark",
    fontFamily: "JetBrains Mono, monospace",
    fontSize: 13,
    minimap: { enabled: false },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    glyphMargin: true,
    tabSize: 2,
    padding: { top: 12 },
  });

  refreshPinned();
  setupFileTabs();

  // Locked pinned lines: revert small edits that touch them (typing, backspace,
  // single-line delete), but allow large rewrites (e.g. select-all + paste) —
  // those get the pinned lines re-added by the server on the next build.
  editor.onDidChangeModelContent((e) => {
    if (programmatic || editor.getModel() !== appModel) return;
    const small = e.changes.every((ch) => ch.range.endLineNumber - ch.range.startLineNumber <= 2);
    const touches = e.changes.some((ch) => rangeTouchesProtected(ch.range));
    if (small && touches && guardSnapshot != null) {
      const at = e.changes[0]?.range?.startLineNumber ?? 1;
      programmatic = true;
      editor.getModel().setValue(guardSnapshot);
      programmatic = false;
      editor.setPosition({ lineNumber: at, column: 1 });
      refreshPinned();
      return;
    }
    refreshPinned();
    scheduleBuild();
  });
  $("#request-bar").addEventListener("submit", send);
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

  $("#theme-toggle").addEventListener("click", () => {
    const root = document.documentElement;
    const next = root.dataset.theme === "light" ? "dark" : "light";
    root.dataset.theme = next;
    monaco.editor.setTheme(next === "light" ? "vs" : "vs-dark");
  });

  // Format button + Shift+Alt+F (Monaco's built-in TS formatter).
  const format = () => editor.getAction("editor.action.formatDocument")?.run();
  $("#format")?.addEventListener("click", format);
  // Ctrl/Cmd+Enter sends the request from anywhere in the editor.
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => send());

  setupGallery();
  setupGutter();
  setupTurnstile();

  // First build so the app is live and ready for a request immediately.
  build();
});

// ── examples gallery + request presets ────────────────────────────────────────
let currentRequests = [];

function selectExample(ex) {
  switchToFile("app"); // never load an example "into" the read-only sink tab
  programmatic = true;
  appModel.setValue(ex.source);
  editor.setPosition({ lineNumber: 1, column: 1 });
  programmatic = false;
  refreshPinned();
  clearMarkers();
  currentRequests = ex.requests || [];
  renderPresets(currentRequests);
  if (currentRequests[0]) applyPresetFields(currentRequests[0]);
  closeGallery();
  build();
}

// ── editor file tabs (app.ts | sandbox-sink.ts) ───────────────────────────────
function switchToFile(file) {
  if (!editor || !appModel) return;
  const toSink = file === "sink";
  if (toSink && !sinkModel) return; // sink source not loaded yet
  editor.setModel(toSink ? sinkModel : appModel);
  editor.updateOptions({ readOnly: toSink });
  document.querySelectorAll(".file-tab").forEach((t) => t.classList.toggle("file-tab--active", t.dataset.file === file));
  if (!toSink) refreshPinned();
}

async function setupFileTabs() {
  let sinkSource = "// sandbox-sink.ts unavailable";
  try { sinkSource = (await (await fetch("/api/sink")).json()).source || sinkSource; } catch { /* offline */ }
  // Display-only URI (not the import-resolution path) so it never collides with
  // app.ts's `./sandbox-sink` resolution.
  sinkModel = monaco.editor.createModel(sinkSource, "typescript", monaco.Uri.parse("file:///__sandbox-sink__.ts"));
  document.querySelectorAll(".file-tab").forEach((t) =>
    t.addEventListener("click", () => switchToFile(t.dataset.file)),
  );
}

function applyPresetFields(p) {
  $("#method").value = (p.method || "GET").toUpperCase();
  $("#path").value = p.path || "/";
  $("#headers").value = p.headers || "";
  $("#reqbody").value = p.body || "";
  if ((p.headers && p.headers.trim()) || (p.body && p.body.trim())) $("#request-extras").open = true;
}

function renderPresets(requests) {
  const box = $("#presets");
  if (!box) return;
  box.innerHTML = "";
  if (!requests || !requests.length) { box.hidden = true; return; }
  box.hidden = false;
  for (const p of requests) {
    const chip = el("button", "preset-chip", p.label || `${p.method} ${p.path}`);
    chip.type = "button";
    chip.title = `${p.method} ${p.path}`;
    chip.addEventListener("click", () => { applyPresetFields(p); void send(); });
    box.append(chip);
  }
}

function openGallery() { $("#gallery").hidden = false; }
function closeGallery() { $("#gallery").hidden = true; }

async function setupGallery() {
  let examples = [];
  try { examples = (await (await fetch("/api/examples")).json()).examples || []; } catch { /* offline */ }

  const grid = $("#gallery-grid");
  if (grid) {
    grid.innerHTML = "";
    for (const ex of examples) {
      const card = el("button", "gallery-card");
      card.type = "button";
      card.append(el("h3", null, ex.label));
      card.append(el("p", null, ex.description || ""));
      card.addEventListener("click", () => selectExample(ex));
      grid.append(card);
    }
  }
  $("#examples-btn")?.addEventListener("click", openGallery);
  document.querySelectorAll("#gallery [data-close]").forEach((x) => x.addEventListener("click", closeGallery));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeGallery(); });

  // Initial presets reflect the starter buffer already in the editor.
  const initial = examples.find((e) => e.id === "hello") || examples[0];
  if (initial) { currentRequests = initial.requests || []; renderPresets(currentRequests); }
}

// ── draggable split ───────────────────────────────────────────────────────────
function setupGutter() {
  const gutter = $("#gutter");
  const workspace = document.querySelector(".workspace");
  if (!gutter || !workspace) return;

  const saved = localStorage.getItem("flare-sandbox-editor-w");
  if (saved) document.documentElement.style.setProperty("--editor-w", saved);

  let dragging = false;
  const onMove = (e) => {
    if (!dragging) return;
    const rect = workspace.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    const clamped = Math.min(80, Math.max(20, pct));
    document.documentElement.style.setProperty("--editor-w", `${clamped.toFixed(1)}%`);
  };
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    gutter.classList.remove("dragging");
    document.body.style.userSelect = "";
    const w = getComputedStyle(document.documentElement).getPropertyValue("--editor-w").trim();
    if (w) localStorage.setItem("flare-sandbox-editor-w", w);
  };
  gutter.addEventListener("pointerdown", (e) => {
    // Column-resize only applies on the wide layout.
    if (window.matchMedia("(max-width: 880px)").matches) return;
    dragging = true;
    gutter.classList.add("dragging");
    document.body.style.userSelect = "none";
    gutter.setPointerCapture?.(e.pointerId);
  });
  gutter.addEventListener("pointermove", onMove);
  gutter.addEventListener("pointerup", stop);
  gutter.addEventListener("pointercancel", stop);
}

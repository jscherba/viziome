/* Whole Person Physiome: Viziome Tool
 *
 * Builds the network live from the WPP system tables chosen in the Systems list:
 * the selected CSVs are fetched (sources in config.js), parsed in the browser by
 * wpp-parser.js, and merged into one graph. Shared names become one node across systems.
 *
 *   node.type   effector (red) | process (blue) | entity (slate)
 *   link.type   performs | regulates | output | input | cargo | route_from | route_to | target
 *
 * Address-bar options:  ?systems=id,id   choose systems    ?data=<url>   open a graph JSON instead
 */
(() => {
"use strict";

const CFG = window.WPP_CONFIG;
const SYSTEMS = CFG.systems.map(([name, folder, file]) => ({
  id: folder, name, file,
  urls: [`${CFG.cdnBase}/${folder}/draft/assets/${file}`, CFG.localBase ? `${CFG.localBase}/${file}` : null].filter(Boolean),
}));
const SYS_BY_ID = new Map(SYSTEMS.map(s => [s.id, s]));
const params = new URLSearchParams(location.search);

const TYPE_NAME  = { effector: "Effector", process: "Behavior / process", entity: "Signal / object" };
const TYPE_COLOR = { effector: "#BB0A1E", process: "#0072B2", entity: "#64748b" };
// base link lengths and strengths; lengths are multiplied by the Spacing slider
const LINK_DIST  = { performs: 38, output: 70, input: 70, cargo: 70, target: 80, regulates: 130, route_from: 58, route_to: 58 };
const LINK_STR   = { performs: 0.8, output: 0.3, input: 0.3, cargo: 0.2, target: 0.2, regulates: 0.15, route_from: 0.25, route_to: 0.25 };
const CHARGE = -320, COLLIDE_PAD = 10, CENTER_PULL = 0.03;
const HOVER_LIMIT = 6;            // list items shown per section before "click to pin"

let G = null, nodeById = new Map(), rowById = new Map(), sysName = {};
const state = {
  selected: new Set(), mode: "live",            // live | snapshot | file
  scope: "effector", behaviorsOff: new Set(), fn: "", highlight: "", labels: true, pinned: null,
  spacing: 1,
};
let view = { nodes: [], links: [], byId: new Map(), adj: new Map(), activeRows: 0 };
let simulation = null, linkSel = null, nodeSel = null;
let W = window.innerWidth, H = window.innerHeight;
const pos = new Map();            // remembered positions so changes do not reshuffle the layout

const svg = d3.select("#svg").attr("width", W).attr("height", H);
const defs = svg.append("defs");
const root = svg.append("g").attr("class", "viewport");
const linkLayer = root.append("g"), nodeLayer = root.append("g");
const tooltip = d3.select("#tooltip"), ttBody = d3.select("#tt-body");
const emptyMsg = d3.select("body").append("div").attr("id", "empty-msg");

// Semantic zoom: when zoomed out, nodes and labels are drawn larger in layout units so they
// keep a readable size on screen; the extra spacing then shows as real gaps between them.
let zoomK = 1, rescaleQueued = false;
const nodeScale = () => Math.min(2.2, Math.max(1, 0.62 / zoomK));
const labelPx = () => Math.min(26, Math.max(10, 10 / zoomK));
const rr = d => d.r * nodeScale();
const zoom = d3.zoom().scaleExtent([0.03, 6]).on("zoom", e => {
  root.attr("transform", e.transform);
  svg.classed("zoomed-out", e.transform.k < 0.75).classed("far-out", e.transform.k < 0.45);
  if (Math.abs(e.transform.k - zoomK) > 1e-6) {
    zoomK = e.transform.k;
    if (!rescaleQueued) { rescaleQueued = true; requestAnimationFrame(() => { rescaleQueued = false; rescale(); }); }
  }
});
function rescale() {
  if (!nodeSel) return;
  const f = labelPx();
  nodeSel.select("circle.body").attr("r", rr);
  nodeSel.select("circle.ring").attr("r", d => rr(d) + 4 * nodeScale());
  nodeSel.select("text").style("font-size", f + "px").attr("y", d => rr(d) + f * 1.05);
  linkSel.attr("d", linkPath);
}
svg.call(zoom).on("dblclick.zoom", null);
svg.on("click", () => unpin());

function marker(id, color, bar) {
  const m = defs.append("marker").attr("id", id).attr("markerUnits", "userSpaceOnUse")
    .attr("viewBox", "0 -5 9 10").attr("markerWidth", 9).attr("markerHeight", 10)
    .attr("refX", bar ? 1 : 8).attr("refY", 0).attr("orient", "auto");
  if (bar) m.append("rect").attr("x", 0).attr("y", -5).attr("width", 2.6).attr("height", 10).attr("fill", color);
  else m.append("path").attr("d", "M0,-3.6L9,0L0,3.6Z").attr("fill", color);
}
marker("m-inc", "#1b9e77"); marker("m-oth", "#7570b3"); marker("m-dec", "#d95f02", true);
marker("m-slate", "#64748b"); marker("m-gray", "#94a3b8");

// ── helpers ───────────────────────────────────────────────────────────────
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slug = s => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const fnId = f => f.id || "FN:" + slug(f.label || f.name);
const short = (s, n = 30) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const effClass = e => (/increas/.test(e || "") ? "inc" : /decreas/.test(e || "") ? "dec" : "oth");
const glyph = e => ({ inc: "▲", dec: "▼", oth: "▶" }[effClass(e)]);
const uniq = arr => [...new Set(arr)];
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
function toast(msg, ms = 2600) {
  let t = document.getElementById("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), ms);
}
function setStatus(html, warn) { d3.select("#source-status").html(html).classed("warn", !!warn); }
function setCounts(text) { d3.select("#counts").text(text); }

// ── fetching and parsing tables ───────────────────────────────────────────
const tableCache = new Map();     // system id -> Promise<{table, url}>
const sysStatus = new Map();      // system id -> {busy|rows|error}

function fetchTable(id) {
  if (tableCache.has(id)) return tableCache.get(id);
  const sys = SYS_BY_ID.get(id);
  const p = (async () => {
    const errors = [];
    for (const url of sys.urls) {
      try {
        const res = await fetch(url, { cache: "no-cache" });
        if (!res.ok) { errors.push(`${url}: HTTP ${res.status}`); continue; }
        const text = await res.text();
        return { table: WPP.parseTable(text, url, sys.name), url };
      } catch (err) {
        errors.push(`${url}: ${err.message || err}`);
      }
    }
    throw new Error(errors.join("\n"));
  })();
  p.catch(() => tableCache.delete(id));          // allow a retry next time it is selected
  tableCache.set(id, p);
  return p;
}

let loadToken = 0;
async function loadSelection({ landing = false } = {}) {
  const token = ++loadToken;
  const ids = SYSTEMS.map(s => s.id).filter(id => state.selected.has(id));
  syncUrl();
  if (!ids.length) {
    showEmpty("Choose one or more systems on the right.");
    setGraph(null); setStatus(""); return;
  }
  ids.forEach(id => sysStatus.set(id, { busy: true }));
  renderSystemList();
  setCounts(`Loading ${ids.length} table${ids.length > 1 ? "s" : ""}…`);
  const results = await Promise.allSettled(ids.map(fetchTable));
  if (token !== loadToken) return;                             // a newer selection superseded this one

  const ok = [], failed = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") { ok.push(r.value); sysStatus.set(ids[i], { rows: null }); }
    else { failed.push(ids[i]); sysStatus.set(ids[i], { error: r.reason.message }); }
  });

  if (failed.length && landing && CFG.snapshot) {             // never land on an empty page
    try {
      const snap = await (await fetch(CFG.snapshot, { cache: "no-cache" })).json();
      if (token !== loadToken) return;
      const firstErr = sysStatus.get(failed[0]).error.split("\n")[0];
      const why = firstErr.replace(/^https?:\/\/\S+?:\s*/, "") || firstErr;
      state.mode = "snapshot";
      state.selected = new Set(snap.meta.sources.map(s => s.system_id).filter(id => SYS_BY_ID.has(id)));
      snap.meta.sources.forEach(s => SYS_BY_ID.has(s.system_id) && sysStatus.set(s.system_id, { rows: s.n_rows }));
      renderSystemList();
      setStatus(`Showing the saved snapshot from ${esc((snap.meta.generated || "").slice(0, 10))}: the live tables could not be fetched ` +
                `(<span title="${esc(why)}">${esc(short(why, 70))}</span>).`, true);
      setGraph(snap);
      return;
    } catch (e) { /* fall through to whatever did load */ }
  }
  if (!ok.length) {
    renderSystemList(); setGraph(null);
    showEmpty("None of the selected tables could be loaded.");
    setStatus("Could not fetch the selected tables. Hover the ⚠ for details.", true);
    return;
  }

  setCounts("Parsing…");
  await nextFrame();
  let graph;
  try {
    graph = WPP.buildGraph(ok.map(o => o.table));
  } catch (err) {
    console.error(err);
    setStatus("The parser failed on these tables: " + esc(err.message), true);
    return;
  }
  if (token !== loadToken) return;
  const loadedIds = ids.filter(x => !failed.includes(x));
  graph.meta.sources.forEach((s, i) => sysStatus.set(loadedIds[i], { rows: s.n_rows }));
  state.mode = "live";
  renderSystemList();
  const when = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  setStatus(failed.length
    ? `Live tables fetched ${when}. ${failed.length} could not be loaded (⚠).`
    : `Live tables from the WPP CDN, fetched ${when}.`, failed.length > 0);
  setGraph(graph);
}

// ── open files (graph JSON from the notebook, or CSV tables) ─────────────────
const loader = document.getElementById("loader");
function showLoader(msg) { document.getElementById("loader-msg").innerHTML = msg || ""; loader.classList.add("show"); }
async function openFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  loader.classList.remove("show", "drag");
  try {
    const json = files.find(f => /\.json$/i.test(f.name));
    let graph;
    if (json) {
      graph = JSON.parse(await json.text());
      if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.links) || !Array.isArray(graph.rows))
        throw new Error("not a WPP graph JSON (missing nodes / links / rows)");
    } else {
      const csvs = files.filter(f => /\.csv$/i.test(f.name));
      if (!csvs.length) throw new Error("choose .csv tables or a .json graph");
      const tables = [];
      for (const f of csvs) tables.push(WPP.parseTable(await f.text(), f.name));
      graph = WPP.buildGraph(tables);
    }
    loadToken++;
    state.mode = "file";
    state.selected = new Set();
    sysStatus.clear();
    renderSystemList();
    setStatus(`Showing ${esc(files.map(f => f.name).join(", "))} from your computer. Tick a system to return to the live tables.`);
    syncUrl();
    setGraph(graph);
  } catch (err) {
    showLoader("That could not be opened: " + esc(err.message));
  }
}
document.getElementById("file-input").addEventListener("change", e => { openFiles(e.target.files); e.target.value = ""; });
document.getElementById("loader-pick").addEventListener("click", e => { e.preventDefault(); document.getElementById("file-input").click(); });
document.getElementById("btn-load").addEventListener("click", () => document.getElementById("file-input").click());
loader.addEventListener("click", e => { if (e.target === loader && G) loader.classList.remove("show"); });
window.addEventListener("dragover", e => { e.preventDefault(); loader.classList.add("show", "drag"); });
window.addEventListener("dragleave", e => { if (e.relatedTarget === null) { loader.classList.remove("drag"); if (G) loader.classList.remove("show"); } });
window.addEventListener("drop", e => { e.preventDefault(); loader.classList.remove("drag"); openFiles(e.dataTransfer.files); });

// ── system list ─────────────────────────────────────────────────────────────
let reloadTimer = null;
function scheduleLoad() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => loadSelection(), 350);       // lets several boxes be ticked in a row
}
function renderSystemList() {
  const rows = d3.select("#system-list").selectAll("label").data(SYSTEMS, d => d.id).join(enter => {
    const lab = enter.append("label");
    lab.append("input").attr("type", "checkbox").on("change", function (e, d) {
      if (state.mode === "file") { state.selected = new Set(); state.mode = "live"; }
      this.checked ? state.selected.add(d.id) : state.selected.delete(d.id);
      renderSystemList(); scheduleLoad();
    });
    lab.append("span").attr("class", "nm").text(d => d.name.replace(/ System$/, ""));
    lab.append("span").attr("class", "st");
    return lab;
  });
  rows.select("input").property("checked", d => state.selected.has(d.id));
  rows.select(".st").each(function (d) {
    const st = sysStatus.get(d.id), el = d3.select(this);
    el.classed("busy", false).classed("err", false).attr("title", null).text("");
    if (!st || !state.selected.has(d.id)) return;
    if (st.busy) el.classed("busy", true);
    else if (st.error) el.classed("err", true).text("⚠").attr("title", "Could not load:\n" + st.error);
    else if (st.rows !== null && st.rows !== undefined) el.text(st.rows);
  });
}
d3.selectAll("#system-actions a").on("click", function (e) {
  e.preventDefault();
  const how = this.dataset.sel;
  state.selected = new Set(how === "all" ? SYSTEMS.map(s => s.id) : how === "default" ? CFG.defaultSystems : []);
  if (how === "all") toast("Loading all 14 systems; the first layout can take a few seconds.", 3500);
  renderSystemList(); scheduleLoad();
});
function syncUrl() {
  const p = new URLSearchParams(location.search);
  p.delete("data");
  const ids = [...state.selected];
  const isDefault = ids.length === CFG.defaultSystems.length && CFG.defaultSystems.every(id => state.selected.has(id));
  if (state.mode === "file" || isDefault) p.delete("systems"); else p.set("systems", ids.join(","));
  const qs = p.toString();
  history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  const link = document.getElementById("to-constellation");
  if (link) link.href = "constellation.html" + (ids.length ? "?systems=" + ids.join(",") : "");
  const link2 = document.getElementById("to-anatomy");
  if (link2) link2.href = "anatomy.html" + (ids.length ? "?systems=" + ids.join(",") : "");
  for (const page of ["temporal", "spatial"]) {
    const el = document.getElementById("to-" + page);
    if (el) el.href = page + ".html" + (ids.length ? "?systems=" + ids.join(",") : "");
  }
}
function showEmpty(msg) { emptyMsg.text(msg).classed("show", !!msg); }

// ── a graph has arrived ───────────────────────────────────────────────────
function setGraph(graph) {
  G = graph;
  unpin();
  if (!G) {
    view = { nodes: [], links: [], byId: new Map(), adj: new Map(), activeRows: 0 };
    if (simulation) simulation.stop();
    draw(); setCounts(""); return;
  }
  showEmpty("");
  loader.classList.remove("show");
  nodeById = new Map(G.nodes.map(n => [n.id, n]));
  rowById = new Map(G.rows.map(r => [r.id, r]));
  sysName = Object.fromEntries(G.meta.sources.map(s => [s.system_id, s.system]));
  buildBehaviorList();
  buildFunctionList();
  rebuild();
}

// ── controls ──────────────────────────────────────────────────────────────
function buildBehaviorList() {
  const counts = d3.rollup(G.rows.filter(r => r.behavior), v => v.length, r => r.behavior);
  const beh = d3.select("#behavior-list").html("");
  [...counts].sort((a, b) => b[1] - a[1]).forEach(([b, n]) => {
    const lab = beh.append("label");
    lab.append("input").attr("type", "checkbox").attr("value", b).property("checked", !state.behaviorsOff.has(b)).on("change", function () {
      this.checked ? state.behaviorsOff.delete(b) : state.behaviorsOff.add(b); behaviorSummary(counts); rebuild();
    });
    lab.append("span").text(b);
    lab.append("span").attr("class", "n").text(n);
  });
  d3.selectAll("#behavior-box .mini-actions a").on("click", function (e) {
    e.preventDefault();
    const on = this.dataset.all === "1";
    [...counts.keys()].forEach(b => (on ? state.behaviorsOff.delete(b) : state.behaviorsOff.add(b)));
    beh.selectAll("input").property("checked", on);
    behaviorSummary(counts); rebuild();
  });
  behaviorSummary(counts);
}
function behaviorSummary(counts) {
  const on = [...counts.keys()].filter(b => !state.behaviorsOff.has(b)).length;
  d3.select("#behavior-summary").text(on === counts.size ? "all " + counts.size : on + " of " + counts.size);
}

function buildFunctionList() {
  const kids = new Map(), seen = new Set(), tops = [];
  G.rows.forEach(r => (r.functions || []).forEach((f, i) => {
    const id = fnId(f);
    if (seen.has(id)) return;
    seen.add(id);
    if (i === 0) tops.push(id);
    else { const p = fnId(r.functions[i - 1]); (kids.get(p) || kids.set(p, []).get(p)).push(id); }
  }));
  const fnById = new Map((G.functions || []).map(f => [f.id, f]));
  if (state.fn && !fnById.has(state.fn)) state.fn = "";
  const sel = d3.select("#function-select").html("");
  sel.append("option").attr("value", "").text("All functions");
  (function walk(ids, depth) {
    ids.forEach(id => {
      const f = fnById.get(id); if (!f) return;
      sel.append("option").attr("value", id)
        .text("  ".repeat(depth) + f.label + (f.ontology_id ? "  [" + f.ontology_id + "]" : "") + "  (" + f.n_rows + ")");
      walk(kids.get(id) || [], depth + 1);
    });
  })(tops, 0);
  sel.property("value", state.fn);
}
d3.select("#function-select").on("change", function () { state.fn = this.value; rebuild(); });
d3.select("#highlight-select").on("change", function () { state.highlight = this.value; applyFlags(true); });
d3.selectAll("#scope-toggle button").on("click", function () {
  state.scope = this.dataset.scope;
  d3.selectAll("#scope-toggle button").classed("on", function () { return this.dataset.scope === state.scope; });
  unpin(); rebuild();
});
d3.select("#btn-reset").on("click", () => { unpin(); fitView(600); });
d3.select("#btn-labels").on("click", function () {
  state.labels = !state.labels;
  svg.classed("labels-off", !state.labels); d3.select(this).classed("off", !state.labels);
});
d3.select("#spacing").on("input", function () {
  state.spacing = +this.value;
  if (!simulation || !view.nodes.length) return;
  applyForces();
  simulation.alpha(0.6).restart();
}).on("change", () => setTimeout(() => fitView(500), 900));

// ── view = graph + filters + process scope ───────────────────────────────
function rowActive(r) {
  if (r.behavior && state.behaviorsOff.has(r.behavior)) return false;
  if (state.fn && !(r.functions || []).some(f => fnId(f) === state.fn)) return false;
  return true;
}

function buildView() {
  const active = new Set(G.rows.filter(rowActive).map(r => r.id));
  const shared = state.scope === "shared";
  const vid = id => { const n = nodeById.get(id); return shared && n.type === "process" ? n.shared_key : id; };

  const nmap = new Map();
  for (const n of G.nodes) {
    const rows = n.rows.filter(r => active.has(r));
    if (!rows.length) continue;
    const id = vid(n.id);
    let v = nmap.get(id);
    if (!v) {
      v = { id, type: n.type, label: n.label, rows: [], systems: [], members: [], deg: 0 };
      if (id === n.id) v.src = n;
      nmap.set(id, v);
    }
    v.members.push(n);
    rows.forEach(r => { if (!v.rows.includes(r)) v.rows.push(r); });
    n.systems.forEach(s => { if (!v.systems.includes(s)) v.systems.push(s); });
  }

  const lmap = new Map();
  for (const l of G.links) {
    const rows = l.rows.filter(r => active.has(r));
    if (!rows.length) continue;
    const s = vid(l.source), t = vid(l.target);
    if (!nmap.has(s) || !nmap.has(t)) continue;
    const key = [s, t, l.type, l.effect || "", l.verb || "", l.signal_state || ""].join("|");
    let v = lmap.get(key);
    if (!v) { v = { key, source: s, target: t, type: l.type, effect: l.effect, verb: l.verb, signal_state: l.signal_state, rows: [], curve: 0 }; lmap.set(key, v); }
    rows.forEach(r => { if (!v.rows.includes(r)) v.rows.push(r); });
  }
  const nodes = [...nmap.values()], links = [...lmap.values()];

  const pairs = d3.group(links.filter(l => l.source !== l.target), l => [l.source, l.target].sort().join("||"));
  pairs.forEach(list => {
    if (list.length < 2) return;
    list.forEach((l, i) => { l.curve = (i - (list.length - 1) / 2) * 18 * (l.source < l.target ? 1 : -1); });
  });

  const adj = new Map(nodes.map(n => [n.id, []]));
  links.forEach(l => {
    adj.get(l.source).push(l); if (l.target !== l.source) adj.get(l.target).push(l);
    nmap.get(l.source).deg++; nmap.get(l.target).deg++;
  });
  nodes.forEach(n => { n.r = Math.min(18, 4 + 1.9 * Math.sqrt(n.deg)); n.minor = n.deg < 4; n.mid = n.deg < 8; });
  return { nodes, links, byId: nmap, adj, activeRows: active.size };
}

function applyForces() {
  const k = state.spacing;
  simulation
    .force("link", d3.forceLink(view.links).id(d => d.id)
      .distance(l => (LINK_DIST[l.type] || 70) * k).strength(l => LINK_STR[l.type] || 0.2))
    .force("charge", d3.forceManyBody().strength(CHARGE * k).distanceMax(500 + 500 * k))
    .force("collide", d3.forceCollide(d => d.r + COLLIDE_PAD * k))
    .force("x", d3.forceX(d => d.ax).strength(CENTER_PULL))
    .force("y", d3.forceY(d => d.ay).strength(CENTER_PULL));
}

function rebuild() {
  if (!G) return;
  if (simulation) simulation.stop();
  view = buildView();

  // each system's own nodes gather around an anchor on a ring; shared nodes sit between them
  const sysIds = G.meta.sources.map(s => s.system_id);
  const R = sysIds.length > 1 ? Math.min(W, H) * (0.42 + 0.05 * Math.min(sysIds.length, 8)) * state.spacing : 0;
  const anchor = Object.fromEntries(sysIds.map((s, i) => {
    const a = Math.PI + (2 * Math.PI * i) / sysIds.length;
    return [s, [W / 2 + R * Math.cos(a), H / 2 + R * Math.sin(a) * 0.7]];
  }));
  let placed = 0;
  view.nodes.forEach(n => {
    const pts = n.systems.map(s => anchor[s]).filter(Boolean);
    n.ax = pts.length ? d3.mean(pts, p => p[0]) : W / 2;
    n.ay = pts.length ? d3.mean(pts, p => p[1]) : H / 2;
    let p = pos.get(n.id);
    if (!p) {
      const rel = n.members.map(m => pos.get(m.id) || pos.get(m.shared_key)).filter(Boolean);
      if (rel.length) p = { x: d3.mean(rel, q => q.x), y: d3.mean(rel, q => q.y) };
    }
    if (p) { n.x = p.x + (Math.random() - 0.5) * 4; n.y = p.y + (Math.random() - 0.5) * 4; placed++; }
    else { const spread = 200 + 4 * Math.sqrt(view.nodes.length) * 10; n.x = n.ax + (Math.random() - 0.5) * spread; n.y = n.ay + (Math.random() - 0.5) * spread; }
  });

  simulation = d3.forceSimulation(view.nodes).stop();
  applyForces();
  const settled = placed > view.nodes.length * 0.6;
  simulation.alpha(settled ? 0.6 : 1);
  const ticks = settled ? 150 : view.nodes.length > 1500 ? 220 : 300;
  for (let i = 0; i < ticks; i++) simulation.tick();

  draw();
  simulation.on("tick", ticked);
  if (!state.pinned) fitView(settled ? 400 : 0);
  setCounts(`${view.nodes.length} nodes · ${view.links.length} links · ${view.activeRows} of ${G.rows.length} table rows`);
  if (state.pinned && !view.byId.has(state.pinned)) unpin(); else if (state.pinned) setFocus(view.byId.get(state.pinned));
}

function markerFor(l) {
  if (l.type === "regulates") return `url(#m-${effClass(l.effect)})`;
  if (l.type === "output" || l.type === "input" || l.type === "target") return "url(#m-slate)";
  if (l.type === "route_to" || l.type === "route_from") return "url(#m-gray)";
  return null;
}

function draw() {
  linkSel = linkLayer.selectAll("path").data(view.links, d => d.key).join("path")
    .attr("class", d => `link ${d.type}` + (d.type === "regulates" ? ` eff-${effClass(d.effect)}` : ""))
    .attr("marker-end", markerFor);

  nodeSel = nodeLayer.selectAll("g.node").data(view.nodes, d => d.id).join(enter => {
    const g = enter.append("g");
    g.append("circle").attr("class", "ring");
    g.append("circle").attr("class", "body");
    g.append("text");
    return g;
  })
    .attr("class", d => `node ${d.type}` + (d.minor ? " minor" : "") + (d.mid ? " mid" : "") + (d.src && d.src.declared === false ? " undeclared" : ""))
    .call(d3.drag().on("start", dragStart).on("drag", dragMove).on("end", dragEnd))
    .on("mouseenter", (e, d) => { if (!state.pinned) { setFocus(d); showTip(d, e); } })
    .on("mousemove", e => { if (!state.pinned) placeTip(e.clientX, e.clientY); })
    .on("mouseleave", () => { if (!state.pinned) { setFocus(null); tooltip.style("opacity", 0); } })
    .on("click", (e, d) => { e.stopPropagation(); pin(d, e); });
  nodeSel.select("text").text(d => short(d.label));
  applyFlags(false);
  rescale();
  ticked();
}

function linkPath(l) {
  const s = l.source, t = l.target;
  if (s === t) {
    const r = rr(s);
    return `M${s.x - r * 0.7},${s.y - r * 0.7}C${s.x - r * 3.2},${s.y - r * 3.6} ${s.x + r * 3.2},${s.y - r * 3.6} ${s.x + r * 0.7 + 2},${s.y - r * 0.7 - 3}`;
  }
  const dx = t.x - s.x, dy = t.y - s.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
  const pad = l.type === "performs" || l.type === "cargo" ? 0 : 3;
  const rs = rr(s), rt = rr(t);
  const x1 = s.x + ux * rs, y1 = s.y + uy * rs, x2 = t.x - ux * (rt + pad), y2 = t.y - uy * (rt + pad);
  if (!l.curve) return `M${x1},${y1}L${x2},${y2}`;
  return `M${x1},${y1}Q${(x1 + x2) / 2 - uy * l.curve},${(y1 + y2) / 2 + ux * l.curve} ${x2},${y2}`;
}
function ticked() {
  if (!linkSel) return;
  linkSel.attr("d", linkPath);
  nodeSel.attr("transform", d => `translate(${d.x},${d.y})`);
  view.nodes.forEach(n => pos.set(n.id, { x: n.x, y: n.y }));
}
function dragStart(e, d) { if (!e.active) simulation.alphaTarget(0.2).restart(); d.fx = d.x; d.fy = d.y; }
function dragMove(e, d) { d.fx = e.x; d.fy = e.y; }
function dragEnd(e, d) { if (!e.active) simulation.alphaTarget(0); d.fx = null; d.fy = null; }

function fitView(ms) {
  if (!view.nodes.length) return;
  // fit the bulk of the graph; a few far-flung isolated nodes should not shrink everything
  const q = view.nodes.length > 60 ? 0.015 : 0;
  const xs = view.nodes.map(d => d.x).sort(d3.ascending), ys = view.nodes.map(d => d.y).sort(d3.ascending);
  const x0 = d3.quantileSorted(xs, q), x1 = d3.quantileSorted(xs, 1 - q), y0 = d3.quantileSorted(ys, q), y1 = d3.quantileSorted(ys, 1 - q);
  const padL = 30, padR = 300, padT = 60, padB = 30;
  const k = Math.min(1.4, (W - padL - padR) / Math.max(x1 - x0, 1), (H - padT - padB) / Math.max(y1 - y0, 1)) * 0.92;
  const tx = padL + (W - padL - padR) / 2 - k * (x0 + x1) / 2, ty = padT + (H - padT - padB) / 2 - k * (y0 + y1) / 2;
  svg.transition().duration(ms).call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
}

// ── focus (hover / pin) and curation highlights ───────────────────────────
function setFocus(d) {
  if (!nodeSel) return;
  if (!d) { svg.classed("has-focus", false); nodeSel.classed("focus", false).classed("pinned", false); linkSel.classed("focus", false); return; }
  const ns = new Set([d.id]), ls = new Set();
  const spread = id => view.adj.get(id).forEach(l => { ls.add(l.key); ns.add(l.source.id); ns.add(l.target.id); });
  spread(d.id);
  if (d.type === "effector")
    view.adj.get(d.id).filter(l => l.type === "performs").forEach(l => spread(l.target.id));
  svg.classed("has-focus", true);
  nodeSel.classed("focus", n => ns.has(n.id)).classed("pinned", n => state.pinned === n.id);
  linkSel.classed("focus", l => ls.has(l.key));
}
function pin(d, e) { state.pinned = d.id; setFocus(d); showTip(d, e); tooltip.classed("pinned", true); }
function unpin() {
  state.pinned = null; tooltip.classed("pinned", false).style("opacity", 0); setFocus(null);
}
document.getElementById("tt-close").addEventListener("click", unpin);
document.addEventListener("keydown", e => { if (e.key === "Escape") unpin(); });
tooltip.on("click", e => e.stopPropagation());

const inLinks = (d, type) => view.adj.get(d.id).filter(l => l.target.id === d.id && l.type === type);
const outLinks = (d, type) => view.adj.get(d.id).filter(l => l.source.id === d.id && l.type === type);
const FLAGS = {
  cross: d => d.systems.length > 1,
  nosource: d => d.type === "entity" && outLinks(d, "regulates").length > 0 && inLinks(d, "output").length === 0,
  nosink: d => d.type === "entity" && inLinks(d, "output").length > 0 && outLinks(d, "regulates").length === 0,
  unregulated: d => d.type === "process" && inLinks(d, "regulates").length === 0,
  undeclared: d => d.src && d.src.declared === false,
};
function applyFlags(announce) {
  if (!nodeSel) return;
  const f = FLAGS[state.highlight];
  svg.classed("has-flags", !!f);
  let n = 0;
  nodeSel.classed("flag", d => { const on = !!f && f(d); if (on) n++; return on; });
  if (f && announce) toast(n + " node" + (n === 1 ? "" : "s") + " highlighted");
}

// ── tooltip menu ──────────────────────────────────────────────────────────
function fullName(v) {
  if (v.type === "process" && v.src) return nodeById.get(v.src.effector).label + ": " + v.label;
  return v.label;
}
const sysShort = id => (sysName[id] || id).replace(/\s*system$/i, "");
function rowSentence(r) {
  if (r.process) return r.process;
  const e = nodeById.get(r.effector), p = r.process_node && nodeById.get(r.process_node);
  if (!p) return e.label;
  return r.signal ? `for the ${e.label}, ${r.signal.name} ${r.effect || "affects"} ${p.label}` : `${e.label} ${r.effect || "does"} ${p.label}`;
}
function section(title, items, all) {
  if (!items.length) return "";
  const shown = all ? items : items.slice(0, HOVER_LIMIT);
  return `<div class="tt-sec">${esc(title)} (${items.length})</div>` + shown.map(h => `<div class="tt-item">${h}</div>`).join("") +
    (items.length > shown.length ? `<div class="tt-more">+ ${items.length - shown.length} more</div>` : "");
}
const term = (label, id) => esc(label || "") + (id ? `<span class="id">${esc(id)}</span>` : "");
function termList(list) {
  const seen = new Map();
  list.filter(Boolean).forEach(t => { const lab = t.label || t.name, k = (lab || "") + "|" + (t.id || ""); if ((lab || t.id) && !seen.has(k)) seen.set(k, term(lab, t.id)); });
  return [...seen.values()];
}

function tipHtml(d, all) {
  const rows = d.rows.map(id => rowById.get(id));
  const src = d.src, h = [];
  h.push(`<div class="tt-type"><i style="background:${TYPE_COLOR[d.type]}"></i>${TYPE_NAME[d.type]}</div>`);
  h.push(`<div class="tt-title">${esc(d.label)}</div>`);

  if (d.type === "effector") {
    h.push(`<div class="tt-id">${esc(src.ontology_id || "no ontology ID")}</div>`);
    if (src.aliases && src.aliases.length) h.push(`<div class="tt-sub">Named in table as: ${esc(src.aliases.join(", "))}</div>`);
    if (src.scales && src.scales.length) h.push(`<div class="tt-sub">Scale: ${esc(src.scales.join(", "))}</div>`);
    if (src.declared === false) h.push(`<div class="tt-warn">Named as a transport origin / destination, but has no rows of its own as an effector.</div>`);
  } else if (d.type === "process") {
    if (src) { const e = nodeById.get(src.effector); h.push(`<div class="tt-sub">performed by ${term(e.label, e.ontology_id)}</div>`); }
    else h.push(`<div class="tt-sub">shared by ${d.members.length} effector${d.members.length === 1 ? "" : "s"}</div>`);
    const b = d.members[0];
    h.push(`<div class="tt-sub">Behavior: ${term(b.behavior, uniq(d.members.map(m => m.behavior_id).filter(Boolean)).join(", "))}</div>`);
  } else {
    const names = (src.names || []).filter(n => n !== d.label);
    if (names.length) h.push(`<div class="tt-sub">Also written: ${esc(names.join(", "))}</div>`);
    if (FLAGS.nosource(d)) h.push(`<div class="tt-warn">Acts as a signal, but nothing in the loaded tables produces it.</div>`);
  }
  h.push(`<div class="tt-sub">${d.systems.map(sysShort).map(esc).join(" + ")}${d.systems.length > 1 ? " (shared between systems)" : ""}</div>`);

  const regLine = (l, other) => `<span class="g ${effClass(l.effect)}">${glyph(l.effect)}</span>${l.signal_state ? esc(l.signal_state) + " " : ""}${esc(fullName(other))} <span class="ref">${esc(l.effect)}</span>`;
  if (d.type === "process") {
    if (!src) h.push(section("Effectors", inLinks(d, "performs").map(l => term(l.source.label, l.source.src.ontology_id)).sort(), all));
    h.push(section("Regulated by", inLinks(d, "regulates").map(l => regLine(l, l.source)), all));
    h.push(section("Regulates", outLinks(d, "regulates").map(l => regLine(l, l.target)), all));
    const io = [...inLinks(d, "input").map(l => `${esc(l.verb)} ${esc(l.source.label)}`),
                ...view.adj.get(d.id).filter(l => l.source.id === d.id && ["output", "cargo", "target"].includes(l.type)).map(l => `${esc(l.verb)} ${esc(l.target.label)}`),
                ...inLinks(d, "route_from").map(l => `from ${esc(l.source.label)}`), ...outLinks(d, "route_to").map(l => `to ${esc(l.target.label)}`)];
    h.push(section("Objects", io, all));
  } else if (d.type === "entity") {
    h.push(section("Mapped terms", termList(src.ontology || []), all));
    h.push(section("Produced by", inLinks(d, "output").map(l => `${esc(fullName(l.source))} <span class="ref">${esc(l.verb)}</span>`), all));
    h.push(section("Consumed / moved by", [...outLinks(d, "input"), ...inLinks(d, "cargo"), ...inLinks(d, "target")].map(l => { const o = l.source.id === d.id ? l.target : l.source; return `${esc(fullName(o))} <span class="ref">${esc(l.verb)}</span>`; }), all));
    h.push(section("Acts on", outLinks(d, "regulates").map(l => regLine(l, l.target)), all));
  } else {
    h.push(section("Located in", termList(src.locations || []), all));
    const beh = outLinks(d, "performs").map(l => {
      const n = inLinks(l.target, "regulates").length;
      return esc(l.target.label) + (n ? ` <span class="ref">${n} signal${n === 1 ? "" : "s"}</span>` : "");
    });
    h.push(section("Behaviors", beh, all));
  }

  h.push(section("Processes (table rows)", rows.map(r => `${esc(rowSentence(r))} <span class="ref">${esc(sysShort(r.system))} r${r.sheet_row}</span>`), all));
  const paths = new Map();
  rows.forEach(r => { const f = r.functions || []; if (f.length) paths.set(f.map(fnId).join(">"), f.map(x => term(x.label || x.name, x.id)).join(" › ")); });
  h.push(section("Function hierarchy", [...paths.values()], all));
  if (d.type !== "effector") {
    h.push(section("Behavior objects, mapped", termList(rows.flatMap(r => [r.x, r.y, r.z]).filter(t => t && (t.label || t.id))), all));
    h.push(section("Clinical measures", termList(rows.flatMap(r => r.clinical || [])), all));
  }
  h.push(section("Interacting functions", termList(rows.flatMap(r => r.interactions || [])), all));
  if (all) {
    const scales = uniq(rows.map(r => r.time_scale).filter(Boolean));
    if (scales.length) h.push(section("Time scale", scales.map(esc), true));
    h.push(section("References", uniq(rows.flatMap(r => (r.refs || []).map(f => esc(f.title || f.id || "") + (f.chapter ? `, ch. ${esc(f.chapter)}` : "")))), true));
  }
  h.push(`<div class="tt-hint">Click the node to pin this menu and see everything.</div>`);
  return h.join("");
}

function showTip(d, e) {
  ttBody.html(tipHtml(d, state.pinned === d.id));
  tooltip.style("opacity", 1).classed("pinned", state.pinned === d.id).property("scrollTop", 0);
  if (e) placeTip(e.clientX, e.clientY); else placeTip(W / 2 - 150, H / 2);
}
function placeTip(x, y) {
  const el = tooltip.node(), w = el.offsetWidth, hgt = el.offsetHeight;
  let left = x + 18, top = y - 20;
  if (left + w > W - 10) left = x - w - 18;
  if (left < 10) left = 10;
  if (top + hgt > H - 10) top = H - hgt - 10;
  if (top < 10) top = 10;
  tooltip.style("left", left + "px").style("top", top + "px");
}

// ── search ────────────────────────────────────────────────────────────────
const searchInput = d3.select("#search-input"), results = d3.select("#search-results");
function haystack(v) {
  const parts = [v.label, v.id];
  v.members.forEach(m => parts.push(m.ontology_id, ...(m.aliases || []), ...(m.names || []), m.behavior_id, m.effector && nodeById.get(m.effector).label));
  return parts.filter(Boolean).join(" | ").toLowerCase();
}
function runSearch(q) {
  q = q.trim().toLowerCase();
  if (!q || !G) { results.style("display", "none").html(""); return []; }
  const hits = view.nodes.filter(v => haystack(v).includes(q))
    .sort((a, b) => (a.label.toLowerCase().startsWith(q) ? 0 : 1) - (b.label.toLowerCase().startsWith(q) ? 0 : 1) || b.deg - a.deg).slice(0, 14);
  results.style("display", "block").html("");
  if (!hits.length) { results.append("div").attr("class", "muted").text("No match in the current view (check the systems and filters)."); return []; }
  hits.forEach(v => {
    const sub = v.type === "process" && v.src ? nodeById.get(v.src.effector).label : v.type === "effector" ? (v.src.ontology_id || "") : TYPE_NAME[v.type];
    results.append("div")
      .html(`<i class="sw" style="background:${TYPE_COLOR[v.type]}"></i>${esc(v.label)}<span class="sr-sub">${esc(sub)}</span>`)
      .on("mousedown", e => { e.preventDefault(); goTo(v); });
  });
  return hits;
}
searchInput.on("input", function () { runSearch(this.value); })
  .on("keydown", function (e) { if (e.key === "Enter") { const h = runSearch(this.value); if (h.length) goTo(h[0]); } })
  .on("blur", () => results.style("display", "none"));
function goTo(v) {
  results.style("display", "none"); searchInput.property("value", v.label);
  const k = 1.5;
  svg.transition().duration(700)
    .call(zoom.transform, d3.zoomIdentity.translate((W - 640) / 2 - k * v.x, H / 2 - k * v.y).scale(k))
    .on("end", () => pin(v));
}

window.addEventListener("resize", () => { W = window.innerWidth; H = window.innerHeight; svg.attr("width", W).attr("height", H); });

// ── start ─────────────────────────────────────────────────────────────────
(async function start() {
  const dataUrl = params.get("data");
  if (dataUrl) {
    try {
      const graph = await (await fetch(dataUrl)).json();
      state.mode = "file"; renderSystemList();
      setStatus(`Showing <code>${esc(dataUrl)}</code>. Tick a system to switch to the live tables.`);
      setGraph(graph); return;
    } catch (e) { toast("Could not open " + dataUrl + "; showing the default systems."); }
  }
  const asked = (params.get("systems") || "").split(",").map(s => s.trim()).filter(id => SYS_BY_ID.has(id));
  state.selected = new Set(asked.length ? asked : CFG.defaultSystems);
  renderSystemList();
  loadSelection({ landing: !asked.length });
})();
})();

/* Whole Person Physiome: Constellation view
 *
 * A second look at the same tables, after the style of co-authorship constellation plots:
 * effectors are circles (shaded by how many table rows describe them), signals and objects
 * are squares (coloured by system, sized by how many cells they connect), and thin curved
 * lines join each cell to the signals it secretes, senses or uses. Each system gathers around
 * its own point on a ring, so anything shared between systems lands between them.
 *
 * Uses the same config.js and wpp-parser.js as the network view (index.html).
 * Address bar: ?systems=id,id  (defaults to all systems)
 *
 * Two layouts share this file:
 *   system  (constellation.html)  each system gathers around its own point on a ring
 *   anatomy (anatomy.html)        each effector sits in its EffectorLocation; locations are
 *                                 grouped into organs through UBERON (anatomy-map.json, built by
 *                                 build_anatomy_map.py) and the organs sit on a body outline
 */
(() => {
"use strict";

const CFG = window.WPP_CONFIG;
const MODE = window.CONSTELLATION_MODE === "anatomy" ? "anatomy" : "system";
let ANAT = null;                       // anatomy-map.json, loaded on demand
const SYSTEMS = CFG.systems.map(([name, folder, file]) => ({
  id: folder, name, short: name.replace(/ System$/, ""),
  urls: [`${CFG.cdnBase}/${folder}/draft/assets/${file}`, CFG.localBase ? `${CFG.localBase}/${file}` : null].filter(Boolean),
}));
const SYS = new Map(SYSTEMS.map(s => [s.id, s]));

// One colour per system (identity is also carried by the cluster labels drawn on the canvas).
const SYS_COLOR = {
  "cardiovascular-system": "#d1213b", "dental-and-craniofacial-system": "#a0522d", "digestive-system": "#ef7d1a",
  "endocrine-system": "#e0ac00", "fascia-system": "#8f8f2a", "female-reproductive-system": "#d6589f",
  "immune-and-lymphatic-system": "#2e9e3a", "integumentary-system": "#c39462", "male-reproductive-system": "#6a3d9a",
  "muscular-system": "#8b1a4a", "nervous-system": "#1f9bb5", "pulmonary-system": "#4f8fe0",
  "skeletal-system": "#6b7a8f", "urinary-system": "#17a589",
};
const sysColor = id => SYS_COLOR[id] || "#9ca3af";
// effectors: three shades, like the co-author bins in the reference figure
const EFF_BINS = [{ max: 9, label: "1–9", fill: "#9db7e3", r: 2.6 }, { max: 49, label: "10–49", fill: "#5d84cf", r: 4.4 }, { max: Infinity, label: "50+", fill: "#1d5a78", r: 7.5 }];
const SIG_BINS = [{ max: 4, label: "1–4", s: 3.2 }, { max: 19, label: "5–19", s: 5.4 }, { max: Infinity, label: "20+", s: 9 }];
const effBin = n => EFF_BINS.find(b => n <= b.max);
const sigBin = n => SIG_BINS.find(b => n <= b.max);
const KIND_TEXT = { regulates: "signal", output: "makes", input: "uses", cargo: "moves", target: "acts on", route_from: "flow from", route_to: "flow to" };

const params = new URLSearchParams(location.search);
const state = { selected: new Set(), labels: true, hover: null, pinned: null };
let data = null;                       // {nodes, edges, sysIds, byId}
let transform = d3.zoomIdentity;
let W = 0, H = 0, DPR = 1;

const canvas = document.getElementById("cv");
const ctx = canvas.getContext("2d");
const stage = document.getElementById("stage");
const statusEl = document.getElementById("status");
const tip = document.getElementById("tip");
const tipBody = document.getElementById("tip-body");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

// ── loading (same sources as the network view) ─────────────────────────────
const cache = new Map(), sysState = new Map();
function fetchTable(id) {
  if (cache.has(id)) return cache.get(id);
  const sys = SYS.get(id);
  const p = (async () => {
    const errs = [];
    for (const url of sys.urls) {
      try {
        const r = await fetch(url, { cache: "no-cache" });
        if (!r.ok) { errs.push(`${url}: HTTP ${r.status}`); continue; }
        return WPP.parseTable(await r.text(), url, sys.name);
      } catch (e) { errs.push(`${url}: ${e.message || e}`); }
    }
    throw new Error(errs.join("\n"));
  })();
  p.catch(() => cache.delete(id));
  cache.set(id, p);
  return p;
}

let token = 0;
async function load({ landing = false } = {}) {
  const my = ++token;
  const ids = SYSTEMS.map(s => s.id).filter(id => state.selected.has(id));
  syncUrl();
  if (!ids.length) { data = null; draw(); setStatus("Choose one or more systems."); setCounts(""); renderPicker(); return; }
  ids.forEach(id => sysState.set(id, { busy: true }));
  renderPicker();
  setStatus(`Loading ${ids.length} table${ids.length > 1 ? "s" : ""}…`);
  const res = await Promise.allSettled(ids.map(fetchTable));
  if (my !== token) return;
  const ok = [], failed = [];
  res.forEach((r, i) => (r.status === "fulfilled" ? ok.push(r.value) : (failed.push(ids[i]), sysState.set(ids[i], { error: r.reason.message }))));

  let G;
  if (!ok.length && landing && CFG.snapshot) {
    try {
      G = await (await fetch(CFG.snapshot, { cache: "no-cache" })).json();
      setSrc(`Live tables unreachable; showing the saved snapshot (${esc((G.meta.generated || "").slice(0, 10))}).`, true);
    } catch (e) { /* fall through */ }
  }
  if (!G) {
    if (!ok.length) { data = null; draw(); renderPicker(); setStatus("None of the selected tables could be loaded."); setSrc("Hover the ⚠ for details.", true); return; }
    await nextFrame();
    G = WPP.buildGraph(ok);
    const loaded = ids.filter(id => !failed.includes(id));
    G.meta.sources.forEach((s, i) => sysState.set(loaded[i], { rows: s.n_rows }));
    const when = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setSrc(failed.length ? `Live tables fetched ${when}; ${failed.length} could not be loaded (⚠).` : `Live tables from the WPP CDN, fetched ${when}.`, failed.length > 0);
  }
  renderPicker();
  if (my !== token) return;
  if (MODE === "anatomy" && !ANAT) {
    ANAT = window.WPP_ANATOMY_MAP || null;              // anatomy-map.js (works from file:// too)
    if (!ANAT) {
      try { ANAT = await (await fetch(CFG.anatomyMap || "anatomy-map.json")).json(); }
      catch (e) { setStatus("Could not load the anatomy map (anatomy-map.js), which groups locations into organs. Check it sits next to anatomy.html."); return; }
    }
  }
  await layout(derive(G), my);
}

// ── tables -> constellation (effectors and signals; processes folded into their cell) ──
function derive(G) {
  const N = new Map(G.nodes.map(n => [n.id, n]));
  const toCell = id => { const n = N.get(id); return n && n.type === "process" ? n.effector : id; };
  const rowSys = rid => rid.slice(0, rid.lastIndexOf(":"));
  const nodes = new Map(), edges = new Map();
  const node = id => {
    if (!nodes.has(id)) {
      const s = N.get(id);
      nodes.set(id, { id, type: s.type, label: s.label, src: s, sysW: new Map(), partners: new Map(), rows: s.rows.length });
    }
    return nodes.get(id);
  };
  for (const n of G.nodes) if (n.type === "effector") node(n.id);     // every cell appears, even with no signal edges
  for (const l of G.links) {
    if (l.type === "performs") continue;
    const a = toCell(l.source), b = toCell(l.target);
    if (a === b || !N.has(a) || !N.has(b)) continue;
    const na = node(a), nb = node(b);
    for (const rid of l.rows) {
      const sys = rowSys(rid);
      const key = (a < b ? a + "\u0001" + b : b + "\u0001" + a) + "\u0001" + sys;
      let e = edges.get(key);
      if (!e) { e = { a, b, sys, w: 0, kinds: new Set() }; edges.set(key, e); }
      e.w++; e.kinds.add(l.type);
      na.sysW.set(sys, (na.sysW.get(sys) || 0) + 1);
      nb.sysW.set(sys, (nb.sysW.get(sys) || 0) + 1);
      const ka = KIND_TEXT[l.type] || l.type;
      na.partners.set(b, (na.partners.get(b) || new Set()).add(ka));
      nb.partners.set(a, (nb.partners.get(a) || new Set()).add(ka));
    }
  }
  for (const n of nodes.values()) {
    if (!n.sysW.size) n.src.systems.forEach(s => n.sysW.set(s, 1));
    n.systems = [...n.sysW.keys()];
    n.primary = [...n.sysW].sort((x, y) => y[1] - x[1])[0][0];
    n.deg = n.partners.size;
    if (n.type === "entity") { const b = sigBin(n.deg); n.size = b.s; n.fill = sysColor(n.primary); }
    else { const b = effBin(n.rows); n.size = b.r; n.fill = n.src.declared === false ? "#ffffff" : b.fill; }
  }
  const list = [...nodes.values()];
  return { nodes: list, edges: [...edges.values()], byId: nodes, sysIds: G.meta.sources.map(s => s.system_id),
           srcNodes: N, rowsById: new Map(G.rows.map(r => [r.id, r])) };
}

// ── layout ────────────────────────────────────────────────────────────────
async function layout(d, my) {
  if (MODE === "anatomy") return layoutAnatomy(d, my);
  const k = d.sysIds.length;
  // rough radius one system's cluster will take up, and a ring wide enough to keep them apart
  const clusterR = 26 * Math.sqrt(d.nodes.length / Math.max(1, k));
  const R = k > 1 ? clusterR * Math.max(1.5, (1.25 * k) / Math.PI) : 0;
  const start = k === 2 ? Math.PI : -Math.PI / 2;           // two systems sit side by side
  const anchor = new Map(d.sysIds.map((s, i) => {
    const a = start + (2 * Math.PI * i) / k;
    return [s, [R * Math.cos(a), R * Math.sin(a)]];
  }));
  for (const n of d.nodes) {                  // weighted toward every system the node takes part in
    let x = 0, y = 0, w = 0;
    for (const [s, c] of n.sysW) { const p = anchor.get(s); if (!p) continue; x += p[0] * c; y += p[1] * c; w += c; }
    n.ax = w ? x / w : 0; n.ay = w ? y / w : 0;
    if (n.systems.length > 1) { n.ax *= 0.55; n.ay *= 0.55; }   // shared nodes sit inside the ring
    n.x = n.ax + (Math.random() - 0.5) * clusterR * 1.5; n.y = n.ay + (Math.random() - 0.5) * clusterR * 1.5;
  }
  const links = d.edges.map(e => ({ source: e.a, target: e.b }));
  const sim = d3.forceSimulation(d.nodes).stop()
    .force("link", d3.forceLink(links).id(n => n.id).distance(40).strength(0.03))
    .force("charge", d3.forceManyBody().strength(n => -30 - n.size * 6).distanceMax(clusterR * 2.2))
    .force("collide", d3.forceCollide(n => n.size + 2.2))
    .force("x", d3.forceX(n => n.ax).strength(n => (n.systems.length > 1 ? 0.02 : 0.045)))
    .force("y", d3.forceY(n => n.ay).strength(n => (n.systems.length > 1 ? 0.02 : 0.045)));
  if (!(await runSim(sim, d, my))) return;
  // where to write each system's name: the middle of its own (unshared) nodes
  d.clusterLabels = d.sysIds.map(s => {
    const own = d.nodes.filter(n => n.primary === s && n.systems.length === 1);
    const pts = own.length ? own : d.nodes.filter(n => n.primary === s);
    const ys = pts.map(n => n.y).sort(d3.ascending);
    return { text: SYS.get(s) ? SYS.get(s).short : s, x: d3.mean(pts, n => n.x) || 0, y: (d3.quantileSorted(ys, 0.06) ?? 0) - 18,
             color: d3.color(sysColor(s)).darker(0.6) };
  });
  finish(d);
}

async function runSim(sim, d, my) {
  const total = d.nodes.length > 1800 ? 260 : 320;
  for (let i = 0; i < total; i++) {
    sim.tick();
    if (i % 40 === 0) { setStatus(`Laying out ${d.nodes.length} nodes… ${Math.round((100 * i) / total)}%`); await nextFrame(); if (my !== token) return false; }
  }
  for (const e of d.edges) { e.A = d.byId.get(e.a); e.B = d.byId.get(e.b); }
  return true;
}

// ── anatomy layout ───────────────────────────────────────────────────────
const NOT_LOCALIZED = { label: "Not localized", x: 0.66, y: 0.86 };
function anchorIndex(id) {
  const m = /^UBERON:0*(\d+)$/.exec(id || "");
  if (!m || !ANAT) return null;
  const a = ANAT.map[m[1]];
  return a === undefined ? null : a;
}
async function layoutAnatomy(d, my) {
  const organs = new Map();
  const organ = (key, def) => {
    // (not fx/fy: d3 reads those as "pin this node here")
    if (!organs.has(key)) organs.set(key, { key, label: def.label, mapX: def.x, mapY: def.y, fine: new Map(), members: new Set(), uberon: def.id || null });
    return organs.get(key);
  };
  // 1. effectors with an EffectorLocation
  for (const n of d.nodes) {
    n.locs = [];
    if (n.type !== "effector") continue;
    for (const l of n.src.locations || []) {
      const ai = anchorIndex(l.id);
      const o = ai === null ? organ("none", NOT_LOCALIZED) : organ("A" + ai, ANAT.anchors[ai]);
      const fkey = l.id || "label:" + (l.label || "");
      let f = o.fine.get(fkey);
      if (!f) { f = { key: fkey, id: l.id || null, labels: new Set(), members: new Set() }; o.fine.set(fkey, f); }
      f.labels.add(l.label || l.id);
      f.members.add(n.id); o.members.add(n.id);
      n.locs.push({ organ: o, fine: f, label: l.label, id: l.id });
    }
  }
  // 2. nodes without a location (signals, route-only places): follow the located cells they connect to
  const located = n => n.locs && n.locs.length;
  const weightTo = new Map();
  for (const e of d.edges) {
    for (const [p, q] of [[e.a, e.b], [e.b, e.a]]) {
      const P = d.byId.get(p), Q = d.byId.get(q);
      if (located(P) || !located(Q)) continue;
      if (!weightTo.has(p)) weightTo.set(p, new Map());
      weightTo.get(p).set(q, (weightTo.get(p).get(q) || 0) + e.w);
    }
  }
  const floating = d.nodes.filter(n => !located(n));
  for (const n of floating) if (!weightTo.has(n.id)) organ("none", NOT_LOCALIZED).members.add(n.id);

  // 3. place organ clusters: start from the body map, then push overlapping ones apart
  const nEff = d.nodes.filter(n => n.type === "effector").length;
  const S = 1500 * Math.max(1, Math.sqrt(nEff / 160));
  const ol = [...organs.values()].filter(o => o.members.size);
  for (const o of ol) {
    o.r = 22 + 17 * Math.sqrt(o.members.size * 1.8);
    o.bx = o.mapX * S; o.by = o.mapY * S * 1.15; o.x = o.bx; o.y = o.by;
  }
  const osim = d3.forceSimulation(ol).stop()
    .force("x", d3.forceX(o => o.bx).strength(0.25)).force("y", d3.forceY(o => o.by).strength(0.25))
    .force("collide", d3.forceCollide(o => o.r + 26).strength(0.9));
  for (let i = 0; i < 300; i++) osim.tick();
  // finer locations inside each organ
  for (const o of ol) {
    const fines = [...o.fine.values()].sort((a, b) => b.members.size - a.members.size);
    fines.forEach((f, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, fines.length);
      const rr = fines.length > 1 ? o.r * 0.5 : 0;
      f.x = o.x + rr * Math.cos(a); f.y = o.y + rr * Math.sin(a);
    });
  }
  // 4. node anchors
  for (const n of d.nodes) {
    if (located(n)) {
      n.ax = d3.mean(n.locs, l => l.fine.x); n.ay = d3.mean(n.locs, l => l.fine.y);
      n.organs = uniq(n.locs.map(l => l.organ.label));
      n.pull = n.locs.length > 1 ? 0.05 : 0.12;
    } else if (weightTo.has(n.id)) {
      let x = 0, y = 0, w = 0; const seen = new Map();
      for (const [q, c] of weightTo.get(n.id)) {
        const Q = d.byId.get(q); x += Q.ax * c; y += Q.ay * c; w += c;
        for (const l of Q.locs) seen.set(l.organ.label, (seen.get(l.organ.label) || 0) + c);
      }
      n.ax = x / w; n.ay = y / w;
      n.organs = [...seen].sort((a, b) => b[1] - a[1]).map(([o]) => o);
      n.pull = n.type === "entity" ? 0.03 : 0.06;
    } else {
      const o = organs.get("none"); n.ax = o.x; n.ay = o.y; n.organs = [o.label]; n.pull = 0.08;
    }
    n.x = n.ax + (Math.random() - 0.5) * 60; n.y = n.ay + (Math.random() - 0.5) * 60;
  }
  // signals and location-less cells take their anchor from located partners, so compute those second
  for (const n of floating) if (weightTo.has(n.id)) {
    let x = 0, y = 0, w = 0;
    for (const [q, c] of weightTo.get(n.id)) { const Q = d.byId.get(q); x += Q.ax * c; y += Q.ay * c; w += c; }
    n.ax = x / w; n.ay = y / w; n.x = n.ax + (Math.random() - 0.5) * 60; n.y = n.ay + (Math.random() - 0.5) * 60;
  }
  const links = d.edges.map(e => ({ source: e.a, target: e.b }));
  const sim = d3.forceSimulation(d.nodes).stop()
    .force("link", d3.forceLink(links).id(n => n.id).distance(36).strength(0.02))
    .force("charge", d3.forceManyBody().strength(n => -22 - n.size * 5).distanceMax(220))
    .force("collide", d3.forceCollide(n => n.size + 2))
    .force("x", d3.forceX(n => n.ax).strength(n => n.pull))
    .force("y", d3.forceY(n => n.ay).strength(n => n.pull));
  if (!(await runSim(sim, d, my))) return;

  d.organs = ol;
  d.clusterLabels = ol.map(o => {
    const pts = d.nodes.filter(n => o.members.has(n.id));
    const ys = pts.map(n => n.y).sort(d3.ascending);
    const top = ys.length ? Math.min(d3.quantileSorted(ys, 0.04), o.y - o.r * 0.4) : o.y;
    o.cx = d3.mean(pts, n => n.x) ?? o.x; o.cy = d3.mean(pts, n => n.y) ?? o.y;
    return { text: o.label, x: o.cx, y: top - 16, color: o.key === "none" ? "#9ca3af" : "#374151" };
  });
  d.subLabels = [];
  for (const o of ol) if (o.fine.size > 1) for (const f of o.fine.values()) {
    const pts = d.nodes.filter(n => f.members.has(n.id));
    d.subLabels.push({ text: [...f.labels].join(" / "), x: d3.mean(pts, n => n.x), y: d3.min(pts, n => n.y) - 10 });
  }
  finish(d);
}
const uniq = a => [...new Set(a)];

function finish(d) {
  d.hubs = d.nodes.filter(n => n.type === "entity").sort((a, b) => b.deg - a.deg).slice(0, 14);
  d.tree = d3.quadtree(d.nodes, n => n.x, n => n.y);
  d.edgeAlpha = Math.max(0.12, Math.min(0.32, 120 / Math.sqrt(d.edges.length) / 20));
  data = d;
  state.hover = state.pinned = null; hideTip();
  setStatus("");
  setCounts(`${d.nodes.filter(n => n.type === "effector").length} effectors · ${d.nodes.filter(n => n.type === "entity").length} signals / objects · ${d.edges.length} links`);
  buildLegend();
  fit(0);
}

// ── drawing ───────────────────────────────────────────────────────────────
function resize() {
  DPR = window.devicePixelRatio || 1;
  W = stage.clientWidth; H = stage.clientHeight;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  draw();
}
let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); }); } }

function curve(e) {
  const a = e.A, b = e.B;
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y;
  const bend = 0.18;                                       // every edge bows the same way, as in the reference
  ctx.moveTo(a.x, a.y);
  ctx.quadraticCurveTo(mx - dy * bend, my + dx * bend, b.x, b.y);
}

function paint() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!data) return;
  const k = transform.k;
  ctx.setTransform(DPR * k, 0, 0, DPR * k, DPR * transform.x, DPR * transform.y);
  const focus = state.pinned || state.hover;
  const near = focus ? new Set([focus.id, ...focus.partners.keys()]) : null;

  // edges, grouped by system colour
  ctx.lineWidth = Math.max(0.35, 0.7 / k);
  const bySys = d3.group(data.edges, e => e.sys);
  for (const [s, list] of bySys) {
    ctx.strokeStyle = sysColor(s);
    ctx.globalAlpha = focus ? 0.035 : data.edgeAlpha;
    ctx.beginPath(); for (const e of list) curve(e); ctx.stroke();
  }
  if (focus) {
    ctx.lineWidth = Math.max(0.8, 1.6 / k);
    for (const [s, list] of bySys) {
      const mine = list.filter(e => e.a === focus.id || e.b === focus.id);
      if (!mine.length) continue;
      ctx.strokeStyle = sysColor(s); ctx.globalAlpha = 0.9;
      ctx.beginPath(); for (const e of mine) curve(e); ctx.stroke();
    }
  }

  // nodes: circles (cells) under squares (signals), small before large
  const order = data.nodes.slice().sort((a, b) => (a.type === b.type ? a.size - b.size : a.type === "effector" ? -1 : 1));
  for (const n of order) {
    ctx.globalAlpha = near && !near.has(n.id) ? 0.12 : 0.95;
    ctx.fillStyle = n.fill;
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.size, 0, 2 * Math.PI);
    ctx.fill();
    if (n.type === "entity") { ctx.strokeStyle = "#1f2937"; ctx.lineWidth = Math.max(0.5, 0.9 / k); ctx.stroke(); }
    if (n.type === "effector" && n.src.declared === false) { ctx.strokeStyle = "#d1213b"; ctx.lineWidth = 0.8 / k; ctx.stroke(); }
    if (focus && n.id === focus.id) { ctx.strokeStyle = "#111827"; ctx.lineWidth = 2 / k; ctx.stroke(); }
  }
  ctx.globalAlpha = 1;

  // labels, in screen pixels
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.lineJoin = "round";
  // labels are placed in priority order; one that would overlap an earlier label is skipped
  const placed = [];
  const text = (str, x, y, px, weight, color, force) => {
    ctx.font = `${weight} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    const w = ctx.measureText(str).width / 2 + 2, h = px / 2 + 1;
    const box = [x - w, y - h, x + w, y + h];
    if (!force && placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
    placed.push(box);
    ctx.lineWidth = 3.5; ctx.strokeStyle = "rgba(255,255,255,0.92)"; ctx.strokeText(str, x, y);
    ctx.fillStyle = color; ctx.fillText(str, x, y);
  };
  const sx = x => transform.applyX(x), sy = y => transform.applyY(y);
  if (state.labels) {
    for (const L of data.clusterLabels) text(L.text, sx(L.x), sy(L.y), MODE === "anatomy" ? 12 : 13, 800, L.color);
    if (data.subLabels && k > 1.3) for (const L of data.subLabels) {
      const short = L.text.length > 34 ? L.text.slice(0, 33) + "…" : L.text;
      text(short, sx(L.x), sy(L.y), 10, 500, "#6b7280");
    }
    const zoomLabels = k > 1.8 ? data.nodes.filter(n => n.deg >= (k > 3 ? 1 : 4)) : [];
    const shown = new Set();
    for (const n of [...data.hubs, ...zoomLabels]) {
      if (shown.has(n.id) || (near && !near.has(n.id))) continue;
      shown.add(n.id);
      const x = sx(n.x), y = sy(n.y);
      if (x < -50 || y < -20 || x > W + 50 || y > H + 20) continue;
      text(n.label.length > 28 ? n.label.slice(0, 27) + "…" : n.label, x, y - Math.max(8, n.size * k) - 6, data.hubs.includes(n) ? 11 : 10, 600, "#1f2937");
    }
  }
  if (focus) {
    for (const id of near) {
      const n = data.byId.get(id); if (!n || n === focus) continue;
      text(n.label.length > 26 ? n.label.slice(0, 25) + "…" : n.label, sx(n.x), sy(n.y) - Math.max(7, n.size * k) - 6, 10, 600, "#1f2937");
    }
    text(focus.label, sx(focus.x), sy(focus.y) - Math.max(8, focus.size * k) - 8, 12.5, 800, "#111827", true);
  }
}

// ── zoom, hover, pin ──────────────────────────────────────────────────────
const zoom = d3.zoom().scaleExtent([0.05, 12]).on("zoom", e => { transform = e.transform; draw(); });
d3.select(canvas).call(zoom).on("dblclick.zoom", null);
function fit(ms) {
  if (!data || !data.nodes.length) return;
  const xs = data.nodes.map(n => n.x).sort(d3.ascending), ys = data.nodes.map(n => n.y).sort(d3.ascending);
  const q = 0.005, x0 = d3.quantileSorted(xs, q), x1 = d3.quantileSorted(xs, 1 - q), y0 = d3.quantileSorted(ys, q), y1 = d3.quantileSorted(ys, 1 - q);
  const padR = document.getElementById("panel").offsetWidth + 20;
  const k = Math.min(4, (W - 40 - padR) / Math.max(1, x1 - x0), (H - 50) / Math.max(1, y1 - y0)) * 0.95;
  const t = d3.zoomIdentity.translate((W - padR) / 2 + 10 - k * (x0 + x1) / 2, H / 2 + 8 - k * (y0 + y1) / 2).scale(k);
  d3.select(canvas).transition().duration(ms).call(zoom.transform, t);
}
function pick(mx, my) {
  if (!data) return null;
  const [x, y] = transform.invert([mx, my]);
  const n = data.tree.find(x, y, 14 / transform.k);
  if (!n) return null;
  const reach = n.size + 6 / transform.k;
  return Math.hypot(n.x - x, n.y - y) <= reach ? n : null;
}
canvas.addEventListener("mousemove", e => {
  if (state.pinned) return;
  const r = canvas.getBoundingClientRect(), n = pick(e.clientX - r.left, e.clientY - r.top);
  if (n !== state.hover) { state.hover = n; draw(); }
  if (n) showTip(n, e.clientX - r.left, e.clientY - r.top); else hideTip();
});
canvas.addEventListener("mouseleave", () => { if (!state.pinned) { state.hover = null; hideTip(); draw(); } });
canvas.addEventListener("click", e => {
  const r = canvas.getBoundingClientRect(), n = pick(e.clientX - r.left, e.clientY - r.top);
  if (n) pin(n); else unpin();
});
function pin(n) { state.pinned = n; state.hover = n; showTip(n); draw(); }
function unpin() { state.pinned = state.hover = null; hideTip(); draw(); }
document.addEventListener("keydown", e => { if (e.key === "Escape") unpin(); });
document.getElementById("tip-x").onclick = unpin;
tip.addEventListener("mousedown", e => e.stopPropagation());

function showTip(n, x, y) {
  const s = n.src, pinned = state.pinned === n;
  const sysLine = [...n.sysW].sort((a, b) => b[1] - a[1])
    .map(([id, c]) => `<span class="sw" style="background:${sysColor(id)}"></span>${esc(SYS.get(id) ? SYS.get(id).short : id)} <span class="more">${c}</span>`).join(" &nbsp; ");
  const partners = [...n.partners].sort((a, b) => data.byId.get(b[0]).deg - data.byId.get(a[0]).deg);
  const shown = pinned ? partners : partners.slice(0, 10);
  const list = shown.map(([id, kinds]) => `<div class="row">${esc(data.byId.get(id).label)} <span class="more">${esc([...kinds].join(", "))}</span></div>`).join("");
  const extra = pinned ? pinnedDetails(n) : "";
  tipBody.innerHTML =
    `<div class="t">${n.type === "entity" ? "Signal / object" : s.declared === false ? "Location (not listed as an effector)" : "Effector"}</div>` +
    `<div class="h">${esc(n.label)}</div>` +
    (n.type === "effector" && s.ontology_id ? `<div class="id">${esc(s.ontology_id)}</div>` : "") +
    (n.type === "entity" && s.ontology && s.ontology.length ? `<div class="id">${s.ontology.slice(0, 3).map(o => esc(o.id || o.label)).join(" · ")}</div>` : "") +
    `<div class="row" style="margin:3px 0">${sysLine}</div>` +
    (MODE === "anatomy" ? anatomyLine(n) : "") +
    `<div class="row">${n.rows} table row${n.rows === 1 ? "" : "s"} · ${n.deg} connection${n.deg === 1 ? "" : "s"}</div>` +
    (list ? `<div class="sec">Connected to (${partners.length})</div>${list}` : "") +
    (partners.length > shown.length ? `<div class="more">+ ${partners.length - shown.length} more · click to see all</div>` : "") +
    extra +
    (pinned ? "" : `<div class="more" style="margin-top:4px">Click to pin · Esc to clear</div>`);
  tip.classList.toggle("pinned", pinned);
  tip.style.opacity = 1;
  if (pinned) {
    tip.style.right = (document.getElementById("panel").offsetWidth + 24) + "px";
    tip.scrollTop = 0;
    return;
  }
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x + 16, top = y - 10;
  if (left + w > W - 8) left = x - w - 16;
  if (top + h > H - 8) top = H - h - 8;
  tip.style.left = Math.max(8, left) + "px"; tip.style.top = Math.max(8, top) + "px";
}
function anatomyLine(n) {
  if (n.locs && n.locs.length) {
    return n.locs.map(l => {
      const others = [...l.fine.labels].filter(x => x !== l.label);
      return `<div class="row">📍 ${esc(l.label || "")}${l.id ? ` <span class="id">${esc(l.id)}</span>` : ""} → <b>${esc(l.organ.label)}</b>` +
        (others.length ? `<div class="more">this ID is also labelled “${esc(others.join("”, “"))}” in the tables</div>` : "") + `</div>`;
    }).join("");
  }
  if (n.organs && n.organs.length)
    return `<div class="row">${n.type === "entity" ? "Acts in" : "No EffectorLocation; placed by its partners in"}: ${esc(n.organs.slice(0, 5).join(", "))}${n.organs.length > 5 ? "…" : ""}</div>`;
  return `<div class="row">No EffectorLocation</div>`;
}
function hideTip() { tip.style.opacity = 0; tip.classList.remove("pinned"); }

// extra sections shown only in the pinned card: the table rows behind the node
function pinnedDetails(n) {
  const rowsById = data.rowsById;
  const rows = n.src.rows.map(id => rowsById.get(id)).filter(Boolean);
  if (!rows.length) return "";
  const N = data.srcNodes;
  const sentence = r => {
    if (r.process) return r.process;
    const e = N.get(r.effector), p = r.process_node && N.get(r.process_node);
    if (!p) return e ? e.label : "";
    return r.signal ? `${r.signal.name} ${r.effect || "affects"} ${e.label}: ${p.label}` : `${e.label} ${r.effect || "does"} ${p.label}`;
  };
  const sysShort = id => (SYS.get(id) ? SYS.get(id).short : id);
  const items = rows.map(r => `<div class="row">${esc(sentence(r))} <span class="more">${esc(sysShort(r.system))} r${r.sheet_row}</span></div>`).join("");
  const fpaths = new Map();
  rows.forEach(r => { const f = r.functions || []; if (f.length) fpaths.set(f.map(x => x.id || x.label).join(">"), f.map(x => esc(x.label || x.name) + (x.id ? ` <span class="id">${esc(x.id)}</span>` : "")).join(" › ")); });
  const fn = [...fpaths.values()].map(h => `<div class="row">${h}</div>`).join("");
  return `<div class="sec">Table rows (${rows.length})</div>${items}` + (fn ? `<div class="sec">Function hierarchy</div>${fn}` : "");
}

// ── search ────────────────────────────────────────────────────────────────
const q = document.getElementById("q"), qres = document.getElementById("qres");
function hay(n) {
  const s = n.src;
  return [n.label, s.ontology_id, ...(s.aliases || []), ...(s.names || []), ...((s.ontology || []).map(o => o.id + " " + (o.label || "")))]
    .filter(Boolean).join(" | ").toLowerCase();
}
function search(text) {
  const t = text.trim().toLowerCase();
  qres.innerHTML = "";
  if (!t || !data) { qres.style.display = "none"; return []; }
  if (data.organs) for (const o of data.organs.filter(o => o.label.toLowerCase().includes(t) || [...o.fine.values()].some(f => [...f.labels].join(" ").toLowerCase().includes(t) || (f.id || "").toLowerCase().includes(t))).slice(0, 4)) {
    const el = document.createElement("div");
    el.innerHTML = `<i style="background:#e5e7eb;border-radius:3px"></i>${esc(o.label)}<span class="sub">Organ cluster · ${o.members.size} nodes</span>`;
    el.addEventListener("mousedown", e => { e.preventDefault(); goToOrgan(o); });
    qres.appendChild(el);
  }
  const hits = data.nodes.filter(n => hay(n).includes(t))
    .sort((a, b) => (a.label.toLowerCase().startsWith(t) ? 0 : 1) - (b.label.toLowerCase().startsWith(t) ? 0 : 1) || b.deg - a.deg)
    .slice(0, 15);
  qres.style.display = "block";
  if (!hits.length) { if (!qres.children.length) qres.innerHTML = `<div class="sub" style="cursor:default">No match in the systems shown.</div>`; return []; }
  for (const n of hits) {
    const el = document.createElement("div");
    const sw = n.type === "entity" ? `<i class="ring" style="background:${n.fill}"></i>` : `<i style="background:${n.fill === "#ffffff" ? "#fff;box-shadow:inset 0 0 0 1.2px #d1213b" : n.fill}"></i>`;
    const sub = (n.type === "entity" ? "Signal / object" : "Effector") + " · " + n.systems.map(s => (SYS.get(s) ? SYS.get(s).short : s)).join(", ");
    el.innerHTML = `${sw}${esc(n.label)}<span class="sub">${esc(sub)}</span>`;
    el.addEventListener("mousedown", e => { e.preventDefault(); goTo(n); });
    qres.appendChild(el);
  }
  return hits;
}
q.addEventListener("input", () => search(q.value));
q.addEventListener("keydown", e => { if (e.key === "Enter") { const h = search(q.value); if (h.length) goTo(h[0]); } if (e.key === "Escape") { qres.style.display = "none"; q.blur(); } });
q.addEventListener("blur", () => { qres.style.display = "none"; });
function goToOrgan(o) {
  qres.style.display = "none"; q.value = o.label; unpin();
  const pts = data.nodes.filter(n => o.members.has(n.id));
  const [x0, x1] = d3.extent(pts, n => n.x), [y0, y1] = d3.extent(pts, n => n.y);
  const padR = document.getElementById("panel").offsetWidth + 40;
  const k = Math.min(6, (W - padR - 80) / Math.max(60, x1 - x0), (H - 120) / Math.max(60, y1 - y0));
  d3.select(canvas).transition().duration(650)
    .call(zoom.transform, d3.zoomIdentity.translate((W - padR) / 2 - k * (x0 + x1) / 2, H / 2 - k * (y0 + y1) / 2).scale(k));
}
function goTo(n) {
  qres.style.display = "none"; q.value = n.label;
  const k = Math.max(transform.k, 2.2);
  const panelW = document.getElementById("panel").offsetWidth + 360;    // keep clear of the panel and the pinned card
  const cx = (W - panelW) / 2, cy = H / 2;
  d3.select(canvas).transition().duration(650)
    .call(zoom.transform, d3.zoomIdentity.translate(cx - k * n.x, cy - k * n.y).scale(k))
    .on("end", () => pin(n));
}

// ── controls, legend ──────────────────────────────────────────────────────
function setStatus(t) { statusEl.textContent = t; }
function setCounts(t) { document.getElementById("counts").textContent = t; }
function setSrc(html, warn) { const el = document.getElementById("src"); el.innerHTML = html; el.classList.toggle("warn", !!warn); }

function renderPicker() {
  const box = d3.select("#sys");
  const rows = box.selectAll("label").data(SYSTEMS, d => d.id).join(enter => {
    const l = enter.append("label");
    l.append("input").attr("type", "checkbox").on("change", function (e, d) {
      this.checked ? state.selected.add(d.id) : state.selected.delete(d.id);
      clearTimeout(renderPicker.t); renderPicker.t = setTimeout(() => load(), 400);
    });
    l.append("i").style("background", d => sysColor(d.id));
    l.append("span").text(d => d.short);
    l.append("span").attr("class", "n");
    return l;
  });
  rows.select("input").property("checked", d => state.selected.has(d.id));
  rows.select(".n").each(function (d) {
    const st = sysState.get(d.id), el = d3.select(this).classed("err", false).attr("title", null).text("");
    if (!st || !state.selected.has(d.id)) return;
    if (st.busy) el.text("…");
    else if (st.error) el.classed("err", true).text("⚠").attr("title", "Could not load:\n" + st.error);
    else if (st.rows != null) el.text(st.rows);
  });
}
d3.selectAll("#picker .acts a").on("click", function (e) {
  e.preventDefault();
  const how = this.dataset.sel;
  state.selected = new Set(how === "all" ? SYSTEMS.map(s => s.id) : how === "default" ? CFG.defaultSystems : []);
  renderPicker(); load();
});
document.getElementById("b-reset").onclick = () => { state.pinned = state.hover = null; hideTip(); fit(500); };
document.getElementById("b-labels").onclick = function () { state.labels = !state.labels; this.classList.toggle("off", !state.labels); draw(); };
function syncUrl() {
  const ids = [...state.selected];
  const p = new URLSearchParams(location.search);
  if (ids.length === SYSTEMS.length) p.delete("systems"); else p.set("systems", ids.join(","));
  const qs = p.toString();
  history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  const qs2 = ids.length ? "?systems=" + ids.join(",") : "";
  for (const [id, page] of [["to-network", "index.html"], ["to-constellation", "constellation.html"], ["to-anatomy", "anatomy.html"], ["to-temporal", "temporal.html"], ["to-spatial", "spatial.html"]]) {
    const el = document.getElementById(id); if (el) el.href = page + qs2;
  }
}

function buildLegend() {
  const shown = data ? data.sysIds : [];
  document.getElementById("lg-sys").innerHTML = shown.map(s =>
    `<span><i class="sq" style="width:10px;height:10px;background:${sysColor(s)}"></i>${esc(SYS.get(s) ? SYS.get(s).short : s)}</span>`).join("");
  document.getElementById("lg-eff").innerHTML = EFF_BINS.map(b =>
    `<span><i class="ci" style="width:${b.r * 2}px;height:${b.r * 2}px;background:${b.fill}"></i>${b.label} rows</span>`).join("") +
    `<span><i class="ci" style="width:9px;height:9px;background:#fff;border:1px solid #d1213b"></i>route location only</span>`;
  document.getElementById("lg-sig").innerHTML = SIG_BINS.map(b =>
    `<span><i class="sq" style="width:${b.s * 2}px;height:${b.s * 2}px"></i>${b.label}</span>`).join("");
}

// ── start ─────────────────────────────────────────────────────────────────
window.addEventListener("resize", () => { resize(); });
resize();
const asked = (params.get("systems") || "").split(",").map(s => s.trim()).filter(id => SYS.has(id));
state.selected = new Set(asked.length ? asked : SYSTEMS.map(s => s.id));
renderPicker();
load({ landing: !asked.length });
})();

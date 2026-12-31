/* Whole Person Physiome: scale rings (temporal.html and spatial.html)
 *
 * One node sits at the centre; every node within N steps is placed on a ring by scale.
 * The search itself is in wpp-scales.js; this file loads tables, lays out the rings and
 * fills in the explanation below them. The page sets window.RINGS_KIND to "time" or "space".
 *
 * Address bar: ?systems=id,id &center=<node id> &dir=both|down|up &steps=1-8
 */
(() => {
"use strict";
const CFG = window.WPP_CONFIG, S = window.WPPScales;
const KIND = window.RINGS_KIND === "space" ? "space" : "time";
const LEVELS = S.SCALES[KIND].levels, UNKNOWN = LEVELS.length;
const SYSTEMS = CFG.systems.map(([name, folder, file]) => ({
  id: folder, name, short: name.replace(/ System$/, ""),
  urls: [`${CFG.cdnBase}/${folder}/draft/assets/${file}`, CFG.localBase ? `${CFG.localBase}/${file}` : null].filter(Boolean),
}));
const SYS = new Map(SYSTEMS.map(s => [s.id, s]));
const DEFAULT_CENTRE = "cardiac muscle cell";
const SUGGEST = ["cardiac muscle cell", "hepatocyte", "smooth muscle cell", "sinoatrial node", "type B cell of pancreas"];
const COLOR = { effector: "#BB0A1E", process: "#0072B2", entity: "#64748b" };
const TYPE = { effector: "Effector", process: "Behavior", entity: "Signal / object" };

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = s => String(s ?? "").toLowerCase().trim();
const effClass = e => (/increas/.test(e || "") ? "inc" : /decreas/.test(e || "") ? "dec" : "oth");
const levelName = (kind, r) => (S.SCALES[kind].levels[r] || { key: "not recorded" }).key;
const rangeName = (kind, lo, hi) => (hi > lo && hi < S.unknownRank(kind) ? `${levelName(kind, lo)} to ${levelName(kind, hi)}` : levelName(kind, lo));
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

const params = new URLSearchParams(location.search);
const state = {
  systems: new Set(), centre: null, wanted: params.get("center"),
  dir: ["both", "down", "up"].includes(params.get("dir")) ? params.get("dir") : "both",
  steps: Math.min(8, Math.max(1, +params.get("steps") || 3)),
  cells: true, tails: true, pinned: null, cell: null, all: false,
};
let G = null, ix = null, options = [], items = new Map(), centreItem = null;

// ── tables ─────────────────────────────────────────────────────────────────
const cache = new Map(), status = new Map();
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
async function load(landing) {
  const my = ++token, ids = SYSTEMS.map(s => s.id).filter(id => state.systems.has(id));
  if (!ids.length) { G = null; clear(); say("Choose at least one system."); drawSystems(); return; }
  ids.forEach(id => status.set(id, { busy: true })); drawSystems();
  say(`Loading ${plural(ids.length, "table")}…`);
  const res = await Promise.allSettled(ids.map(fetchTable));
  if (my !== token) return;
  const ok = [], okIds = [], bad = [];
  res.forEach((r, i) => { if (r.status === "fulfilled") { ok.push(r.value); okIds.push(ids[i]); } else { bad.push(ids[i]); status.set(ids[i], { err: r.reason.message }); } });
  let graph = null;
  if (ok.length) {
    graph = WPP.buildGraph(ok);
    graph.meta.sources.forEach((s, i) => status.set(okIds[i], { rows: s.n_rows }));
    const when = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    source(bad.length ? `Live tables fetched ${when}. ${plural(bad.length, "table")} could not be loaded (⚠).` : `Live tables from the WPP CDN, fetched ${when}.`, bad.length);
  } else if (landing && CFG.snapshot) {
    try {
      graph = await (await fetch(CFG.snapshot)).json();
      state.systems = new Set(graph.meta.sources.map(s => s.system_id));
      graph.meta.sources.forEach(s => status.set(s.system_id, { rows: s.n_rows }));
      source(`The live tables could not be reached, so this is the saved copy from ${esc((graph.meta.generated || "").slice(0, 10))}.`, true);
    } catch (e) { /* reported below */ }
  }
  if (my !== token) return;
  drawSystems();
  if (!graph) { G = null; clear(); say("None of the selected tables could be loaded. Check your connection, then tick a system again."); return; }
  G = graph; ix = S.prepare(G);
  const odd = [...ix.unrecognised[KIND].keys()];
  if (odd.length) source($("source").innerHTML + ` Scale values not recognized: ${esc(odd.slice(0, 5).join(", "))}. Those steps count as not recorded.`, true);
  buildOptions();
  const keep = state.centre && options.find(o => o.key === state.centre.key);
  const asked = state.wanted && options.find(o => o.key === state.wanted);
  const next = asked || keep || SUGGEST.map(byLabel).find(Boolean) || options.find(o => o.type === "effector") || options[0];
  if (state.wanted && !asked) source($("source").innerHTML + " The node in this link is not in the selected systems, so another one is shown.", true);
  state.wanted = null;
  setCentre(next);
}
const byLabel = l => options.find(o => o.type === "effector" && norm(o.label) === norm(l));

// ── what can be at the centre ──────────────────────────────────────────────
function buildOptions() {
  const shared = new Map();
  options = [];
  for (const n of G.nodes) {
    if (n.type === "process") {
      const e = ix.nodes.get(n.effector);
      options.push({ key: n.id, type: "process", ids: [n.id], label: n.label, sub: e.label, hay: norm([n.label, e.label, n.behavior_id, ...(e.aliases || [])].join(" | ")) });
      if (!shared.has(n.shared_key)) shared.set(n.shared_key, []);
      shared.get(n.shared_key).push(n);
    } else {
      const deg = (ix.performs.get(n.id) || []).length + ix.out.get(n.id).length + ix.inn.get(n.id).length;
      if (deg) options.push({ key: n.id, type: n.type, ids: [n.id], label: n.label, sub: n.type === "effector" ? n.ontology_id || "" : "", deg,
        hay: norm([n.label, n.ontology_id, ...(n.aliases || []), ...(n.names || []), ...(n.ontology || []).map(o => o.id + " " + o.label)].join(" | ")) });
    }
  }
  for (const [k, ps] of shared) if (ps.length > 1)
    options.push({ key: k, type: "process", ids: ps.map(p => p.id), label: ps[0].label, sub: `any of ${ps.length} effectors`, hay: norm(ps[0].label), deg: 99 });
}
function drawTry() {
  $("try").innerHTML = "Try:<br>" + SUGGEST.map(byLabel).filter(o => o && o !== state.centre).slice(0, 4).map(o => `<button data-key="${esc(o.key)}">${esc(o.label)}</button>`).join("<br>");
}
function setCentre(o) {
  if (!o) { say("No nodes to show."); return; }
  state.centre = o; state.pinned = null; state.cell = null; state.all = false;
  $("q").value = ""; $("hits").innerHTML = "";
  update();
}

// ── search -> items ────────────────────────────────────────────────────────
function collect(kind) {
  const found = S.search(ix, state.centre, kind, { direction: state.dir, maxSteps: state.steps });
  const out = new Map();
  for (const [id, s] of found) out.set(id, { id, node: ix.nodes.get(id), rank: s.rank, hi: s.hi, steps: s.steps, dirs: s.dirs, state: s, parent: s.prev.id, edge: s.edge, of: [] });
  // the cells that perform each behavior ride along on that behavior's ring
  const centre = new Set(state.centre.ids);
  const add = (pid, base) => {
    const e = ix.performer.get(pid); if (!e || centre.has(e.source)) return;
    const had = out.get(e.source);
    if (had && had.of.length === 0) return;                    // already reached by a route of its own
    if (had) { had.of.push(pid); if (base.rank < had.rank || (base.rank === had.rank && base.steps < had.steps)) Object.assign(had, base, { parent: pid }); return; }
    out.set(e.source, Object.assign({ id: e.source, node: ix.nodes.get(e.source), edge: e, state: null, of: [pid] }, base, { parent: pid }));
  };
  if (state.centre.type === "process") for (const id of state.centre.ids) { const e = ix.performer.get(id); add(id, { rank: e[kind].lo, hi: e[kind].hi, steps: 1, dirs: [] }); }
  for (const s of found.values()) if (ix.nodes.get(s.id).type === "process") add(s.id, { rank: s.rank, hi: s.hi, steps: s.steps, dirs: s.dirs });
  return out;
}
/** the route to any item, including cells that ride along on a behavior */
function routeOf(it, all) {
  if (it.state) return S.route(it.state);
  const p = all.get(it.parent), first = p && p.state ? S.route(p.state) : [];
  return first.concat({ from: it.parent, to: it.id, edge: it.edge, member: true });
}
const cellOf = n => (n.type === "process" ? ix.nodes.get(n.effector).label : "");
const full = n => (n.type === "process" ? `${n.label} (${cellOf(n)})` : n.label);
const nameAt = id => (state.centre.ids.includes(id) ? state.centre.label : full(ix.nodes.get(id)));

let other = new Map();
function update() {
  if (!G || !state.centre) return;
  syncUrl();
  items = collect(KIND); other = collect(KIND === "time" ? "space" : "time");
  drawTry();
  $("steps").value = state.steps; $("stepsout").textContent = plural(state.steps, "step");
  document.querySelectorAll("#dir button").forEach(b => b.setAttribute("aria-pressed", b.dataset.dir === state.dir));
  const shown = [...items.values()].filter(i => state.cells || !i.of.length);
  $("heading").innerHTML = `<div class="h">${esc(state.centre.label)}</div><div class="s">${state.centre.sub ? esc(state.centre.sub) + "<br>" : ""}${plural(shown.length, "node")} within ${plural(state.steps, "step")}</div>`;
  document.title = `${state.centre.label}: ${KIND === "time" ? "temporal" : "spatial"} rings, Whole Person Physiome`;
  say(shown.length ? "" : "Nothing is linked to this node in the direction you chose. Try both directions, more steps, or another system.");
  layout(shown); draw(shown); hideCard();
  drawExample(); drawBoth();
}

// ── layout: bands sized to their contents, nodes spread inside their band ──────────────
const wrap = (s, n = 19) => {
  const lines = [""];
  for (const w of s.split(" ")) { const l = lines[lines.length - 1]; if (l && (l + " " + w).length > n) lines.push(w); else lines[lines.length - 1] = l ? l + " " + w : w; }
  if (lines.length > 2) { lines.length = 2; lines[1] = lines[1].slice(0, n - 1) + "…"; }
  return lines;
};
let bands = [], R = 100;
const CARD = 344;                                               // room kept for the docked card
const freeWidth = () => $("stage").clientWidth - (state.pinned && window.innerWidth > 860 ? CARD : 0);
const fitScale = () => Math.min(1.5, (Math.min(freeWidth(), $("stage").clientHeight) / 2 - 12) / R);
/** Labels stay a readable size on screen, so if the rings must shrink to fit, lay out again with room for larger labels. */
function layout(list) {
  arrange(list, 1);
  for (let i = 0, q = 1; i < 2; i++) { const need = Math.min(1.7, 1 / fitScale()); if (need < q * 1.06) break; q = need; arrange(list, q); }
}
function arrange(list, q) {
  const deg = id => ix.out.get(id).length + ix.inn.get(id).length;
  const dense = list.length > 130;
  for (const it of list) {
    it.r = Math.min(10, 4.5 + 0.9 * Math.sqrt(deg(it.id) + (ix.performs.get(it.id) || []).length));
    const dot = it.r * Math.min(q, 1.6);
    it.lines = wrap(it.node.label);
    it.w = Math.max(...it.lines.map(l => l.length)) * (dense ? 3.4 : 5.7 * q) + 10; it.h = 2 * dot + (dense ? 9 : it.lines.length * 12 * q) + 8;
    it.off = it.h / 2 - dot;                                  // box centre sits below the circle's centre
  }
  // order around the circle: children next to their parent
  const kids = new Map(), seen = new Set(), shown = new Set(list.map(i => i.id));
  for (const it of list) { const p = shown.has(it.parent) ? it.parent : "centre"; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(it); }
  let slot = 0; const total = list.length || 1;
  (function walk(k) {
    for (const it of (kids.get(k) || []).sort((a, b) => a.rank - b.rank || (a.dirs[0] || "").localeCompare(b.dirs[0] || "") || a.node.label.localeCompare(b.node.label))) {
      if (seen.has(it.id)) continue; seen.add(it.id);
      const s0 = slot; walk(it.id); if (slot === s0) slot++;
      it.a = (s0 + slot - 1) / 2;
    }
  })("centre");
  for (const it of list) if (!seen.has(it.id)) it.a = slot++;  // only if two routes point at each other
  const span = Math.max(slot, 1);
  for (const it of list) it.th = -Math.PI / 2 + 0.16 + ((it.a + 0.5) / span) * (2 * Math.PI - 0.32);

  const known = list.filter(i => i.rank < UNKNOWN), top = d3.max(known, i => (i.hi < UNKNOWN ? i.hi : i.rank));  // include the slow end of ranges
  const ranks = d3.range(0, (top ?? -1) + 1); if (known.length < list.length) ranks.push(UNKNOWN);
  for (let grow = 1.75; grow < 6; grow *= 1.22) {
    let r = 58; bands = [];
    for (const k of ranks) {
      const mine = list.filter(i => i.rank === k), area = d3.sum(mine, i => i.w * i.h) * grow;
      const t = mine.length ? Math.max(dense ? 60 : 78, Math.sqrt(r * r + area / Math.PI) - r) : 30 * q;
      bands.push({ rank: k, r0: r, r1: r + t, n: mine.length, s0: d3.min(mine, i => i.steps), s1: d3.max(mine, i => i.steps) }); r += t;
    }
    R = r;
    if (relax(list, q) < 0.02 * total + 0.5) break;
  }
}
/** Keep the tree order around the ring, but open up nodes that would sit on top of each other. */
function spreadAngles(mine, b) {
  if (mine.length < 2) return;
  mine.sort((a, c) => a.th - c.th);
  const mid = (b.r0 + b.r1) / 2, rows = Math.max(1, Math.min(1.3 * (b.s1 - b.s0 + 1), Math.floor((b.r1 - b.r0) / 60))), n = mine.length;
  const gap = (i, j) => Math.min((1.8 * Math.PI) / n, (mine[i].w + mine[j].w) / 2 / mid / rows), th = mine.map(i => i.th);
  for (let t = 0; t < 200; t++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, d = th[j] - th[i] + (j ? 0 : 2 * Math.PI), need = gap(i, j) - d;
    if (need > 0) { th[i] -= need / 2; th[j] += need / 2; }
  }
  mine.forEach((it, i) => { const r = Math.hypot(it.tx, it.ty); it.x = it.tx = r * Math.cos(th[i]); it.y = it.ty = r * Math.sin(th[i]); });
}
function relax(list, q) {
  const band = new Map(bands.map(b => [b.rank, b]));
  const tags = bands.map(b => ({ x: 0, y: -(b.r1 - 11 * q), w: 118 * q, h: 22 * q, off: 0, fixed: true }));
  for (const it of list) {
    const b = band.get(it.rank), f = b.n > 6 && b.s1 > b.s0 ? 0.16 + 0.68 * ((it.steps - b.s0) / (b.s1 - b.s0)) : 0.5, r = b.r0 + (b.r1 - b.r0) * f;
    it.x = it.tx = r * Math.cos(it.th); it.y = it.ty = r * Math.sin(it.th);
  }
  for (const b of bands) spreadAngles(list.filter(i => i.rank === b.rank), b);
  const all = list.concat(tags); let left = 0;
  const ticks = list.length > 250 ? 140 : 320;
  for (let t = 0; t < ticks; t++) {
    const pull = 0.05 * (1 - t / ticks); left = 0;
    for (const it of list) { it.x += (it.tx - it.x) * pull; it.y += (it.ty - it.y) * pull; }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j]; if (a.fixed && b.fixed) continue;
      const dx = b.x - a.x, dy = b.y + b.off - a.y - a.off, ox = (a.w + b.w) / 2 - Math.abs(dx), oy = (a.h + b.h) / 2 - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      if (Math.min(ox, oy) > 3) left++;
      const fa = a.fixed ? 0 : b.fixed ? 1 : 0.5, fb = 1 - fa;
      if (ox < oy) { const s = (dx < 0 ? -1 : 1) * ox * 0.55; a.x -= s * fa; b.x += s * fb; }
      else { const s = (dy < 0 ? -1 : 1) * oy * 0.55; a.y -= s * fa; b.y += s * fb; }
    }
    for (const it of list) {                                   // never let a node leave its ring
      const b = band.get(it.rank), d = Math.hypot(it.x, it.y) || 1, lo = b.r0 + it.r + 4, hi = b.r1 - it.r - 5, c = Math.min(hi, Math.max(lo, d));
      if (c !== d) { it.x *= c / d; it.y *= c / d; }
    }
  }
  return left;
}

// ── drawing ────────────────────────────────────────────────────────────────
const svg = d3.select("#svg"), root = svg.append("g");
const gBand = root.append("g"), gTail = root.append("g"), gEdge = root.append("g"), gTag = root.append("g"), gNode = root.append("g");
const defs = svg.append("defs");
for (const [k, c] of [["inc", "#1b9e77"], ["dec", "#d95f02"], ["oth", "#7570b3"], ["io", "#7b8ba1"]]) {
  const m = defs.append("marker").attr("id", "m-" + k).attr("viewBox", "0 -5 10 10").attr("refX", k === "dec" ? 2 : 9).attr("markerWidth", 9).attr("markerHeight", 9).attr("markerUnits", "userSpaceOnUse").attr("orient", "auto");
  if (k === "dec") m.append("rect").attr("x", 0).attr("y", -5).attr("width", 2.6).attr("height", 10).attr("fill", c);
  else m.append("path").attr("d", "M0,-4L10,0L0,4Z").attr("fill", c);
}
let zk = 1, auto = true;                                        // auto: the view has not been moved by hand
const zoom = d3.zoom().scaleExtent([0.15, 5])
  .filter(e => (e.type === "wheel" ? e.ctrlKey || e.metaKey : !e.button))        // plain scrolling moves the page
  .on("zoom", e => { if (e.sourceEvent) auto = false; root.attr("transform", e.transform); if (Math.abs(zk - e.transform.k) > 1e-4) { zk = e.transform.k; labels(); } });
svg.call(zoom).on("dblclick.zoom", null).on("click", () => unpin());
function fit(ms) {
  const w = freeWidth(), h = $("stage").clientHeight, k = fitScale(), t = d3.zoomIdentity.translate(w / 2 + (state.pinned ? 0 : Math.min(60, Math.max(0, w / 2 - R * k - 20))), h / 2).scale(k);
  auto = true;
  if (ms) svg.transition().duration(ms).call(zoom.transform, t); else svg.interrupt().call(zoom.transform, t);
}
$("zin").onclick = () => { auto = false; svg.transition().duration(200).call(zoom.scaleBy, 1.35); };
$("zout").onclick = () => { auto = false; svg.transition().duration(200).call(zoom.scaleBy, 1 / 1.35); };
$("zfit").onclick = () => fit(350);

function draw(list) {
  const tint = d3.interpolateRgb("#ffffff", "#e9eef4");
  gBand.selectAll("circle").data(bands.slice().reverse(), b => b.rank).join("circle").order()
    .attr("class", b => "band" + (b.rank === UNKNOWN ? " unknown" : "")).attr("r", b => b.r1)
    .attr("fill", b => (b.rank === UNKNOWN ? "#fff" : tint((b.rank + 1) / (LEVELS.length + 1))));
  gTag.selectAll("text").data(bands, b => b.rank).join("text").attr("class", "bandlabel")
    .html(b => `${esc(levelName(KIND, b.rank))}<tspan> ${b.n || "none"}</tspan>`);

  centreItem = { id: "centre", centre: true, node: { type: state.centre.type, label: state.centre.label }, x: 0, y: 0, r: 17, lines: wrap(state.centre.label, 17), steps: 0, rank: -1 };
  const at = new Map(list.map(i => [i.id, i])); state.centre.ids.forEach(id => at.set(id, centreItem));
  const edges = list.map(it => {
    const p = at.get(it.parent) || centreItem, e = it.edge, member = it.of.length > 0;
    const away = member || e.source === it.parent;             // arrows follow the table, not the search
    return { key: it.id, it, from: away ? p : it, to: away ? it : p, member, e };
  });
  gEdge.selectAll("path").data(edges, d => d.key).join("path")
    .attr("class", d => "edge " + (d.member ? "member" : d.e.type === "regulates" ? effClass(d.e.effect) : "io"))
    .attr("marker-end", d => (d.member || d.e.type === "performs" ? null : `url(#m-${d.e.type === "regulates" ? effClass(d.e.effect) : "io"})`))
    .attr("d", path);
  const outer = new Map(bands.map(b => [b.rank, b]));
  gTail.selectAll("line").data(state.tails ? list.filter(i => i.hi > i.rank && i.hi < UNKNOWN && !i.of.length) : [], i => i.id).join("line").attr("class", "tail")
    .attr("stroke", i => COLOR[i.node.type])
    .each(function (i) {
      const d = Math.hypot(i.x, i.y), b = outer.get(i.hi), end = b ? (b.r0 + b.r1) / 2 : R + 14, k = Math.max(d + i.r, end) / d;
      d3.select(this).attr("x1", i.x).attr("y1", i.y).attr("x2", i.x * k).attr("y2", i.y * k);
    });
  const nodes = gNode.selectAll("g.node").data([centreItem, ...list], i => i.id).join(en => {
    const g = en.append("g").attr("tabindex", 0).attr("role", "button"); g.append("circle"); g.append("text"); return g;
  });
  nodes.attr("class", i => `node ${i.node.type}` + (i.centre ? " centre" : "") + (i.node.declared === false ? " undeclared" : ""))
    .attr("transform", i => `translate(${i.x},${i.y})`)
    .attr("aria-label", i => (i.centre ? `${i.node.label}, at the center` : `${full(i.node)}, ${rangeName(KIND, i.rank, i.hi)}`))
    .on("mouseenter", (e, i) => { if (!state.pinned && !i.centre) { focus(i); card(i, e); } })
    .on("mousemove", e => { if (!state.pinned) place(e); })
    .on("mouseleave", () => { if (!state.pinned) { focus(null); hideCard(); } })
    .on("click", (e, i) => { e.stopPropagation(); i.centre ? unpin() : pin(i); })
    .on("keydown", (e, i) => { if ((e.key === "Enter" || e.key === " ") && !i.centre) { e.preventDefault(); pin(i); } })
    .on("dblclick", (e, i) => { if (!i.centre) recentre(i.id); });
  nodes.select("circle").attr("r", i => i.r);
  focus(null); fit(0); labels();
}
function path(d) {
  const a = d.from, b = d.to, dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  const x1 = a.x + ux * a.r, y1 = a.y + uy * a.r, x2 = b.x - ux * (b.r + 3), y2 = b.y - uy * (b.r + 3), bow = Math.min(26, len * 0.1);
  return `M${x1},${y1}Q${(x1 + x2) / 2 - uy * bow},${(y1 + y2) / 2 + ux * bow} ${x2},${y2}`;
}
/** Text keeps a readable size on screen; where two labels would collide, the node nearer the centre keeps its label. */
let queued = false;
function labels() {
  if (queued) return; queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const px = Math.max(10.5, Math.min(30, 10.5 / zk)), tag = Math.max(12, Math.min(26, 12.5 / zk));
    gTag.selectAll("text").attr("font-size", tag).attr("y", b => -(b.r1 - tag * 1.25));
    const taken = bands.map(b => [-tag * 3.6, -b.r1, tag * 3.6, -(b.r1 - tag * 1.5)]);
    const grow = Math.max(1, Math.min(2, 0.95 / zk));           // dots shrink less than the rings do
    gNode.selectAll("g.node").each(function (i) {
      d3.select(this).select("circle").attr("r", i.r * grow);
      const f = i.centre ? px * 1.2 : px;
      d3.select(this).select("text").attr("font-size", f).selectAll("tspan").data(i.lines).join("tspan").attr("x", 0).attr("y", (_, n) => i.r * grow + f * (0.95 + n * 1.08)).text(l => l);
    }).filter(() => true).data().slice().sort((a, b) => a.steps - b.steps || b.r - a.r).forEach(i => {
      const f = i.centre ? px * 1.2 : px, w = Math.max(...i.lines.map(l => l.length)) * f * 0.5, y0 = i.y + i.r * grow, b = [i.x - w / 2, y0, i.x + w / 2, y0 + f * 1.1 * i.lines.length];
      i.hush = taken.some(t => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
      if (!i.hush) taken.push(b);
    });
    gNode.selectAll("g.node").classed("hush", i => i.hush);
  });
}

// ── hover, pin, card ───────────────────────────────────────────────────────
function focus(i) {
  root.classed("dim", !!i);
  const on = new Set(["centre"]);
  if (i) { on.add(i.id); routeOf(i, items).forEach(s => { on.add(s.to); on.add(s.from); }); if (state.pinned) items.forEach(o => { if (o.parent === i.id) on.add(o.id); }); }
  gNode.selectAll("g.node").classed("on", n => !!i && on.has(n.id)).classed("pinned", n => !!state.pinned && n.id === state.pinned);
  gEdge.selectAll("path").classed("on", d => !!i && on.has(d.key));
  gTail.selectAll("line").classed("on", d => !!i && d.id === i.id);
}
function pin(i) {
  if (i.of.length && !state.cells) { state.cells = true; $("cells").checked = true; update(); i = items.get(i.id); }
  state.pinned = i.id; focus(i); card(i); drawExample();
  $("stage").classList.add("has-card");
  const t = d3.zoomTransform(svg.node()), x = t.applyX(i.x), y = t.applyY(i.y), h = $("stage").clientHeight;
  if (auto) fit(250);
  else if (x > freeWidth() - 40 || x < 30 || y < 30 || y > h - 50)   // zoomed in by hand: just bring the node into view
    svg.transition().duration(250).call(zoom.transform, d3.zoomIdentity.translate(freeWidth() / 2 - i.x * t.k, h / 2 - i.y * t.k).scale(t.k));
}
function unpin() { const was = state.pinned; state.pinned = null; focus(null); hideCard(); if (was) { drawExample(); if (auto) fit(250); } }
function hideCard() { $("card").className = ""; $("stage").classList.remove("has-card"); }
document.addEventListener("keydown", e => { if (e.key === "Escape") unpin(); });
function recentre(id) { setCentre(options.find(o => o.key === id) || { key: id, type: ix.nodes.get(id).type, ids: [id], label: ix.nodes.get(id).label, sub: cellOf(ix.nodes.get(id)) }); }

const EDGE_TEXT = { route_from: "carries from", route_to: "carries to", input: "is used by", output: "produces", cargo: "carries", target: "acts on", performs: "performs" };
const stepText = s => `<b>${esc(nameAt(s.edge.source))}</b> ${esc(s.edge.type === "regulates" ? (s.edge.signal_state ? `(${s.edge.signal_state}) ` : "") + s.edge.effect : EDGE_TEXT[s.edge.type] || s.edge.type)} <b>${esc(nameAt(s.edge.target))}</b>`;
const rowRef = id => { const r = ix.rows.get(id); return r ? `${SYS.get(r.system) ? SYS.get(r.system).short : r.system} row ${r.sheet_row}` : ""; };
const scaleText = (kind, e) => (e[kind].text ? esc(e[kind].text) : "not recorded");

function card(i, ev) {
  const pinned = state.pinned === i.id, n = i.node, rt = routeOf(i, items), o = other.get(i.id), k2 = KIND === "time" ? "space" : "time";
  const loop = i.dirs.length === 2 && !(state.centre.type === "effector" && i.steps === 1);
  let h = `<button class="x" aria-label="Close">×</button><div class="kind"><i style="background:${COLOR[n.type]}"></i>${TYPE[n.type]}</div><h3>${esc(n.label)}</h3>`;
  if (n.type === "process") h += `<div>performed by ${esc(cellOf(n))}</div>`;
  if (n.ontology_id) h += `<div class="id">${esc(n.ontology_id)}</div>`;
  h += `<h4>${KIND === "time" ? "Time" : "Space"}: ${esc(rangeName(KIND, i.rank, i.hi))}</h4>`;
  if (o) h += `<div class="dim2">${k2 === "time" ? "Time" : "Space"}: ${esc(rangeName(k2, o.rank, o.hi))}</div>`;
  if (loop) h += `<div>Also linked in the other direction, so it is part of a loop through the center.</div>`;
  h += `<h4>Route from the center (${plural(rt.length, "step")})</h4><ul>` + rt.map(s => `<li>${stepText(s)}<br><span class="dim2">${scaleText(KIND, s.edge)}${pinned ? ", " + esc(rowRef(s.edge[KIND].row)) : ""}</span></li>`).join("") + `</ul>`;
  if (pinned) {
    h += `<button class="go">Put this at the center</button>`;
    const rows = n.rows.map(id => ix.rows.get(id)).filter(Boolean);
    h += `<h4>Table rows (${rows.length})</h4><ul>` + rows.slice(0, 40).map(r => {
      const e = ix.nodes.get(r.effector), p = r.process_node && ix.nodes.get(r.process_node);
      const t = r.process || (p ? (r.signal ? `${r.signal.name} ${r.effect || "affects"} ${p.label} in ${e.label}` : `${e.label} does ${p.label}`) : e.label);
      return `<li>${esc(t)}<br><span class="dim2">${esc(rowRef(r.id))}. TimeScale ${esc(r.time_scale || "blank")}; ${r.signal ? `SignalScale ${esc(r.signal_scale || "blank")}; ` : ""}EffectScale ${esc(r.effect_scale || "blank")}</span></li>`;
    }).join("") + `</ul>` + (rows.length > 40 ? `<div class="dim2">and ${rows.length - 40} more</div>` : "");
  } else h += `<div class="dim2" style="margin-top:6px">Click for table rows. Double-click to put it at the center.</div>`;
  const c = $("card"); c.innerHTML = h; c.className = "show" + (pinned ? " pinned" : ""); c.scrollTop = 0;
  if (pinned) { c.style.left = c.style.top = ""; c.querySelector(".x").onclick = unpin; c.querySelector(".go").onclick = () => recentre(i.id); }
  else if (ev) place(ev);
}
function place(e) {
  const c = $("card"), b = $("stage").getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
  c.style.left = Math.max(8, x + 18 + c.offsetWidth > b.width - 8 ? x - c.offsetWidth - 18 : x + 18) + "px";
  c.style.top = Math.max(8, Math.min(y - 20, b.height - c.offsetHeight - 8)) + "px";
}

// ── below the rings: worked example, both-scales grid, list ────────────────
function drawExample() {
  const box = $("example"); if (!G || !items.size) { box.innerHTML = ""; return; }
  let it = state.pinned && items.get(state.pinned);
  if (!it) {                                                   // pick a route whose steps differ, so the rule is visible
    const score = i => { const r = routeOf(i, items), v = r.map(s => s.edge[KIND].lo); return (i.of.length ? -50 : 0) + (i.rank === UNKNOWN ? -20 : 0) + new Set(v).size * 10 + (r.length === 3 ? 5 : r.length) + (r.some(s => s.edge.type === "regulates") ? 2 : 0); };
    it = [...items.values()].reduce((a, b) => (score(b) > score(a) ? b : a));
  }
  const rt = routeOf(it, items); let worst = -1;
  const rows = rt.map(s => { if (!s.member) worst = Math.max(worst, s.edge[KIND].lo); return `<tr><td>${stepText(s)}<br><span class="dim2">${esc(rowRef(s.edge[KIND].row))}</span></td><td>${scaleText(KIND, s.edge)}</td><td>${s.member && rt.length > 1 ? "same ring" : esc(levelName(KIND, s.member ? s.edge[KIND].lo : worst))}</td></tr>`; }).join("");
  box.innerHTML = `<h3>Example: ${esc(state.centre.label)} to ${esc(it.node.label)}</h3><div class="dim2">${state.pinned ? "The node you clicked" : "Click any node above to see its route here"}</div>` +
    `<table><thead><tr><th>Step</th><th>${KIND === "time" ? "TimeScale" : "Scale"}</th><th>${KIND === "time" ? "Slowest" : "Farthest"} so far</th></tr></thead><tbody>${rows}</tbody></table>` +
    `<div>So <b>${esc(it.node.label)}</b> sits in the <b>${esc(levelName(KIND, it.rank))}</b> ring.</div>`;
}
function drawBoth() {
  const T = KIND === "time" ? items : other, P = KIND === "time" ? other : items;
  const list = [...items.values()].filter(i => (state.cells || !i.of.length) && T.has(i.id) && P.has(i.id)).map(i => ({ i, t: T.get(i.id), s: P.get(i.id) }));
  const nT = S.unknownRank("time"), nS = S.unknownRank("space");
  const tr = [...new Set(list.map(x => x.t.rank))].sort(d3.ascending), sr = [...new Set(list.map(x => x.s.rank))].sort(d3.ascending);
  const ts = d3.range(0, (d3.max(tr.filter(r => r < nT)) ?? -1) + 1).concat(tr.includes(nT) ? [nT] : []), ss = d3.range(0, (d3.max(sr.filter(r => r < nS)) ?? -1) + 1).concat(sr.includes(nS) ? [nS] : []);
  const count = d3.rollup(list, v => v.length, x => x.t.rank + "," + x.s.rank), max = d3.max([...count.values()]) || 1;
  const shade = n => d3.interpolateRgb("#dcebf7", "#0b5a8c")(Math.sqrt(n / max));
  $("matrix").innerHTML = `<thead><tr><th></th>${ss.map(s => `<th scope="col">${levelName("space", s)}</th>`).join("")}</tr></thead><tbody>` + ts.map(t => `<tr><th scope="row">${levelName("time", t)}</th>` + ss.map(s => {
    const n = count.get(t + "," + s) || 0, k = t + "," + s;
    return `<td><button data-k="${k}" ${n ? "" : "disabled"} aria-pressed="${state.cell === k}" aria-label="${levelName("time", t)} and ${levelName("space", s)}: ${plural(n, "node")}" style="${n ? `background:${shade(n)};color:${Math.sqrt(n / max) > 0.5 ? "#fff" : "#1a202c"}` : ""}">${n || "0"}</button></td>`;
  }).join("") + "</tr>").join("") + "</tbody>";
  const sel = list.filter(x => !state.cell || x.t.rank + "," + x.s.rank === state.cell)
    .sort((a, b) => a.t.rank + a.s.rank - b.t.rank - b.s.rank || a.i.steps - b.i.steps || a.i.node.label.localeCompare(b.i.node.label));
  const cap = state.all ? sel.length : 25;
  const [ct, cs] = state.cell ? state.cell.split(",").map(Number) : [];
  $("listhead").innerHTML = `<b>${state.cell ? `${plural(sel.length, "node")} at ${levelName("time", ct)} and ${levelName("space", cs)}` : `All ${plural(sel.length, "node")}, closest on both scales first`}</b>` + (state.cell ? `<button class="linklike" id="clearcell">Show all</button>` : "");
  $("list").innerHTML = `<thead><tr><th>Node</th><th>Performed by</th><th>Time</th><th>Space</th><th>Steps</th></tr></thead><tbody>` + sel.slice(0, cap).map(x =>
    `<tr><td><span class="sw" style="background:${COLOR[x.i.node.type]}" title="${TYPE[x.i.node.type]}"></span><button class="linklike" data-id="${esc(x.i.id)}">${esc(x.i.node.label)}</button></td><td>${esc(cellOf(x.i.node))}</td><td>${esc(rangeName("time", x.t.rank, x.t.hi))}</td><td>${esc(rangeName("space", x.s.rank, x.s.hi))}</td><td class="num">${x.i.steps}</td></tr>`).join("") + "</tbody>";
  $("more").innerHTML = sel.length > cap ? `<button class="linklike">Show the other ${sel.length - cap}</button>` : "";
}
$("matrix").addEventListener("click", e => { const b = e.target.closest("button[data-k]"); if (b) { state.cell = state.cell === b.dataset.k ? null : b.dataset.k; state.all = false; drawBoth(); } });
$("listhead").addEventListener("click", e => { if (e.target.id === "clearcell") { state.cell = null; drawBoth(); } });
$("more").addEventListener("click", e => { if (e.target.closest("button")) { state.all = true; drawBoth(); } });
$("list").addEventListener("click", e => { const b = e.target.closest("button[data-id]"); if (b) { pin(items.get(b.dataset.id)); $("work").scrollIntoView({ behavior: "smooth" }); } });

// ── controls ───────────────────────────────────────────────────────────────
let sel = 0, hits = [];
function find() {
  const t = norm($("q").value); sel = 0;
  if (!t || !G) { hits = []; $("hits").innerHTML = ""; return; }
  const w = o => (norm(o.label) === t ? 0 : norm(o.label).startsWith(t) ? 1 : norm(o.label).includes(t) ? 2 : 3) * 10 + { effector: 0, process: 1, entity: 2 }[o.type];
  hits = options.filter(o => t.split(/\s+/).every(p => o.hay.includes(p))).sort((a, b) => w(a) - w(b) || (b.deg || 0) - (a.deg || 0) || a.label.localeCompare(b.label)).slice(0, 30);
  showHits();
}
function showHits() {
  $("hits").innerHTML = hits.length ? hits.map((o, i) => `<div data-i="${i}" class="${i === sel ? "sel" : ""}"><i style="background:${COLOR[o.type]}"></i>${esc(o.label)}<small>${TYPE[o.type]}${o.sub ? ", " + esc(o.sub) : ""}</small></div>`).join("") : `<div class="dim2">No match in the selected systems.</div>`;
  const el = $("hits").querySelector(".sel"); if (el) el.scrollIntoView({ block: "nearest" });
}
$("q").addEventListener("input", find);
$("q").addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (hits.length) { sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; showHits(); } }
  else if (e.key === "Enter" && hits[sel]) setCentre(hits[sel]);
  else if (e.key === "Escape") { $("hits").innerHTML = ""; }
});
$("q").addEventListener("blur", () => setTimeout(() => { $("hits").innerHTML = ""; }, 150));
$("hits").addEventListener("mousedown", e => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); setCentre(hits[+d.dataset.i]); } });
$("try").addEventListener("click", e => { const b = e.target.closest("button"); if (b) setCentre(options.find(o => o.key === b.dataset.key)); });
$("dir").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { state.dir = b.dataset.dir; state.pinned = state.cell = null; update(); } });
$("steps").addEventListener("input", e => { state.steps = +e.target.value; state.pinned = state.cell = null; update(); });
$("cells").addEventListener("change", e => { state.cells = e.target.checked; state.pinned = state.cell = null; update(); });
$("tails").addEventListener("change", e => { state.tails = e.target.checked; state.pinned = null; update(); });
let timer = null;
function drawSystems() {
  $("systems").innerHTML = SYSTEMS.map(s => {
    const st = state.systems.has(s.id) ? status.get(s.id) || {} : {};
    return `<label class="chk"><input type="checkbox" value="${s.id}" ${state.systems.has(s.id) ? "checked" : ""}>${esc(s.short)}<span class="n ${st.err ? "err" : ""}" title="${esc(st.err || "")}">${st.busy ? "…" : st.err ? "⚠" : st.rows ?? ""}</span></label>`;
  }).join("");
}
$("systems").addEventListener("change", e => { e.target.checked ? state.systems.add(e.target.value) : state.systems.delete(e.target.value); clearTimeout(timer); timer = setTimeout(load, 400); });
$("sysrow").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { state.systems = new Set(b.dataset.s === "all" ? SYSTEMS.map(s => s.id) : CFG.defaultSystems); load(); } });

function say(t) { $("message").textContent = t; }
function source(html, warn) { $("source").innerHTML = html; $("source").classList.toggle("warn", !!warn); }
function clear() { items = new Map(); bands = []; [gBand, gTail, gEdge, gTag, gNode].forEach(g => g.selectAll("*").remove()); $("heading").innerHTML = ""; $("example").innerHTML = ""; $("matrix").innerHTML = $("list").innerHTML = $("listhead").innerHTML = $("more").innerHTML = ""; hideCard(); }
function syncUrl() {
  const sys = "systems=" + SYSTEMS.map(s => s.id).filter(id => state.systems.has(id)).join(",");
  const mine = `?${sys}&center=${encodeURIComponent(state.centre.key)}&dir=${state.dir}&steps=${state.steps}`;
  try { history.replaceState(null, "", location.pathname + mine); } catch (e) { /* some browsers refuse this for pages opened from disk */ }
  document.querySelectorAll("#top nav a").forEach(a => { const page = a.getAttribute("href").split("?")[0]; a.href = page + (/temporal|spatial/.test(page) ? mine : "?" + sys); });
}
window.addEventListener("resize", () => { if (G) fit(0); });

const asked = (params.get("systems") || "").split(",").filter(id => SYS.has(id));
state.systems = new Set(asked.length ? asked : CFG.defaultSystems);
drawSystems(); load(!asked.length);
})();

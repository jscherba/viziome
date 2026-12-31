/* Whole Person Physiome: scale search
 *
 * Works on the graph made by wpp-parser.js. Given a centre (an effector, or a behavior), it finds
 * every node within N steps and says which scale ring each belongs to:
 *
 *     ring(node) = the slowest (or farthest) step on the best route from the centre
 *
 * "Best" means the route whose slowest step is fastest; ties go to the route with fewer steps.
 * This is the bottleneck (minimax) shortest path, limited to N steps.
 *
 * Which column gives a step its scale
 *     time    TimeScale of the table row(s) behind the edge
 *     space   SignalScale where a signal acts on a behavior; EffectScale everywhere else
 *
 * Works in the browser (window.WPPScales) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WPPScales = factory();
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

// Ring order, nearest first. `match` finds the word in a table cell; add spellings here if the page
// reports values it does not recognise.
const SCALES = {
  time: {
    column: "TimeScale",
    levels: [
      { key: "milliseconds", match: /\b(milli-?seconds?|msecs?|ms)\b/ },
      { key: "seconds",      match: /\b(seconds?|secs?|s)\b/ },
      { key: "minutes",      match: /\b(minutes?|mins?)\b/ },
      { key: "hours",        match: /\b(hours?|hrs?|h)\b/ },
      { key: "days",         match: /\b(days?)\b/ },
      { key: "weeks",        match: /\b(weeks?|wks?)\b/ },
      { key: "months",       match: /\b(months?)\b/ },
      { key: "years",        match: /\b(years?|yrs?|decades?)\b/ },
    ],
  },
  space: {
    column: "EffectScale / SignalScale",
    levels: [
      { key: "autocrine",   match: /\bautocrine\b/ },
      { key: "paracrine",   match: /\bparacrine\b/ },
      { key: "intra-organ", match: /\bintra[- ]?organ\b/ },
      { key: "circulatory", match: /\bcirculat(ory|ion)\b/ },
      { key: "systemic",    match: /\bsystemic\b/ },
    ],
  },
};
const unknownRank = kind => SCALES[kind].levels.length;        // one past the last ring

/** "minutes-hours" -> {lo: 2, hi: 3};  blank or unrecognised -> null */
function parseScale(kind, text) {
  if (!text) return null;
  const t = String(text).toLowerCase().replace(/milli-seconds/g, "milliseconds");
  let lo = null, hi = null;
  SCALES[kind].levels.forEach((lv, i) => { if (lv.match.test(t)) { if (lo === null) lo = i; hi = i; } });
  return lo === null ? null : { lo, hi };
}

/** Index the graph once; searches reuse it. */
function prepare(G) {
  const nodes = new Map(G.nodes.map(n => [n.id, n]));
  const rows = new Map(G.rows.map(r => [r.id, r]));
  const out = new Map(), inn = new Map();
  for (const id of nodes.keys()) { out.set(id, []); inn.set(id, []); }
  const unrecognised = { time: new Map(), space: new Map() };

  const cell = (kind, type, r) => (kind === "time" ? r.time_scale : type === "regulates" ? r.signal_scale : r.effect_scale);
  // For everything except a signal acting on a behavior, the behavior's own baseline ("does") rows
  // describe it best; its signal rows are used only when there is no baseline row.
  function scaleOf(kind, l) {
    let rs = l.rows.map(id => rows.get(id)).filter(Boolean);
    if (l.type !== "regulates") { const base = rs.filter(r => !r.signal); if (base.length) rs = base; }
    let best = null;
    for (const r of rs) {
      const txt = cell(kind, l.type, r), p = parseScale(kind, txt);
      if (txt && !p) unrecognised[kind].set(txt, (unrecognised[kind].get(txt) || 0) + 1);
      if (p && (!best || p.lo < best.lo || (p.lo === best.lo && p.hi < best.hi))) best = { lo: p.lo, hi: p.hi, text: txt, row: r.id };
    }
    return best || { lo: unknownRank(kind), hi: unknownRank(kind), text: null, row: rs[0] ? rs[0].id : l.rows[0] };
  }
  const performs = new Map(), performer = new Map();           // effector -> edges to its behaviors; behavior -> edge
  for (const l of G.links) {
    const e = { source: l.source, target: l.target, type: l.type, effect: l.effect, verb: l.verb, signal_state: l.signal_state,
                rows: l.rows, time: scaleOf("time", l), space: scaleOf("space", l) };
    if (l.type === "performs") {
      if (!performs.has(l.source)) performs.set(l.source, []);
      performs.get(l.source).push(e); performer.set(l.target, e);
    } else { out.get(l.source).push(e); inn.get(l.target).push(e); }
  }
  return { G, nodes, rows, out, inn, performs, performer, unrecognised };
}

/** centre: {type:"effector"|"process"|"entity", ids:[...]}  (several ids = one behavior shared by several effectors) */
function oneWay(ix, centre, kind, dir, maxSteps) {
  const seeds = new Set(centre.ids);
  const best = new Map();                                       // id -> {rank, hi, steps, prev, edge}
  let layer = new Map();
  for (const id of seeds) { const s = { id, rank: -1, hi: -1, steps: 0, prev: null, edge: null, dir }; best.set(id, s); layer.set(id, s); }
  for (let step = 1; step <= maxSteps && layer.size; step++) {
    const next = new Map();
    for (const cur of layer.values()) {
      const edges = (dir === "down" ? ix.out : ix.inn).get(cur.id).map(e => [e, dir === "down" ? e.target : e.source]);
      // A cell reaches its own behaviors only from the centre. Crossing any other cell would jump
      // between unrelated things it happens to do, which is not a physiological route.
      if (cur.steps === 0 && centre.type === "effector") for (const e of ix.performs.get(cur.id) || []) edges.push([e, e.target]);
      for (const [e, to] of edges) {
        if (seeds.has(to)) continue;
        const rank = Math.max(cur.rank, e[kind].lo), hi = Math.max(cur.hi, e[kind].hi);
        const had = best.get(to), nx = next.get(to);
        if (had && had.rank <= rank) continue;                  // an equal or shorter route is already known
        if (nx && (nx.rank < rank || (nx.rank === rank && nx.hi <= hi))) continue;
        next.set(to, { id: to, rank, hi, steps: step, prev: cur, edge: e, dir });
      }
    }
    for (const [id, s] of next) best.set(id, s);
    layer = next;
  }
  for (const id of seeds) best.delete(id);
  return best;
}

/** direction: "down" (what the centre affects), "up" (what affects it) or "both" (the two searches side by side, never mixed) */
function search(ix, centre, kind, { direction = "both", maxSteps = 3 } = {}) {
  const runs = direction === "both" ? ["down", "up"] : [direction];
  const found = new Map();
  for (const dir of runs) for (const [id, s] of oneWay(ix, centre, kind, dir, maxSteps)) {
    const had = found.get(id);
    if (!had) found.set(id, Object.assign({}, s, { dirs: [dir] }));
    else {
      const better = s.rank < had.rank || (s.rank === had.rank && s.steps < had.steps);
      const dirs = had.dirs.concat(dir);
      found.set(id, Object.assign({}, better ? s : had, { dirs }));
    }
  }
  return found;
}

/** The route to a result, centre first: [{from, to, edge}] in walking order */
function route(s) {
  const steps = [];
  for (let c = s; c && c.prev; c = c.prev) steps.unshift({ from: c.prev.id, to: c.id, edge: c.edge });
  return steps;
}

return { SCALES, parseScale, prepare, search, route, unknownRank };
});

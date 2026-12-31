/* Whole Person Physiome: table -> graph parser (JavaScript port)
 *
 * A line-for-line port of build_graph() in the WPP_table_to_graph_json notebook, so the
 * site can parse any combination of system tables in the browser. Given the same CSVs it
 * produces the same JSON as the notebook (apart from the "generated" timestamp).
 * If you change a rule here, make the same change in the notebook.
 *
 *   WPP.parseTable(csvText, fileName, systemName?)  -> {meta, header, rows}
 *       systemName: the system the table was published under; wins over the title row.
 *   WPP.buildGraph([table, ...])       -> graph object (same schema as wpp_graph.json)
 *
 * Works in the browser (window.WPP) and in Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WPP = factory();
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

// ── rules (keep in sync with the notebook's Settings cell) ─────────────────
const BEHAVIOR_RULES = {
  "X secretion":                  { X: "output" },
  "X synthesis":                  { X: "output" },
  "X export":                     { X: "output" },
  "X uptake":                     { X: "input" },
  "X storage":                    { X: "input" },
  "X conversion to Y":            { X: "input", Y: "output" },
  "transition to state X":        { X: "output" },
  "transition to state X from Y": { X: "output", Y: "input" },
  "transport of X from Y to Z":   { X: "cargo", Y: "from", Z: "to" },
  "contraction X":                { X: "attribute" },
  "depolarization X":             { X: "attribute" },
  "innervation of X":             { X: "target" },
  "depolarization of X":          { X: "target" },
  "adhesion to X":                { X: "target" },
  "sensivitity to X":             { X: "target" },   // spelling as in the table
  "sensitivity to X":             { X: "target" },
  "sensation of X":               { X: "input" },
  "blood flow to X":              { X: "to" },
  "blood drainage from X":        { X: "from" },
  "volume of X":                  { X: "target" },
  "X degradation":                { X: "input" },
  "X release":                    { X: "output" },
  "X absorption":                 { X: "input" },
  "detection of X":               { X: "input" },
  "perception of X":              { X: "input" },
  "transition to X":              { X: "output" },
  "proliferation X":              { X: "attribute" },
  "respiration X":                { X: "attribute" },
};
const SLOT_VERBS = {
  "X secretion|X": "secretes", "X synthesis|X": "synthesizes",
  "X export|X": "exports", "X uptake|X": "takes up", "X storage|X": "stores",
  "X conversion to Y|X": "converts", "X conversion to Y|Y": "produces",
  "transition to state X|X": "enters state",
  "transition to state X from Y|X": "enters state",
  "transition to state X from Y|Y": "leaves state",
  "transport of X from Y to Z|X": "transports",
  "transport of X from Y to Z|Y": "from", "transport of X from Y to Z|Z": "to",
  "sensation of X|X": "senses", "volume of X|X": "volume of",
  "X degradation|X": "degrades", "X release|X": "releases", "X absorption|X": "absorbs",
  "detection of X|X": "detects", "perception of X|X": "perceives", "transition to X|X": "enters state",
};
const NO_NODE_CARGO = new Set(["blood"]);
const BEHAVIOR_SYNONYMS = { "blood flow": "transport of blood" };
const ENTITY_SYNONYMS = {};
const SLOTS = ["X", "Y", "Z"];
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ── small helpers matching the Python ones ────────────────────────────────
const isBlank = s => s === null || s === undefined;
function norm(s) {
  if (isBlank(s)) return "";
  return String(s).replace(/\s+/g, " ").trim().toLowerCase();
}
function clean(s) {
  if (isBlank(s)) return null;
  s = String(s).replace(/\s+/g, " ").trim();
  return s || null;
}
function slugify(s) { return norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }
function pyTitle(s) { return s.replace(/[A-Za-z]+/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase()); }
function basename(p) { return String(p).split(/[\\/]/).pop().split("?")[0]; }
const wordRe = s => new RegExp("\\b" + s + "\\b");
function pushUnique(arr, v) { if (!arr.includes(v)) arr.push(v); }
function sameTerm(a, b) { return a.label === b.label && a.id === b.id; }
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** RFC 4180 CSV -> array of rows (array of strings). Empty fields become "". */
function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let row = [], field = "", inQ = false, i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQ = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = ""; i++; continue;
    }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ── one table ─────────────────────────────────────────────────────────────
function parseTable(text, fileName, systemName) {
  const raw = parseCSV(text).map(r => r.map(v => (v === "" ? null : v)));
  const width = Math.max(0, ...raw.map(r => r.length));
  let hdrIdx = null;
  for (let i = 0; i < Math.min(raw.length, 60); i++) if (norm(raw[i][0]) === "function/1") { hdrIdx = i; break; }
  if (hdrIdx === null) throw new Error(`${fileName}: could not find the header row (a row starting with 'Function/1').`);
  const header = raw[hdrIdx].map(v => clean(v) || "");
  while (header.length < width) header.push("");
  const col = new Map();
  header.forEach((name, i) => { if (!col.has(name)) col.set(name, i); });

  const title = clean(raw[0] && raw[0][0]) || basename(fileName);
  const m = /table for (.+)$/i.exec(title);
  let titleSystem = (m ? m[1] : basename(fileName).replace(/\.[^.]*$/, "")).trim();
  titleSystem = pyTitle(titleSystem.replace(/\s+/g, " "));
  const system = systemName || titleSystem;
  const meta = { system, system_id: slugify(system), title, file: basename(fileName) };
  if (slugify(titleSystem) !== slugify(system)) meta.title_system = titleSystem;
  for (let i = 1; i < hdrIdx; i++) {
    const k = clean(raw[i][0]), v = width > 1 ? clean(raw[i][1]) : null;
    if (k && k.endsWith(":")) meta[slugify(k.slice(0, -1)).replace(/-/g, "_")] = v;
  }

  const cell = (r, i) => (i !== undefined && i !== null && i < width ? clean(r[i]) : null);
  const triple = (r, base) => {
    const i = col.get(base);
    if (i === undefined) return null;
    const t = { name: cell(r, i), label: cell(r, i + 1), id: cell(r, i + 2) };
    return t.name || t.label || t.id ? t : null;
  };
  const series = (r, prefix) => {
    const out = [];
    for (let n = 1; col.has(`${prefix}/${n}`); n++) { const t = triple(r, `${prefix}/${n}`); if (t) out.push(t); }
    return out;
  };

  const rows = [];
  for (let ridx = hdrIdx + 1; ridx < raw.length; ridx++) {
    const r = raw[ridx];
    const refs = [];
    for (let n = 1; col.has(`REF/${n}`); n++) {
      const i = col.get(`REF/${n}`);
      const ref = { title: cell(r, i), id: cell(r, i + 1), chapter: cell(r, i + 2), notes: cell(r, i + 3) };
      if (ref.title || ref.id || ref.chapter || ref.notes) refs.push(ref);
    }
    rows.push({
      id: `${meta.system_id}:${ridx + 1}`,
      system: meta.system_id,
      sheet_row: ridx + 1,
      process: cell(r, col.get("Process")),
      functions: series(r, "Function"),
      function_notes: cell(r, col.get("FunctionNotes")),
      effector: triple(r, "Effector"),
      effector_scale: cell(r, col.get("EffectorScale")),
      effector_location: triple(r, "EffectorLocation"),
      signal: triple(r, "Signal"),
      effect: cell(r, col.get("Effect")),
      behavior: cell(r, col.get("Behavior")),
      behavior_id: col.has("Behavior") ? cell(r, col.get("Behavior") + 1) : null,
      x: triple(r, "Behavior X"), y: triple(r, "Behavior Y"), z: triple(r, "Behavior Z"),
      x_target: cell(r, col.get("X Target")),
      notes: cell(r, col.get("QuantitativeNotes")),
      time_scale: cell(r, col.get("TimeScale")),
      signal_scale: cell(r, col.get("SignalScale")),
      effect_scale: cell(r, col.get("EffectScale")),
      clinical: series(r, "ClinicalMeasure"),
      interactions: series(r, "Interaction"),
      refs,
    });
  }
  return { meta, header, rows };
}

// ── difflib.SequenceMatcher(None, a, b).ratio(), exact for strings < 200 chars ──
function seqRatio(a, b) {
  const la = a.length, lb = b.length;
  if (!la && !lb) return 1;
  const b2j = new Map();
  for (let j = 0; j < lb; j++) { const c = b[j]; if (!b2j.has(c)) b2j.set(c, []); b2j.get(c).push(j); }
  if (lb >= 200) {                          // difflib autojunk: drop very common characters
    const ntest = Math.floor(lb / 100) + 1;
    for (const [c, idx] of [...b2j]) if (idx.length > ntest) b2j.delete(c);
  }
  function longest(alo, ahi, blo, bhi) {
    let besti = alo, bestj = blo, bestsize = 0, j2len = new Map();
    for (let i = alo; i < ahi; i++) {
      const next = new Map(), js = b2j.get(a[i]) || [];
      for (const j of js) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) || 0) + 1;
        next.set(j, k);
        if (k > bestsize) { besti = i - k + 1; bestj = j - k + 1; bestsize = k; }
      }
      j2len = next;
    }
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) { besti--; bestj--; bestsize++; }
    while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) bestsize++;
    return [besti, bestj, bestsize];
  }
  let matches = 0;
  const queue = [[0, la, 0, lb]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (k) {
      matches += k;
      if (alo < i && blo < j) queue.push([alo, i, blo, j]);
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
    }
  }
  return (2 * matches) / (la + lb);
}
function quickRatioBound(a, b) {             // difflib quick_ratio(): an upper bound on ratio()
  const avail = new Map();
  for (const c of b) avail.set(c, (avail.get(c) || 0) + 1);
  let m = 0;
  for (const c of a) { const n = avail.get(c) || 0; if (n > 0) { m++; avail.set(c, n - 1); } }
  return (2 * m) / (a.length + b.length || 1);
}

function prune(o) {
  if (Array.isArray(o)) return o.map(prune);
  if (o && typeof o === "object") {
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      if (v === null || v === undefined || v === "") continue;
      if (Array.isArray(v) && v.length === 0) continue;
      if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0) continue;
      out[k] = prune(v);
    }
    return out;
  }
  return o;
}

// ── graph ─────────────────────────────────────────────────────────────────
function buildGraph(tables) {
  const qaMap = new Map();
  const qa = key => { if (!qaMap.has(key)) qaMap.set(key, []); return qaMap.get(key); };
  const sources = [];
  let allRows = [];

  // pass 0: keep usable rows (rows are cloned so cached tables are never mutated)
  const usedIds = new Set();
  for (const t of tables) {
    let meta = t.meta, rename = null;
    if (meta.title_system)
      qa("table_title_names_another_system").push({ system: meta.system, title_says: meta.title_system, file: meta.file });
    if (usedIds.has(meta.system_id)) {                 // two tables for one system: keep both apart
      let n = 2;
      while (usedIds.has(`${meta.system_id}-${n}`)) n++;
      rename = `${meta.system_id}-${n}`;
      qa("duplicate_system_names").push({ system: meta.system, renamed_to: rename, file: meta.file });
      meta = Object.assign({}, meta, { system_id: rename, system: `${meta.system} (${n})` });
    }
    usedIds.add(meta.system_id);
    let kept = 0;
    for (const src of t.rows) {
      const row = JSON.parse(JSON.stringify(src));
      if (rename) { row.system = rename; row.id = `${rename}:${row.sheet_row}`; }
      const eff = row.effector, beh = row.behavior;
      if (!(eff && (eff.label || eff.name))) {
        if (row.process || row.signal || row.x || row.functions.length)
          qa("rows_skipped_no_effector").push({ row: row.id, process: row.process, behavior: beh });
        continue;
      }
      if (!beh) qa("rows_without_behavior").push({ row: row.id, effector: eff.label || eff.name });
      allRows.push(row);
      kept++;
    }
    sources.push(Object.assign({}, meta, { n_rows: kept }));
  }

  // pass 1: effectors
  const nodes = new Map();
  const labelIndex = new Map(), aliasIndex = new Map(), tokenIndex = new Map();
  const addNode = (nid, kw) => {
    if (!nodes.has(nid)) nodes.set(nid, Object.assign({ id: nid, systems: [], rows: [] }, kw));
    return nodes.get(nid);
  };
  const touch = (node, row) => { pushUnique(node.systems, row.system); pushUnique(node.rows, row.id); };
  const tokKey = k => [...new Set(k.split(" ").filter(Boolean))].sort().join("\u0001");

  const labelsById = new Map();
  for (const row of allRows) {
    const eff = row.effector;
    const label = eff.label || eff.name;
    const eid = eff.id || `EFF:${slugify(label)}`;
    if (!labelsById.has(eid)) labelsById.set(eid, new Set());
    labelsById.get(eid).add(label);
    const n = addNode(eid, { type: "effector", label, ontology_id: eff.id, aliases: [], scales: [], locations: [], declared: true });
    touch(n, row);
    if (eff.name && norm(eff.name) !== norm(n.label) && !n.aliases.includes(eff.name)) n.aliases.push(eff.name);
    if (row.effector_scale) pushUnique(n.scales, row.effector_scale.toLowerCase());
    const loc = row.effector_location;
    if (loc) {
      const entry = { label: loc.label || loc.name, id: loc.id };
      if (!n.locations.some(e => sameTerm(e, entry))) n.locations.push(entry);
    }
    row.effector_node = eid;
    labelIndex.set(norm(label), eid);
    if (eff.name) {
      const k = norm(eff.name);
      if (!aliasIndex.has(k)) aliasIndex.set(k, new Set());
      aliasIndex.get(k).add(eid);
    }
  }
  for (const [eid, labs] of labelsById)
    if (labs.size > 1) qa("effector_id_with_several_labels").push({ id: eid, labels: [...labs].sort(cmp) });
  for (const [key, eid] of labelIndex) {
    const tk = tokKey(key);
    if (!tokenIndex.has(tk)) tokenIndex.set(tk, new Set());
    tokenIndex.get(tk).add(eid);
  }
  for (const [key, eids] of aliasIndex)
    if (!labelIndex.has(key) && eids.size > 1)
      qa("ambiguous_effector_aliases").push({ alias: key, effectors: [...eids].map(e => nodes.get(e).label).sort(cmp) });

  function findEffector(name) {
    const k = norm(name);
    if (!k) return null;
    if (labelIndex.has(k)) return labelIndex.get(k);
    const al = aliasIndex.get(k);
    if (al && al.size === 1) return [...al][0];
    const t = tokenIndex.get(tokKey(k));
    return t && t.size === 1 ? [...t][0] : null;
  }

  // entities
  const entityKey = name => { const k = norm(name); return norm(hasOwn(ENTITY_SYNONYMS, k) ? ENTITY_SYNONYMS[k] : k); };
  const entNames = new Map();
  function getEntity(name, row, term) {
    const k = entityKey(name);
    const nid = `ENT:${slugify(k)}`;
    const n = addNode(nid, { type: "entity", label: k, ontology: [], as_signal: 0, as_object: 0 });
    touch(n, row);
    if (!entNames.has(nid)) entNames.set(nid, new Map());
    const c = entNames.get(nid), nm = clean(name);
    c.set(nm, (c.get(nm) || 0) + 1);
    if (term && (term.label || term.id)) {
      const t = { label: term.label, id: term.id };
      if (!n.ontology.some(e => sameTerm(e, t))) n.ontology.push(t);
    }
    return n;
  }

  // pass 2: processes and their slot edges
  const links = new Map();
  function addLink(source, target, ltype, row, kw = {}) {
    const key = [source, target, ltype, kw.effect ?? null, kw.verb ?? null, kw.signal_state ?? null].map(v => (v === null ? "\u0000" : v)).join("\u0001");
    if (!links.has(key)) links.set(key, Object.assign({ source, target, type: ltype, systems: [], rows: [] }, kw));
    touch(links.get(key), row);
    return links.get(key);
  }

  const procsByEffector = new Map();       // eid -> Map(normalised label -> pid)
  const procsByLabel = new Map();          // normalised label -> Set(pid)
  const unknownTemplates = new Map();

  for (const row of allRows) {
    const tmpl = row.behavior;
    if (!tmpl) continue;
    const eid = row.effector_node;
    const slots = { X: row.x, Y: row.y, Z: row.z };
    const vals = {};
    for (const s of SLOTS) vals[s] = slots[s] && slots[s].name ? slots[s].name : null;
    let rules = hasOwn(BEHAVIOR_RULES, tmpl) ? BEHAVIOR_RULES[tmpl] : undefined;
    if (rules === undefined) {
      rules = {};
      for (const s of SLOTS) if (wordRe(s).test(tmpl)) rules[s] = "target";
      if (Object.keys(rules).length) unknownTemplates.set(tmpl, (unknownTemplates.get(tmpl) || 0) + 1);
    }

    let labelTmpl = tmpl;
    for (const [s, role] of Object.entries(rules)) {
      if (role === "target" && vals[s] && findEffector(vals[s]) === eid) {
        const stripped = tmpl.replace(new RegExp("\\s+(of|to)\\s+" + s + "\\b", "g"), "").trim();
        if (stripped !== tmpl) {
          qa("self_target_normalised").push({ row: row.id, from: tmpl.split(s).join(vals[s]), to: stripped });
          labelTmpl = stripped;
          const r2 = {};
          for (const [k, v] of Object.entries(rules)) if (k !== s) r2[k] = v;
          rules = r2;
        }
      }
    }

    let label = labelTmpl.replace(/\b([XYZ])\b/g, (_, g) => vals[g] || g);
    label = label.replace(/\s+/g, " ").trim();
    for (const s of SLOTS)
      if (wordRe(s).test(labelTmpl) && !vals[s]) qa("behavior_slot_empty").push({ row: row.id, behavior: tmpl, slot: s });
    const key = norm(label);
    const pid = `PROC:${eid}|${slugify(key)}`;
    const p = addNode(pid, { type: "process", label, effector: eid, behavior: tmpl, behavior_id: row.behavior_id,
                             shared_key: `SHARED:${slugify(key)}`, has_baseline_row: false });
    touch(p, row);
    if (!p.behavior_id && row.behavior_id) p.behavior_id = row.behavior_id;
    row.process_node = pid;
    if (!procsByEffector.has(eid)) procsByEffector.set(eid, new Map());
    procsByEffector.get(eid).set(key, pid);
    if (!procsByLabel.has(key)) procsByLabel.set(key, new Set());
    procsByLabel.get(key).add(pid);
    addLink(eid, pid, "performs", row);

    for (const [s, role] of Object.entries(rules)) {
      if (!vals[s] || role === "attribute") continue;
      const verb = hasOwn(SLOT_VERBS, `${tmpl}|${s}`) ? SLOT_VERBS[`${tmpl}|${s}`] : undefined;
      if (role === "from" || role === "to" || role === "target") {
        let tid = findEffector(vals[s]);
        if (tid === null && role === "target") {
          tid = getEntity(vals[s], row, slots[s]).id;
          nodes.get(tid).as_object += 1;
        } else if (tid === null) {
          tid = `LOC:${slugify(vals[s])}`;
          const n = addNode(tid, { type: "effector", label: norm(vals[s]), ontology_id: null, aliases: [], scales: [], locations: [], declared: false });
          touch(n, row);
        }
        if (role === "from") addLink(tid, pid, "route_from", row, { verb: "from" });
        else if (role === "to") addLink(pid, tid, "route_to", row, { verb: "to" });
        else addLink(pid, tid, "target", row, { verb: verb || "acts on" });
        continue;
      }
      if (role === "cargo" && NO_NODE_CARGO.has(entityKey(vals[s]))) continue;
      let tid = findEffector(vals[s]);
      if (tid === null) { const ent = getEntity(vals[s], row, slots[s]); ent.as_object += 1; tid = ent.id; }
      if (role === "output") addLink(pid, tid, "output", row, { verb: verb || "produces" });
      else if (role === "input") addLink(tid, pid, "input", row, { verb: verb || "consumes" });
      else addLink(pid, tid, "cargo", row, { verb: verb || "transports" });
    }
  }
  for (const [t, c] of unknownTemplates) qa("behavior_templates_without_rule").push({ behavior: t, rows: c });

  // pass 3: signals
  const aliasSet = new Set(labelIndex.keys());
  for (const [k, v] of aliasIndex) if (v.size === 1) aliasSet.add(k);
  const aliasList = [...aliasSet].sort((a, b) => b.length - a.length);
  const ruleNames = new Set(Object.keys(BEHAVIOR_RULES).map(norm));
  const bareLabels = [...procsByLabel.keys()].filter(k => ruleNames.has(k) || !k.includes(" "));

  function procsFor(eid, phrase) {
    const own = procsByEffector.get(eid) || new Map();
    if (own.has(phrase)) return [own.get(phrase)];
    if (hasOwn(BEHAVIOR_SYNONYMS, phrase)) {
      const pre = norm(BEHAVIOR_SYNONYMS[phrase]);
      return [...own].filter(([k]) => k.startsWith(pre)).map(([, pid]) => pid);
    }
    return [];
  }

  function resolveSignal(sig, row) {
    const full = norm(sig);
    const m = /^(increased|decreased)\s+(.+)$/.exec(full);
    const candidates = (m ? [[m[1], m[2]]] : []).concat([[null, full]]);
    let processLike = null;
    for (const [state, s] of candidates) {
      for (const alias of aliasList) {
        if (s.startsWith(alias + " ")) {
          const eid = findEffector(alias);
          const found = procsFor(eid, s.slice(alias.length + 1));
          if (found.length) return [found, state, "effector+behavior"];
          processLike = processLike || `names effector '${nodes.get(eid).label}' but no matching behaviour row`;
        }
      }
      const found = procsFor(row.effector_node, s);
      if (found.length) return [found, state, "same-effector behavior"];
      const owners = procsByLabel.get(s);
      if (owners && owners.size === 1) return [[...owners], state, "unique behavior"];
    }
    if (processLike === null) {
      for (const b of bareLabels) {
        if (full.endsWith(" " + b)) { processLike = `reads as '<effector> ${b}' but that effector is not in the loaded tables`; break; }
      }
    }
    if (processLike) qa("signals_that_look_like_behaviors_unresolved").push({ signal: sig, row: row.id, why: processLike });
    if (m && nodes.has(`ENT:${slugify(entityKey(m[2]))}`)) {
      const ent = getEntity(m[2], row, row.signal);
      return [[ent.id], m[1], "entity"];
    }
    const ent = getEntity(sig, row, row.signal);
    return [[ent.id], null, "entity"];
  }

  for (const row of allRows) {
    const sig = row.signal ? row.signal.name : null;
    const effect = norm(row.effect);
    const pid = row.process_node;
    if (!sig) {
      if (pid && effect === "does") nodes.get(pid).has_baseline_row = true;
      else if (pid) qa("effect_without_signal").push({ row: row.id, effect: row.effect, process: row.process });
      continue;
    }
    if (!pid) { qa("signal_without_behavior").push({ row: row.id, signal: sig }); continue; }
    if (effect === "" || effect === "does") qa("signal_with_effect_does").push({ row: row.id, signal: sig, effect: row.effect });
    const [srcs, state] = resolveSignal(sig, row);
    row.signal_nodes = srcs;
    row.signal_state = state;
    for (const sid of srcs) {
      if (nodes.get(sid).type === "entity") nodes.get(sid).as_signal += 1;
      const kw = { effect: effect || "affects" };
      if (state) kw.signal_state = state;
      addLink(sid, pid, "regulates", row, kw);
    }
  }

  // tidy up and report
  for (const [nid, names] of entNames) {
    let best = null, bestN = -1;
    for (const [nm, c] of names) if (c > bestN) { best = nm; bestN = c; }
    nodes.get(nid).label = best;
    nodes.get(nid).names = [...names.keys()].sort(cmp);
  }
  const regulatedAsSource = new Set();
  for (const l of links.values()) if (l.type === "regulates") regulatedAsSource.add(l.source);
  for (const n of nodes.values()) {
    if (n.type === "process" && !n.has_baseline_row)
      qa("regulated_behavior_without_does_row").push({ effector: nodes.get(n.effector).label, behavior: n.label, rows: n.rows });
    if (n.type === "effector" && !n.declared)
      qa("route_locations_not_listed_as_effectors").push({ location: n.label, rows: n.rows });
    if (n.type === "entity") {
      if (n.as_signal && !n.as_object) qa("signals_never_produced").push(n.label);
      if (n.as_object && !n.as_signal && !regulatedAsSource.has(n.id)) qa("products_never_used_as_signal").push(n.label);
    }
    if (n.systems.length > 1) qa("nodes_shared_between_systems").push({ type: n.type, label: n.label });
  }
  const ents = [...nodes.values()].filter(n => n.type === "entity");
  const keys = ents.map(n => norm(n.label)), toks = keys.map(k => k.split(" ").filter(Boolean));
  for (let i = 0; i < ents.length; i++) {
    for (let j = i + 1; j < ents.length; j++) {
      const ka = keys[i], kb = keys[j], ta = toks[i], tb = toks[j];
      const lenBound = (2 * Math.min(ka.length, kb.length)) / (ka.length + kb.length || 1);
      const similar = lenBound >= 0.8 && quickRatioBound(ka, kb) >= 0.8 && seqRatio(ka, kb) >= 0.8;
      if (similar
          || (Math.min(ka.length, kb.length) > 5 && (ka.includes(kb) || kb.includes(ka)))
          || (Math.min(ta.length, tb.length) >= 2 && ta[0] === tb[0] && ta[1] === tb[1]))
        qa("entity_names_that_may_be_the_same").push([ents[i].label, ents[j].label]);
    }
  }

  const functions = new Map();
  for (const row of allRows) {
    row.effector = row.effector_node;
    delete row.effector_node;
    row.functions.forEach((f, idx) => {
      const level = idx + 1;
      const fid = f.id || `FN:${slugify(f.label || f.name)}`;
      if (!functions.has(fid))
        functions.set(fid, { id: fid, label: f.label || f.name, ontology_id: f.id, level, n_rows: 0, systems: [] });
      const e = functions.get(fid);
      e.n_rows += 1;
      e.level = Math.min(e.level, level);
      pushUnique(e.systems, row.system);
    });
  }
  allRows = allRows.map(prune);
  const linkList = [...links.values()].map((l, i) => { l.id = `L${i}`; return l; });
  const counts = { rows: allRows.length, nodes: nodes.size, links: linkList.length };
  for (const n of nodes.values()) counts[n.type] = (counts[n.type] || 0) + 1;
  const qaOut = {};
  [...qaMap.keys()].sort(cmp).forEach(k => { qaOut[k] = qaMap.get(k); });

  return {
    meta: {
      schema_version: "1.0",
      generated: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"),
      sources,
      counts,
      node_types: { effector: "cell / tissue / organ that performs a behaviour",
                    process: "one effector performing one resolved behaviour",
                    entity: "signal, substance or state" },
      link_types: { performs: "effector -> process", regulates: "signal (entity or process) -> process, with effect",
                    output: "process -> entity it secretes / makes", input: "entity -> process that consumes it",
                    cargo: "process -> entity it moves", route_from: "location -> transport process",
                    route_to: "transport process -> location", target: "process -> what it acts on" },
    },
    nodes: [...nodes.values()],
    links: linkList,
    rows: allRows,
    functions: [...functions.values()],
    qa: qaOut,
  };
}

return { parseCSV, parseTable, buildGraph, norm, slugify, BEHAVIOR_RULES, SLOT_VERBS };
});

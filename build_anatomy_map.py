"""Build anatomy-map.json for the WPP Anatomy view.

Every UBERON term is rolled up, through its is_a and part_of ancestors, to one of a curated
set of anchor organs / tissues below. Each anchor has a position on a front-view body map
(x: -1 left .. 1 right as drawn, y: 0 crown .. 1 feet), which the site uses to lay out the
clusters. Run it again after a new UBERON release:

    python build_anatomy_map.py uberon-basic.obo anatomy-map.json     (also writes anatomy-map.js)

(uberon-basic.obo: https://github.com/obophenotype/uberon/releases/latest/download/uberon-basic.obo)

Choosing an anchor for a term: among all anchors reachable through is_a / part_of, take the
lowest tier first (1 = organ, 2 = body-wide tissue or system, 3 = body region), then the
nearest, then the earlier one in the list.
"""
import json, re, sys, heapq
from collections import defaultdict

# (UBERON id, display label, x, y, tier)
ANCHORS = [
    # head and neck
    ("UBERON:0001898", "Hypothalamus",        0.00, 0.075, 1),
    ("UBERON:0000007", "Pituitary gland",     0.00, 0.115, 1),
    ("UBERON:0000955", "Brain",               0.00, 0.035, 1),
    ("UBERON:0000970", "Eye",                -0.12, 0.070, 1),
    ("UBERON:0001690", "Ear",                 0.13, 0.085, 1),
    ("UBERON:0001707", "Nasal cavity",       -0.05, 0.110, 1),
    ("UBERON:0001091", "Teeth",               0.07, 0.145, 1),
    ("UBERON:0001723", "Tongue",             -0.02, 0.150, 1),
    ("UBERON:0001044", "Salivary gland",     -0.12, 0.150, 1),
    ("UBERON:0000165", "Mouth",               0.00, 0.135, 1),
    ("UBERON:0001042", "Pharynx",             0.00, 0.175, 1),
    ("UBERON:0001737", "Larynx",              0.06, 0.190, 1),
    ("UBERON:0002046", "Thyroid gland",       0.00, 0.205, 1),
    ("UBERON:0001132", "Parathyroid gland",   0.09, 0.210, 1),
    # thorax
    ("UBERON:0003126", "Trachea",            -0.05, 0.235, 1),
    ("UBERON:0002370", "Thymus",              0.00, 0.265, 1),
    ("UBERON:0001043", "Esophagus",          -0.03, 0.295, 1),
    ("UBERON:0002048", "Lung",               -0.19, 0.315, 1),
    ("UBERON:0000948", "Heart",               0.07, 0.335, 1),
    ("UBERON:0001911", "Mammary gland",       0.22, 0.300, 1),
    ("UBERON:0001103", "Diaphragm",           0.00, 0.395, 1),
    # abdomen
    ("UBERON:0002107", "Liver",              -0.15, 0.430, 1),
    ("UBERON:0002110", "Gallbladder",        -0.09, 0.465, 1),
    ("UBERON:0002106", "Spleen",              0.25, 0.425, 1),
    ("UBERON:0000945", "Stomach",             0.13, 0.445, 1),
    ("UBERON:0001264", "Pancreas",            0.04, 0.485, 1),
    ("UBERON:0002369", "Adrenal gland",       0.22, 0.485, 1),
    ("UBERON:0002113", "Kidney",              0.21, 0.530, 1),
    ("UBERON:0002108", "Small intestine",     0.00, 0.555, 1),
    ("UBERON:0000059", "Large intestine",    -0.18, 0.575, 1),
    ("UBERON:0001255", "Urinary bladder",     0.00, 0.660, 1),
    ("UBERON:0000056", "Ureter",              0.15, 0.610, 1),
    ("UBERON:0000057", "Urethra",             0.04, 0.715, 1),
    # pelvis / reproductive
    ("UBERON:0000995", "Uterus",             -0.05, 0.640, 1),
    ("UBERON:0000992", "Ovary",              -0.15, 0.635, 1),
    ("UBERON:0001987", "Placenta",           -0.10, 0.600, 1),
    ("UBERON:0000996", "Vagina",             -0.07, 0.700, 1),
    ("UBERON:0002367", "Prostate gland",      0.07, 0.690, 1),
    ("UBERON:0000473", "Testis",              0.10, 0.760, 1),
    ("UBERON:0000989", "Penis",               0.00, 0.750, 1),
    # body-wide tissues and systems, set along the sides of the figure
    ("UBERON:0000178", "Blood",               0.78, 0.260, 2),
    ("UBERON:0004572", "Arterial system",     0.78, 0.370, 2),
    ("UBERON:0004582", "Venous system",       0.78, 0.470, 2),
    ("UBERON:0001982", "Capillaries",         0.78, 0.560, 2),
    ("UBERON:0001981", "Blood vessels",       0.62, 0.420, 2),
    ("UBERON:0002049", "Vasculature",         0.62, 0.520, 2),
    ("UBERON:0007798", "Vascular system",     0.62, 0.320, 2),
    ("UBERON:0000029", "Lymph nodes",         0.62, 0.640, 2),
    ("UBERON:0002465", "Lymphoid system",     0.78, 0.660, 2),
    ("UBERON:0002240", "Spinal cord",        -0.78, 0.300, 2),
    ("UBERON:0001021", "Nerves",             -0.78, 0.420, 2),
    ("UBERON:0000010", "Peripheral nervous system", -0.62, 0.360, 2),
    ("UBERON:0000045", "Ganglia",            -0.62, 0.480, 2),
    ("UBERON:0002371", "Bone marrow",        -0.78, 0.560, 2),
    ("UBERON:0002097", "Skin",               -0.58, 0.100, 2),
    ("UBERON:0001013", "Adipose tissue",      0.58, 0.100, 2),
    ("UBERON:0002384", "Connective tissue",  -0.62, 0.650, 2),
    ("UBERON:0001134", "Skeletal muscle",    -0.18, 0.880, 2),
    ("UBERON:0002481", "Bone",                0.18, 0.880, 2),
    ("UBERON:0002418", "Cartilage",           0.30, 0.950, 2),
    ("UBERON:0000982", "Joints",             -0.30, 0.950, 2),
    # body regions, used only when nothing more specific applies
    ("UBERON:0000033", "Head",                0.00, 0.060, 3),
    ("UBERON:0000974", "Neck",                0.00, 0.200, 3),
    ("UBERON:0000915", "Thorax",              0.00, 0.330, 3),
    ("UBERON:0000916", "Abdomen",             0.00, 0.500, 3),
    ("UBERON:0002355", "Pelvis",              0.00, 0.680, 3),
    ("UBERON:0002101", "Limbs",               0.00, 0.900, 3),
]
MAX_DEPTH = 12


def parse_obo(path):
    parents, names = defaultdict(set), {}
    cur, obsolete = None, False
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if line == "[Term]":
                cur, obsolete = None, False
                continue
            if line.startswith("[") and line.endswith("]"):
                cur = None
                continue
            if cur is None and not line.startswith("id: "):
                continue
            if line.startswith("id: "):
                cur = line[4:].strip()
            elif line.startswith("name: "):
                names[cur] = line[6:].strip()
            elif line.startswith("is_obsolete: true"):
                obsolete = True
                names.pop(cur, None)
            elif line.startswith("is_a: "):
                parents[cur].add(line[6:].split()[0])           # drop {qualifiers} and ! comments
            elif line.startswith("relationship: part_of "):
                parents[cur].add(line[len("relationship: part_of "):].split()[0])
    return parents, names


def main(obo, out):
    parents, names = parse_obo(obo)
    order = {a[0]: i for i, a in enumerate(ANCHORS)}
    tier = {a[0]: a[4] for a in ANCHORS}
    mapping, unmapped = {}, 0
    for term in names:
        if not term.startswith("UBERON:"):
            continue
        # shortest distance to every reachable ancestor
        dist, heap = {term: 0}, [(0, term)]
        while heap:
            d, t = heapq.heappop(heap)
            if d > dist.get(t, 1e9) or d >= MAX_DEPTH:
                continue
            for p in parents.get(t, ()):
                if d + 1 < dist.get(p, 1e9):
                    dist[p] = d + 1
                    heapq.heappush(heap, (d + 1, p))
        hits = [(tier[a], d, order[a], a) for a, d in dist.items() if a in order]
        if not hits:
            unmapped += 1
            continue
        mapping[term[len("UBERON:"):].lstrip("0") or "0"] = min(hits)[2]
    release = ""
    with open(obo, encoding="utf-8") as fh:
        for line in fh:
            if line.startswith("data-version:"):
                release = line.split(":", 1)[1].strip()
                break
    doc = {
        "about": "UBERON term -> anchor organ/tissue for the WPP Anatomy view. Keys are UBERON numbers without leading zeros.",
        "uberon_release": release,
        "anchors": [{"id": a, "label": l, "x": x, "y": y, "tier": t} for a, l, x, y, t in ANCHORS],
        "map": mapping,
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    # the same data as a script, so the page also works when opened straight from disk (file://)
    js = re.sub(r"\.json$", "", out) + ".js"
    with open(js, "w", encoding="utf-8") as fh:
        fh.write("window.WPP_ANATOMY_MAP=" + json.dumps(doc, separators=(",", ":")) + ";\n")
    print(f"{len(mapping)} UBERON terms mapped to {len(ANCHORS)} anchors; {unmapped} with no anchor; release {release}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "uberon-basic.obo",
         sys.argv[2] if len(sys.argv) > 2 else "anatomy-map.json")

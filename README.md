# Viziome: Whole Person Physiome network viewer

A static site. Upload this folder to any web host; there is no server-side code.

| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | the viewer |
| `wpp-parser.js` | JavaScript port of the Colab notebook's parser; builds the graph in the browser |
| `config.js` | the 14 systems, their CSV sources, and the default landing selection |
| `constellation.html`, `constellation.js` | a second view of the same tables in a co-authorship-constellation style (systems as clusters, shared signals bridging between them) |
| `anatomy.html` | a third view: cells placed by their EffectorLocation, grouped into organs arranged roughly head to foot (same script as the constellation view, in anatomy mode) |
| `temporal.html`, `spatial.html` | one node at the center with everything linked to it on rings by time scale or spatial scale, plus the explanation of the graph search |
| `rings.js`, `rings.css`, `wpp-scales.js` | shared by those two pages; `wpp-scales.js` holds the ring order, the accepted spellings of each scale, and the search itself |
| `anatomy-map.js`, `anatomy-map.json`, `build_anatomy_map.py` | UBERON term → organ/tissue lookup used by the Anatomy view, and the script that builds it from a UBERON release |
| `wpp_graph.json` | landing snapshot (Cardiovascular + Endocrine), written by the notebook; used only if the live tables can't be fetched |

## How it loads data

1. On landing it fetches the default systems' CSVs from the WPP CDN and parses them in the browser.
2. Ticking or unticking systems fetches any new tables (each is downloaded once per visit) and rebuilds the graph for exactly that combination.
3. The address bar keeps the selection (`?systems=digestive-system,male-reproductive-system`), so a reviewer can share a link to a specific view.
4. **Open file** (or drag and drop) accepts working-copy CSVs from a curator's computer, or a JSON from the notebook.

## Cross-origin access

The CDN answers with `Access-Control-Allow-Origin: *` (checked 23 Nov 2026), so the site can be
hosted on any domain. If that ever changes, the landing page falls back to `wpp_graph.json` with a
yellow notice; copies of the CSVs in a `data/` folder next to `index.html` (same file names) also work,
since the site tries the CDN first and then `data/`.

A table is named by the system it is published under, not by its title row. (The Fascia table's
title row currently says "Endocrine System"; the notebook's curation report lists such mismatches.)

## Keeping the parser in sync

The notebook (`WPP_table_to_graph_json.ipynb`) is the reference version and prints the full
curation report. If you change a behaviour rule in one, make the same change in the other.
To refresh the landing snapshot, run the notebook with the default `PARSE` setting and
replace `wpp_graph.json` with its output.

## Anatomy view

Each effector's `EffectorLocation` UBERON ID is rolled up its `is_a` / `part_of` chain to one of
~65 anchor organs and tissues (e.g. renal glomerulus → Kidney, paraventricular nucleus → Hypothalamus),
each with a rough head-to-foot position. Body-wide tissues (blood, arterial / venous systems,
nerves, spinal cord, marrow, skin, adipose) sit along the sides. Locations without a UBERON ID, or
with one that maps to no anchor (e.g. "endocrine system"), go to a "Not localized" cluster.

To refresh after a new UBERON release, or after editing the anchor list in the script:

    curl -LO https://github.com/obophenotype/uberon/releases/latest/download/uberon-basic.obo
    python build_anatomy_map.py uberon-basic.obo anatomy-map.json   # writes anatomy-map.js too

## Temporal and spatial rings

A node's ring is the slowest (or farthest-reaching) step on its best route from the center, within the
chosen number of steps. Time comes from `TimeScale`. Space comes from `SignalScale` where a signal acts
on a behavior and from `EffectScale` everywhere else. Ranges go in their nearest ring. Blank values count
as "not recorded". A value the page does not recognize is reported under the systems list; add its
spelling to `SCALES` in `wpp-scales.js`.

The address bar holds the view, so a link reopens it:
`temporal.html?systems=endocrine-system&center=CL:0000182&dir=both&steps=3`

## Hosting on GitHub Pages

Put the contents of this folder (not the folder itself) at the top of a repository, then go to
Settings > Pages > Deploy from a branch, and choose `main` and `/ (root)`.
All paths are relative, so the site works under `https://<user>.github.io/<repository>/`.

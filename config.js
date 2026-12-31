/* Viziome site configuration. Edit this file, not app.js, to add systems or change sources.
 *
 * Each system lists one or more CSV sources, tried in order until one loads.
 *   1. the published table on the WPP CDN (always the latest draft)
 *   2. a copy under data/ next to this page (optional; used if the CDN can't be read, see README)
 */
window.WPP_CONFIG = {
  cdnBase: "https://cdn.wholepersonphysiome.org/digital-objects/wpp",
  localBase: "data",

  // [display name, CDN folder, file name]
  systems: [
    ["Cardiovascular System",          "cardiovascular-system",          "Cardiovascular_System.csv"],
    ["Dental and Craniofacial System", "dental-and-craniofacial-system", "Dental_and_Craniofacial_System.csv"],
    ["Digestive System",               "digestive-system",               "Digestive_System.csv"],
    ["Endocrine System",               "endocrine-system",               "Endocrine_System.csv"],
    ["Fascia System",                  "fascia-system",                  "Fascia_System.csv"],
    ["Female Reproductive System",     "female-reproductive-system",     "Female_Reproductive_System.csv"],
    ["Immune and Lymphatic System",    "immune-and-lymphatic-system",    "Immune_and_Lymphatic_System.csv"],
    ["Integumentary System",           "integumentary-system",           "Integumentary_System.csv"],
    ["Male Reproductive System",       "male-reproductive-system",       "Male_Reproductive_System.csv"],
    ["Muscular System",                "muscular-system",                "Muscular_System.csv"],
    ["Nervous System",                 "nervous-system",                 "Nervous_System.csv"],
    ["Pulmonary System",               "pulmonary-system",               "Pulmonary_System.csv"],
    ["Skeletal System",                "skeletal-system",                "Skeletal_System.csv"],
    ["Urinary System",                 "urinary-system",                 "Urinary_System.csv"],
  ],

  // Shown on landing. Can be overridden in the address bar: ?systems=digestive-system,male-reproductive-system
  defaultSystems: ["cardiovascular-system", "endocrine-system"],

  // Pre-parsed landing view (written by the Colab notebook). Used only if the live tables
  // for the default systems can't be fetched, so the landing page never comes up empty.
  snapshot: "wpp_graph.json",

  // UBERON term -> organ / tissue on the body map, for the Anatomy view (rebuild with build_anatomy_map.py)
  anatomyMap: "anatomy-map.json",
};

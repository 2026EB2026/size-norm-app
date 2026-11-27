import { parseScaleTag } from "./scale-tag";

/**
 * Brand-chart coverage of the footwear catalogue.
 *
 * Why this exists: `lookupConversion` falls back to the scale's generic table
 * whenever the vendor has no chart of its own, and that fallback is silent —
 * the product converts, gets metafields, and shows a plausible matrix on the
 * PDP. It is only wrong by half a size, or a whole one, which nobody notices
 * until a customer does.
 *
 * Two brands reached the storefront that way (Keen on 2026-11-16, UGG
 * shortly after), both because they entered the catalogue after the official
 * guide pack had been transcribed. This report turns that silence into a
 * list: which vendors are selling shoes on a generic ladder right now.
 *
 * It reports coverage, NOT correctness. A vendor with a chart can still have
 * a wrong one, and a vendor without a chart may well be fine on the generic
 * ladder. The output is a worklist, not a defect list.
 */

export interface CoverageInput {
  vendor: string;
  tags: string[];
}

/** One scale as the shop has it seeded. */
export interface CoverageScale {
  sigla: string;
  name: string;
  /** Normalized `SCALATAGLIE_` value, or null when the scale has no tag link. */
  tagValue: string | null;
  /** The system the scale's labels are written in: US, EU, UK, JP_MM, ... */
  sourceScale: string;
}

export interface CoverageRow {
  vendor: string;
  /** Null when the product's scale tag matches no seeded scale. */
  sigla: string | null;
  scaleName: string | null;
  /** Raw normalized tag, kept so an unmatched scale is still identifiable. */
  scaleTag: string | null;
  sourceScale: string | null;
  products: number;
  hasBrandTable: boolean;
}

/** Uncovered totals for one source system, so the riskiest can lead. */
export interface CoverageBySource {
  sourceScale: string;
  pairs: number;
  products: number;
}

export interface CoverageReport {
  /** Vendor/scale pairs with no brand chart, riskiest system first. */
  uncovered: CoverageRow[];
  /** Uncovered totals grouped by the scale's source system. */
  uncoveredBySource: CoverageBySource[];
  /** Pairs that do have one — the report's own control group. */
  covered: CoverageRow[];
  /** Products carrying no usable `SCALATAGLIE_` tag at all. */
  withoutScaleTag: number;
  totalProducts: number;
}

/**
 * Ordering weight for a scale's source system, lowest first.
 *
 * Not all generic conversions carry the same risk. The generic EU tables ARE
 * the Italian retail convention, so an Italian-sized brand on them is getting
 * the best answer available without a chart of its own. A US or UK ladder is
 * different: those are the systems where brands grade to their own last, and
 * both brands that reached the storefront wrong (Keen, UGG) sat on US scales.
 *
 * A scale whose tag matched nothing is ranked first — it is a gap in the seed,
 * not a conversion question, and it is the cheapest thing on the page to fix.
 */
function sourceRisk(sourceScale: string | null): number {
  if (sourceScale === null) return 0;
  if (sourceScale === "US") return 1;
  if (sourceScale === "UK") return 2;
  return 3;
}

function keyOf(vendor: string, sigla: string | null, tag: string | null) {
  return `${vendor.toLowerCase()}\u0000${sigla ?? ""}\u0000${tag ?? ""}`;
}

/**
 * Tallies the walked catalogue into vendor/scale pairs and marks each pair
 * against the brand charts the shop actually has.
 *
 * `brandTableKeys` holds `"<sigla>|<vendor lowercased>"` for every
 * brand-specific ConversionTable, matching how `lookupConversion` pairs a
 * table with a product: on scale AND vendor, case-insensitively. A vendor
 * with a chart on one scale is therefore still reported as uncovered on
 * another — which is the honest answer, since that is exactly when the
 * generic ladder takes over.
 */
export function buildCoverageReport(
  products: readonly CoverageInput[],
  scales: readonly CoverageScale[],
  brandTableKeys: ReadonlySet<string>,
): CoverageReport {
  const byTag = new Map<string, CoverageScale>();
  for (const s of scales) {
    if (s.tagValue !== null) byTag.set(s.tagValue, s);
  }

  const tally = new Map<string, CoverageRow>();
  let withoutScaleTag = 0;

  for (const p of products) {
    if (p.vendor.trim().length === 0) continue;
    const parsed = parseScaleTag(p.tags);
    if (parsed.kind !== "value") {
      withoutScaleTag += 1;
      continue;
    }
    const scale = byTag.get(parsed.normalized) ?? null;
    const sigla = scale?.sigla ?? null;
    const k = keyOf(p.vendor, sigla, parsed.normalized);
    const existing = tally.get(k);
    if (existing !== undefined) {
      existing.products += 1;
      continue;
    }
    tally.set(k, {
      vendor: p.vendor,
      sigla,
      scaleName: scale?.name ?? null,
      scaleTag: parsed.normalized,
      sourceScale: scale?.sourceScale ?? null,
      products: 1,
      hasBrandTable:
        sigla !== null &&
        brandTableKeys.has(`${sigla}|${p.vendor.toLowerCase()}`),
    });
  }

  const rows = [...tally.values()].sort(
    (a, b) =>
      sourceRisk(a.sourceScale) - sourceRisk(b.sourceScale) ||
      b.products - a.products ||
      a.vendor.localeCompare(b.vendor),
  );
  const uncovered = rows.filter((r) => !r.hasBrandTable);

  const bySource = new Map<string, CoverageBySource>();
  for (const r of uncovered) {
    const key = r.sourceScale ?? "?";
    const acc = bySource.get(key);
    if (acc === undefined) {
      bySource.set(key, { sourceScale: key, pairs: 1, products: r.products });
    } else {
      acc.pairs += 1;
      acc.products += r.products;
    }
  }

  return {
    uncovered,
    uncoveredBySource: [...bySource.values()].sort(
      (a, b) => sourceRisk(a.sourceScale) - sourceRisk(b.sourceScale),
    ),
    covered: rows.filter((r) => r.hasBrandTable),
    withoutScaleTag,
    totalProducts: products.length,
  };
}

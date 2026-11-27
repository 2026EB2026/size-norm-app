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
}

export interface CoverageRow {
  vendor: string;
  /** Null when the product's scale tag matches no seeded scale. */
  sigla: string | null;
  scaleName: string | null;
  /** Raw normalized tag, kept so an unmatched scale is still identifiable. */
  scaleTag: string | null;
  products: number;
  hasBrandTable: boolean;
}

export interface CoverageReport {
  /** Vendor/scale pairs with no brand chart, busiest first. */
  uncovered: CoverageRow[];
  /** Pairs that do have one — the report's own control group. */
  covered: CoverageRow[];
  /** Products carrying no usable `SCALATAGLIE_` tag at all. */
  withoutScaleTag: number;
  totalProducts: number;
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
      products: 1,
      hasBrandTable:
        sigla !== null &&
        brandTableKeys.has(`${sigla}|${p.vendor.toLowerCase()}`),
    });
  }

  const rows = [...tally.values()].sort(
    (a, b) => b.products - a.products || a.vendor.localeCompare(b.vendor),
  );

  return {
    uncovered: rows.filter((r) => !r.hasBrandTable),
    covered: rows.filter((r) => r.hasBrandTable),
    withoutScaleTag,
    totalProducts: products.length,
  };
}

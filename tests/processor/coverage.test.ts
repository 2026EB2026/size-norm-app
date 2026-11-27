import { describe, expect, it } from "vitest";

import {
  buildCoverageReport,
  type CoverageScale,
} from "../../app/lib/processor/coverage";

const SCALES: CoverageScale[] = [
  {
    sigla: "P",
    name: "Scarpe Uomo USA",
    tagValue: "scarpe uomo usa",
    sourceScale: "US",
  },
  {
    sigla: "R",
    name: "Scarpe Donna USA",
    tagValue: "scarpe donna usa",
    sourceScale: "US",
  },
  {
    sigla: "I",
    name: "Scarpe Donna Italiane",
    tagValue: "scarpe donna italiane",
    sourceScale: "EU",
  },
];

const tag = (scale: string) => [`SCALATAGLIE_${scale}`, "SUPERGRUPPO_Scarpe"];

describe("buildCoverageReport", () => {
  it("tallies products per vendor and scale", () => {
    const r = buildCoverageReport(
      [
        { vendor: "Keen", tags: tag("Scarpe Uomo USA") },
        { vendor: "Keen", tags: tag("Scarpe Uomo USA") },
        { vendor: "Keen", tags: tag("Scarpe Donna USA") },
      ],
      SCALES,
      new Set(),
    );
    expect(r.uncovered).toHaveLength(2);
    expect(r.uncovered[0]).toMatchObject({
      vendor: "Keen",
      sigla: "P",
      scaleName: "Scarpe Uomo USA",
      products: 2,
    });
    expect(r.totalProducts).toBe(3);
  });

  it("separates covered from uncovered on the scale, not just the vendor", () => {
    // The case that bit us: a brand can hold an official chart on one scale
    // and fall through to the generic ladder on another.
    const r = buildCoverageReport(
      [
        { vendor: "Keen", tags: tag("Scarpe Uomo USA") },
        { vendor: "Keen", tags: tag("Scarpe Donna USA") },
      ],
      SCALES,
      new Set(["P|keen"]),
    );
    expect(r.covered.map((x) => x.sigla)).toEqual(["P"]);
    expect(r.uncovered.map((x) => x.sigla)).toEqual(["R"]);
  });

  it("matches the vendor case-insensitively, as lookupConversion does", () => {
    const r = buildCoverageReport(
      [{ vendor: "UGG", tags: tag("Scarpe Donna USA") }],
      SCALES,
      new Set(["R|ugg"]),
    );
    expect(r.uncovered).toHaveLength(0);
    expect(r.covered[0]?.hasBrandTable).toBe(true);
  });

  it("counts products with no usable scale tag separately", () => {
    const r = buildCoverageReport(
      [
        { vendor: "Keen", tags: ["SUPERGRUPPO_Scarpe"] },
        { vendor: "Keen", tags: tag("Scarpe Uomo USA") },
      ],
      SCALES,
      new Set(),
    );
    expect(r.withoutScaleTag).toBe(1);
    expect(r.uncovered).toHaveLength(1);
    expect(r.uncovered[0]?.products).toBe(1);
  });

  it("reports an unrecognised scale tag instead of dropping it", () => {
    const r = buildCoverageReport(
      [{ vendor: "Keen", tags: tag("Scala Inventata") }],
      SCALES,
      new Set(),
    );
    expect(r.uncovered[0]).toMatchObject({
      sigla: null,
      scaleName: null,
      scaleTag: "scala inventata",
    });
  });

  it("ignores products with no vendor", () => {
    const r = buildCoverageReport(
      [{ vendor: "  ", tags: tag("Scarpe Uomo USA") }],
      SCALES,
      new Set(),
    );
    expect(r.uncovered).toHaveLength(0);
  });

  it("puts the busiest gap first", () => {
    const r = buildCoverageReport(
      [
        { vendor: "Ash", tags: tag("Scarpe Donna USA") },
        { vendor: "UGG", tags: tag("Scarpe Donna USA") },
        { vendor: "UGG", tags: tag("Scarpe Donna USA") },
      ],
      SCALES,
      new Set(),
    );
    expect(r.uncovered.map((x) => x.vendor)).toEqual(["UGG", "Ash"]);
  });
  it("ranks US scales above EU ones even when EU has far more products", () => {
    // The generic EU tables are the Italian convention, so an IT-sized brand
    // on them is already getting the best answer available. A US ladder is a
    // guess about the brand's own grading -- which is how Keen and UGG got
    // through. Volume must not bury that.
    const r = buildCoverageReport(
      [
        ...Array.from({ length: 50 }, () => ({
          vendor: "Marchio Italiano",
          tags: tag("Scarpe Donna Italiane"),
        })),
        { vendor: "UGG", tags: tag("Scarpe Donna USA") },
      ],
      SCALES,
      new Set(),
    );
    expect(r.uncovered[0]).toMatchObject({ vendor: "UGG", sourceScale: "US" });
    expect(r.uncovered[1]?.products).toBe(50);
  });

  it("puts an unmatched scale tag ahead of everything", () => {
    // A tag matching no seeded scale is a hole in the seed, not a conversion
    // question, and it is the cheapest thing on the page to close.
    const r = buildCoverageReport(
      [
        { vendor: "UGG", tags: tag("Scarpe Donna USA") },
        { vendor: "Crocs", tags: tag("Scala Mai Vista") },
      ],
      SCALES,
      new Set(),
    );
    expect(r.uncovered[0]).toMatchObject({ vendor: "Crocs", sigla: null });
  });

  it("totals the uncovered products by source system", () => {
    const r = buildCoverageReport(
      [
        { vendor: "UGG", tags: tag("Scarpe Donna USA") },
        { vendor: "Keen", tags: tag("Scarpe Uomo USA") },
        { vendor: "Keen", tags: tag("Scarpe Uomo USA") },
        { vendor: "Marchio Italiano", tags: tag("Scarpe Donna Italiane") },
      ],
      SCALES,
      new Set(),
    );
    expect(r.uncoveredBySource).toEqual([
      { sourceScale: "US", pairs: 2, products: 3 },
      { sourceScale: "EU", pairs: 1, products: 1 },
    ]);
  });
});

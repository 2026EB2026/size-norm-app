import { describe, expect, it } from "vitest";

import {
  buildCoverageReport,
  type CoverageScale,
} from "../../app/lib/processor/coverage";

const SCALES: CoverageScale[] = [
  { sigla: "P", name: "Scarpe Uomo USA", tagValue: "scarpe uomo usa" },
  { sigla: "R", name: "Scarpe Donna USA", tagValue: "scarpe donna usa" },
  { sigla: "I", name: "Scarpe Donna Italiane", tagValue: "scarpe donna italiane" },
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
});

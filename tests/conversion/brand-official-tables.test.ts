import { describe, expect, it } from "vitest";

import {
  ATELIER_SCALES_BY_SIGLA,
  BRAND_OFFICIAL_TABLES_V1,
  GENERIC_CONVERSION_TABLES_V1,
  lookupConversion,
  parseLabel,
} from "../../app/lib/conversion";

const adidas = BRAND_OFFICIAL_TABLES_V1.find(
  (t) => t.brand === "Adidas Originals",
);

describe("official brand charts — shape", () => {
  it("every table carries a brand and targets a seeded scale", () => {
    for (const t of BRAND_OFFICIAL_TABLES_V1) {
      expect(t.brand, "a table without a brand would shadow the generic one")
        .toBeTruthy();
      expect(ATELIER_SCALES_BY_SIGLA.has(t.scaleSigla)).toBe(true);
    }
  });

  it("every sourceLabel is a canonical label of its scale", () => {
    // lookupConversion is handed the canonical label parseLabel produced, so
    // a row keyed on anything else is dead weight.
    for (const t of BRAND_OFFICIAL_TABLES_V1) {
      const labels = new Set(
        ATELIER_SCALES_BY_SIGLA.get(t.scaleSigla)?.labels ?? [],
      );
      for (const m of t.mappings) {
        expect(labels.has(m.sourceLabel), `${t.scaleSigla}: ${m.sourceLabel}`).toBe(
          true,
        );
      }
    }
  });

  it("has no duplicate rows", () => {
    for (const t of BRAND_OFFICIAL_TABLES_V1) {
      const seen = new Set(t.mappings.map((m) => m.sourceLabel));
      expect(seen.size).toBe(t.mappings.length);
    }
  });
});

describe("adidas official chart on SUA", () => {
  const scale = ATELIER_SCALES_BY_SIGLA.get("SUA");
  const tables = [
    ...GENERIC_CONVERSION_TABLES_V1.filter((t) => t.scaleSigla === "SUA"),
    ...BRAND_OFFICIAL_TABLES_V1.filter((t) => t.scaleSigla === "SUA"),
  ];

  function convert(label: string, vendor: string | null) {
    if (scale === undefined) throw new Error("SUA missing from seed");
    const parsed = parseLabel(label, scale);
    if (parsed === null) return null;
    return lookupConversion("SUA", vendor, parsed.canonical, tables);
  }

  it("uses the manufacturer chart for adidas products", () => {
    const r = convert("4", "Adidas Originals");
    expect(r?.fromBrandSpecific).toBe(true);
    expect(r?.matrix).toMatchObject({ us: "4.5", eu: "36⅔", uk: "4" });
  });

  it("corrects the half-size drift of the in-house table", () => {
    // The Atelier table maps UK 4 to EU 37 / US 5; adidas publishes
    // EU 36⅔ / US 4.5. Same product, half a size apart.
    const generic = convert("4", "Some Other Brand");
    expect(generic?.fromBrandSpecific).toBe(false);
    expect(generic?.matrix.us).toBe("5");
    expect(convert("4", "Adidas Originals")?.matrix.us).toBe("4.5");
  });

  it("matches the vendor case-insensitively", () => {
    expect(convert("5", "adidas originals")?.fromBrandSpecific).toBe(true);
  });

  it("resolves half sizes on both the generic and the official table", () => {
    // This used to assert the generic matrix was NULL on half sizes, which
    // was a bug being mistaken for a property: the seed compared "6½" against
    // a master storing "6.5" and matched nothing. Both resolve now.
    for (const label of ["3½", "4½", "5½", "6½"]) {
      const generic = convert(label, "Some Other Brand");
      expect(generic?.matrix.eu, `generic ${label}`).toBeTruthy();

      const official = convert(label, "Adidas Originals");
      expect(official?.fromBrandSpecific).toBe(true);
      expect(official?.matrix.eu, `official ${label}`).toBeTruthy();
      expect(official?.matrix.us).toBeTruthy();
      expect(official?.matrix.cm).toBeTruthy();
    }
  });

  it("still differs from the generic where adidas sizes differently", () => {
    // The reason the official chart exists: adidas runs on thirds of a EU
    // size, so UK 4 is EU 36⅔ for them and a whole EU 37 in-house. Only the
    // official table carries centimetres.
    const official = convert("4", "Adidas Originals");
    const generic = convert("4", "Some Other Brand");
    expect(official?.matrix.eu).toBe("36⅔");
    expect(generic?.matrix.eu).not.toBe("36⅔");
    expect(official?.matrix.cm).toBeTruthy();
    expect(generic?.matrix.cm).toBeNull();
  });

  it("keeps the published ladder monotonic", () => {
    const rows = adidas?.mappings ?? [];
    const mm = rows.map((m) => m.jpMm ?? 0);
    for (let i = 1; i < mm.length; i++) {
      expect(mm[i] as number).toBeGreaterThan(mm[i - 1] as number);
    }
  });

  it("falls back to the generic table for UK 3, which adidas does not list", () => {
    const r = convert("3", "Adidas Originals");
    expect(r?.fromBrandSpecific).toBe(false);
  });
});

describe("Dr. Martens kids on #CE", () => {
  const scale = ATELIER_SCALES_BY_SIGLA.get("#CE");
  const tables = BRAND_OFFICIAL_TABLES_V1.filter((t) => t.scaleSigla === "#CE");

  function convert(label: string, vendor = "Dr. Martens") {
    if (scale === undefined) throw new Error("#CE missing from seed");
    const parsed = parseLabel(label, scale);
    if (parsed === null) return null;
    return lookupConversion("#CE", vendor, parsed.canonical, tables);
  }

  it("resolves every size the catalogue actually uses", () => {
    // The two product shapes: "J" (Junior) and "Y" (Youth).
    const inCatalogue = [
      "100", "110", "115", "120", "130", "010", "020", "025", "030", // J
      "040", "050", // Y
    ];
    for (const label of inCatalogue) {
      const r = convert(label);
      expect(r, `variante ${label}`).not.toBeNull();
      expect(r?.matrix.eu, `EU per ${label}`).toBeTruthy();
      expect(r?.matrix.uk, `UK per ${label}`).toBeTruthy();
    }
  });

  it("reads the zero-padded code as UK tenths", () => {
    expect(convert("100")?.matrix.uk).toBe("10");
    expect(convert("025")?.matrix.uk).toBe("2.5");
    expect(convert("050")?.matrix.uk).toBe("5");
  });

  it("puts UK 1 after UK 13, not in the infant range", () => {
    // A single product carries both "130" and "010"; the ladder wraps, so
    // "010" is EU 33 (junior) and never EU 17 (3-6 months).
    expect(convert("130")?.matrix.eu).toBe("32");
    expect(convert("010")?.matrix.eu).toBe("33");
  });

  it("keeps the EU ladder strictly increasing along the wrap", () => {
    const order = ["100", "105", "110", "115", "120", "130", "010", "015", "020", "025", "030", "040", "050"];
    const eu = order.map((l) => Number(convert(l)?.matrix.eu));
    for (let i = 1; i < eu.length; i++) {
      expect(eu[i] as number, `${order[i]} dopo ${order[i - 1]}`).toBeGreaterThan(
        eu[i - 1] as number,
      );
    }
  });

  it("leaves US empty where the manufacturer publishes only women's", () => {
    expect(convert("040")?.matrix.us).toBeNull();
    expect(convert("050")?.matrix.us).toBeNull();
    expect(convert("030")?.matrix.us).toBe("4");
  });
});

describe("Crocs kid scale (#CR)", () => {
  it("covers every label the ERP can send", () => {
    const scale = ATELIER_SCALES_BY_SIGLA.get("#CR");
    const table = BRAND_OFFICIAL_TABLES_V1.find(
      (t) => t.scaleSigla === "#CR" && t.brand === "Crocs",
    );
    expect(scale).toBeDefined();
    expect(table).toBeDefined();
    for (const label of (scale?.labels ?? []) as string[]) {
      expect(
        table?.mappings.some((m) => m.sourceLabel === label),
        `missing ${label}`,
      ).toBe(true);
    }
  });

  it("keeps the C-to-J wrap going up, and invents no UK column", () => {
    const t = BRAND_OFFICIAL_TABLES_V1.find(
      (x) => x.scaleSigla === "#CR" && x.brand === "Crocs",
    );
    const mm = (t?.mappings ?? []).map((m) => m.jpMm ?? 0);
    for (let i = 1; i < mm.length; i++) {
      expect(mm[i] as number).toBeGreaterThan(mm[i - 1] as number);
    }
    // Crocs publishes no UK sizes for kids.
    for (const m of t?.mappings ?? []) expect(m.uk).toBeNull();
  });
});

describe("New Balance", () => {
  const nb = BRAND_OFFICIAL_TABLES_V1.filter((t) => t.brand === "New Balance");

  it("covers all four scales the ERP actually sends", () => {
    const siglas = new Set(nb.map((t) => t.scaleSigla));
    for (const s of ["BQ", "AG", "P", "R", "#BM"]) {
      expect(siglas.has(s), `missing ${s}`).toBe(true);
    }
  });

  it("uses New Balance's own EU mapping, not the house one", () => {
    // NB puts US men 10 at EU 44; the generic men's table says EU 43.
    const p = nb.find((t) => t.scaleSigla === "P");
    expect(p?.mappings.find((m) => m.sourceLabel === "10")?.eu).toBe("44");
    // On kids the gap reaches two sizes: US kid 13 is EU 31 for NB, 29 here.
    const bm = nb.find((t) => t.scaleSigla === "#BM");
    expect(bm?.mappings.find((m) => m.sourceLabel === "K13")?.eu).toBe("31");
  });

  it("keeps the compound label on the M/W scale", () => {
    const bq = nb.find((t) => t.scaleSigla === "BQ");
    const row = bq?.mappings.find((m) => m.sourceLabel === "M6/W7.5");
    expect(row?.us).toBe("M6/W7.5");
    expect(row?.eu).toBe("38.5");
  });

  it("leaves the source's one typo blank instead of propagating it", () => {
    // newbalance.it prints UK 5 on the kid EU 34.5 row, between UK 1.5 and 2.5.
    const bm = nb.find((t) => t.scaleSigla === "#BM");
    expect(bm?.mappings.find((m) => m.sourceLabel === "2.5")?.uk).toBeNull();
  });

  it("resolves every label of the kid scale", () => {
    const scale = ATELIER_SCALES_BY_SIGLA.get("#BM");
    const bm = nb.find((t) => t.scaleSigla === "#BM");
    for (const label of (scale?.labels ?? []) as string[]) {
      expect(bm?.mappings.some((m) => m.sourceLabel === label), label).toBe(true);
    }
  });
});

describe("Keen official chart on P and R", () => {
  function convert(sigla: string, label: string, vendor: string | null) {
    const scale = ATELIER_SCALES_BY_SIGLA.get(sigla);
    if (scale === undefined) throw new Error(`${sigla} missing from seed`);
    const tables = [
      ...GENERIC_CONVERSION_TABLES_V1.filter((t) => t.scaleSigla === sigla),
      ...BRAND_OFFICIAL_TABLES_V1.filter((t) => t.scaleSigla === sigla),
    ];
    const parsed = parseLabel(label, scale);
    if (parsed === null) return null;
    return lookupConversion(sigla, vendor, parsed.canonical, tables);
  }

  it("reads men's US 7½ the way Keen publishes it", () => {
    // The row the merchant checked on a live PDP: Keen's own guide says
    // US 7.5 = UK 6.5 = EU 40 = 25.5 cm.
    const r = convert("P", "7½", "Keen");
    expect(r?.fromBrandSpecific).toBe(true);
    expect(r?.matrix).toMatchObject({ us: "7.5", eu: "40", uk: "6.5" });
    expect(r?.matrix.jpMm).toBe(255);
  });

  it("corrects the generic men's master, which drifts half a size", () => {
    const generic = convert("P", "7½", "Some Other Brand");
    expect(generic?.fromBrandSpecific).toBe(false);
    expect(generic?.matrix.eu).toBe("40.5");
    expect(convert("P", "7½", "Keen")?.matrix.eu).toBe("40");
  });

  it("falls through to the generic table below Keen's ladder", () => {
    // Keen publishes nothing under US 7, so those labels must not be guessed.
    expect(convert("P", "6", "Keen")?.fromBrandSpecific).toBe(false);
  });

  it("reads women's US 7½ the way Keen publishes it", () => {
    const r = convert("R", "7½", "Keen");
    expect(r?.fromBrandSpecific).toBe(true);
    expect(r?.matrix).toMatchObject({ us: "7.5", eu: "38", uk: "5" });
    expect(r?.matrix.jpMm).toBe(245);
  });

  it("matches the vendor string case-insensitively", () => {
    expect(convert("P", "9", "KEEN")?.fromBrandSpecific).toBe(true);
  });
});

describe("UGG official chart on R", () => {
  function convert(label: string, vendor: string | null) {
    const scale = ATELIER_SCALES_BY_SIGLA.get("R");
    if (scale === undefined) throw new Error("R missing from seed");
    const tables = [
      ...GENERIC_CONVERSION_TABLES_V1.filter((t) => t.scaleSigla === "R"),
      ...BRAND_OFFICIAL_TABLES_V1.filter((t) => t.scaleSigla === "R"),
    ];
    const parsed = parseLabel(label, scale);
    if (parsed === null) return null;
    return lookupConversion("R", vendor, parsed.canonical, tables);
  }

  it("reads US 8 the way UGG publishes it", () => {
    // The Classic Ultra Mini the merchant checked on a live PDP.
    const r = convert("8", "UGG");
    expect(r?.fromBrandSpecific).toBe(true);
    expect(r?.matrix).toMatchObject({ us: "8", eu: "39", uk: "6" });
    expect(r?.matrix.jpMm).toBe(250);
  });

  it("corrects a full size, not half of one", () => {
    // Keen drifted half a size against the generic master; UGG drifts a
    // whole one, and the UK column with it.
    const generic = convert("8", "Some Other Brand");
    expect(generic?.matrix).toMatchObject({ eu: "38", uk: "5" });
    expect(convert("8", "UGG")?.matrix).toMatchObject({ eu: "39", uk: "6" });
  });

  it("keeps EU - UK at 33 across the whole ladder", () => {
    for (const label of ["5", "7", "8½", "11"]) {
      const m = convert(label, "UGG")?.matrix;
      expect(Number(m?.eu) - Number(m?.uk)).toBe(33);
    }
  });

  it("falls through to the generic table below UGG's ladder", () => {
    // UGG publishes nothing under US 5.
    expect(convert("4", "UGG")?.fromBrandSpecific).toBe(false);
  });

});

describe("UGG official chart on P and #BM", () => {
  function convert(sigla: string, label: string, vendor: string | null) {
    const scale = ATELIER_SCALES_BY_SIGLA.get(sigla);
    if (scale === undefined) throw new Error(`${sigla} missing from seed`);
    const tables = [
      ...GENERIC_CONVERSION_TABLES_V1.filter((t) => t.scaleSigla === sigla),
      ...BRAND_OFFICIAL_TABLES_V1.filter((t) => t.scaleSigla === sigla),
    ];
    const parsed = parseLabel(label, scale);
    if (parsed === null) return null;
    return lookupConversion(sigla, vendor, parsed.canonical, tables);
  }

  it("leaves the men's EU and UK exactly where the generic master had them", () => {
    // The women's chart was a full size out; the men's is not out at all.
    // If a future edit moves these, it is a regression, not a correction.
    for (const label of ["4", "7½", "10", "13"]) {
      const brand = convert("P", label, "UGG")?.matrix;
      const generic = convert("P", label, "Some Other Brand")?.matrix;
      expect(brand?.eu).toBe(generic?.eu);
      expect(brand?.uk).toBe(generic?.uk);
    }
  });

  it("corrects the men's foot length, which the generic master compresses", () => {
    expect(convert("P", "13", "Some Other Brand")?.matrix.jpMm).toBe(275);
    expect(convert("P", "13", "UGG")?.matrix.jpMm).toBe(310);
  });

  it("keeps K13 and youth 1 apart on the kid scale", () => {
    // The little-kid run ends at K13 and the youth run restarts at 1. Read
    // as one ladder they collide; UGG puts a size and a half between them.
    const k13 = convert("#BM", "K13", "UGG");
    const youth1 = convert("#BM", "1", "UGG");
    expect(k13?.fromBrandSpecific).toBe(true);
    expect(youth1?.fromBrandSpecific).toBe(true);
    expect(k13?.matrix.eu).toBe("31");
    expect(youth1?.matrix.eu).toBe("32.5");
  });

  it("copies the kid UK wrap as UGG publishes it", () => {
    // UK runs ... 12, 13, then back to 1. Looks like a typo; it is not.
    expect(convert("#BM", "K13", "UGG")?.matrix.uk).toBe("12");
    expect(convert("#BM", "1", "UGG")?.matrix.uk).toBe("13");
    expect(convert("#BM", "2", "UGG")?.matrix.uk).toBe("1");
  });

  it("falls through for kid sizes UGG does not publish", () => {
    // No half sizes, nothing below 4T.
    expect(convert("#BM", "K2", "UGG")?.fromBrandSpecific).toBe(false);
    expect(convert("#BM", "K6.5", "UGG")?.fromBrandSpecific).toBe(false);
  });

  it("leaves UGG unisex on the generic ladder: no product uses that scale", () => {
    // UGG publishes a unisex chart with separate men's and women's US
    // columns. AG carries one US axis, and nothing in the catalogue sits on
    // it, so guessing which column it means buys nothing.
    expect(convert("AG", "9", "UGG")?.fromBrandSpecific).toBe(false);
  });
});

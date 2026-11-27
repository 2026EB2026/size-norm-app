import {
  ATELIER_SCALES_V1,
  BRAND_CM_OVERRIDES_V1,
  BRAND_CONVERSION_TABLES_V1,
  BRAND_OFFICIAL_TABLES_V1,
  BRAND_SCALES_V1,
  GENERIC_CONVERSION_TABLES_V1,
} from "../conversion";
import type {
  ConversionMapping,
  ConversionTable,
  Gender,
  SizeScale,
  SourceScale,
} from "../conversion";
import {
  ensureMetafieldDefinitions,
  type Admin,
} from "../shopify/client";
import { normalizeScaleTagValue } from "../processor/scale-tag";
import prisma from "../../db.server";

/** Maps engine Gender → Prisma enum form. */
function toPrismaGender(g: Gender): "MEN" | "WOMEN" | "UNISEX" | "KID" {
  switch (g) {
    case "men":
      return "MEN";
    case "women":
      return "WOMEN";
    case "unisex":
      return "UNISEX";
    case "kid":
      return "KID";
  }
}

/** Maps engine SourceScale → Prisma enum form. */
function toPrismaSourceScale(
  s: SourceScale,
): "US" | "EU" | "UK" | "JP_MM" | "DOUBLE" | "MW_COMBINED" {
  return s;
}

/** Cache of which shops have had metafield definitions ensured in this process. */
const metafieldDefsEnsuredInProcess = new Set<string>();
/**
 * Cache of which shops have had brand scales seeded in this process.
 *
 * The seed value embeds the CM-overrides revision so that updating the
 * overrides file bumps the key and forces a re-seed at the next visit,
 * propagating new CM data to every shop's existing tables. Bump
 * BRAND_SEED_REVISION whenever you ship breaking changes to the brand
 * scales seed or its CM-overrides companion file.
 */
const BRAND_SEED_REVISION = "v20-ugg-women";
const brandScalesSeededInProcess = new Set<string>();

/**
 * Merges hand-sourced CM data from {@link BRAND_CM_OVERRIDES_V1} into the
 * mapping rows of a brand-specific conversion table. Returns a new array
 * with the overrides applied; the input is not mutated. Mappings whose
 * sourceLabel doesn't appear in the override map are passed through
 * unchanged, preserving every other field of each row.
 */
function applyCmOverrides(
  scaleSigla: string,
  mappings: ConversionMapping[],
): ConversionMapping[] {
  const overrides = BRAND_CM_OVERRIDES_V1[scaleSigla];
  if (overrides === undefined) return mappings;
  return mappings.map((m) => {
    const cm = overrides[m.sourceLabel];
    if (cm === undefined) return m;
    return { ...m, cm };
  });
}

/**
 * Enriches the scale's `aliases` map so that variant labels in any of the
 * canonical column systems (US/EU/UK/CM/JP-mm) resolve to the scale's
 * native `sourceLabel`. This lets a product whose variants are labelled
 * "39, 40, 41" (EU) still process correctly even when the assigned scale
 * was uploaded with US sourceLabels — `parseLabel` will see "39" in the
 * aliases map and return the canonical US sourceLabel for `lookupConversion`.
 *
 * The merge is conservative: existing aliases from the seed always win
 * over auto-derived ones. We only fill in keys that aren't already
 * present, and only when the column value differs from the sourceLabel
 * itself (no point aliasing "9" → "9").
 */
function enrichAliasesFromTable(
  baseAliases: Record<string, string>,
  mappings: ConversionMapping[],
  /**
   * The scale's own canonical labels. A foreign-column value that collides
   * with one of them must NOT become an alias: on a UK-based scale, US 4 is
   * UK 3, so aliasing "4" → "3" would hijack every variant genuinely
   * labelled UK 4 and shift it a full size down.
   */
  labels: string[],
): Record<string, string> {
  const aliases: Record<string, string> = { ...baseAliases };
  // Pre-build a Set of existing alias keys (lowercased) so we don't
  // double-add and don't overwrite manually-curated entries.
  const existing = new Set(Object.keys(aliases).map((k) => k.toLowerCase()));
  const native = new Set(labels.map((l) => l.toLowerCase()));

  const addAlias = (
    key: string | number | null | undefined,
    canonical: string,
  ): void => {
    if (key === null || key === undefined) return;
    const k = String(key).trim();
    if (k.length === 0 || k === canonical) return;
    const kLower = k.toLowerCase();
    if (existing.has(kLower)) return;
    if (native.has(kLower)) return;
    aliases[k] = canonical;
    existing.add(kLower);
  };

  for (const m of mappings) {
    const canonical = m.sourceLabel;
    addAlias(m.us, canonical);
    addAlias(m.eu, canonical);
    addAlias(m.uk, canonical);
    addAlias(m.cm, canonical);
    addAlias(m.jpMm, canonical);
    // Extended columns from the parser (fr, jp, kr, gender-specific
    // variants) also count — a variant labelled with a Japanese mondopoint
    // cm value (e.g. "240") or a French Paris-point should still match.
    addAlias(m.fr, canonical);
    addAlias(m.jp, canonical);
    addAlias(m.kr, canonical);
    addAlias(m.usM, canonical);
    addAlias(m.usW, canonical);
    addAlias(m.euM, canonical);
    addAlias(m.euW, canonical);
    addAlias(m.ukM, canonical);
    addAlias(m.ukW, canonical);
    addAlias(m.cmM, canonical);
    addAlias(m.cmW, canonical);
  }

  return aliases;
}

/**
 * Upserts one official manufacturer chart: a conversion table carrying a
 * `brand`, attached to an existing scale.
 *
 * Keyed on (scaleSigla, brand) rather than (scaleSigla, null), so it sits
 * alongside the generic table instead of replacing it — `lookupConversion`
 * picks the brand one for matching vendors and falls back to the generic one
 * for everyone else, and for rows the manufacturer doesn't publish.
 *
 * A merchant who has marked the table validated (`isSeed = false`) owns it
 * from then on and the seed stops touching its mappings.
 */
async function upsertBrandOfficialTable(
  tx: typeof prisma,
  shopDomain: string,
  table: ConversionTable,
): Promise<void> {
  const existing = await tx.conversionTable.findFirst({
    where: { shopDomain, scaleSigla: table.scaleSigla, brand: table.brand },
  });
  if (existing !== null) {
    if (!existing.isSeed) return;
    await tx.conversionTable.update({
      where: { id: existing.id },
      data: { mappings: table.mappings as never },
    });
    return;
  }
  await tx.conversionTable.create({
    data: {
      shopDomain,
      scaleSigla: table.scaleSigla,
      brand: table.brand,
      isSeed: true,
      mappings: table.mappings as never,
    },
  });
}

/**
 * Decides whether this seed run may rewrite an existing scale’s ERP tag link.
 *
 * Yes when the stored link is still exactly what the seed would have derived
 * from the stored name: that is the fingerprint of a value nobody has touched,
 * so correcting it takes nothing away from the merchant. No as soon as the two
 * diverge, because the scale’s admin page lets the merchant set this field
 * and a hand-made link must outrank ours.
 */
/** The ERP link a scale should carry: its own override, else its name. */
function scaleTagValue(scale: SizeScale): string {
  return normalizeScaleTagValue(scale.tagValue ?? scale.name);
}

async function tagValuePatch(
  tx: typeof prisma,
  shopDomain: string,
  scale: SizeScale,
  tagValue: string | null,
): Promise<{ tagValue?: string | null }> {
  if (tagValue === null) return {};
  const existing = await tx.sizeScale.findUnique({
    where: { shopDomain_sigla: { shopDomain, sigla: scale.sigla } },
    select: { name: true, tagValue: true },
  });
  if (existing === null) return {};
  if (existing.tagValue === tagValue) return {};
  const untouched =
    existing.tagValue === normalizeScaleTagValue(existing.name);
  if (!untouched) return {};
  // Another scale may already hold the value (the column is unique per shop).
  // Losing the whole seed run over it would be far worse than leaving this
  // one link stale, so step aside and let the merchant resolve the clash.
  const clash = await tx.sizeScale.findFirst({
    where: { shopDomain, tagValue, NOT: { sigla: scale.sigla } },
    select: { sigla: true },
  });
  if (clash !== null) {
    console.warn(
      `[size-norm] not relinking ${scale.sigla} to "${tagValue}": already on ${clash.sigla}`,
    );
    return {};
  }
  return { tagValue };
}

/**
 * Upserts a single scale + (optionally) its generic conversion table for one
 * shop. Used for both ATELIER and BRAND scales.
 */
async function upsertScale(
  tx: typeof prisma,
  shopDomain: string,
  scale: SizeScale,
  table: ConversionTable | null,
  /**
   * Normalized `SCALATAGLIE_` tag value that selects this scale, or null for
   * brand scales (the ERP never references those by tag).
   *
   * Refreshed on update ONLY while the stored value is still the one the seed
   * derived from the stored name — i.e. nobody has edited it on the scale’s
   * admin page, which is allowed to own this field. That keeps the merchant’s
   * link intact while letting a wrong one ship a correction: `#BK` went out
   * linked to "bambino scarpe it 14-22,5" against an ERP that writes
   * "...14-22", and 46 kid products matched no scale at all until it changed.
   */
  tagValue: string | null,
): Promise<void> {
  // Auto-derive cross-scale aliases from the conversion table so that
  // variants labelled in US/EU/UK/CM (any column) resolve to the scale's
  // native sourceLabel during processing. Seed-provided aliases always
  // win — the enrichment only fills in keys that aren't already present.
  const enrichedAliases =
    table === null
      ? scale.aliases
      : enrichAliasesFromTable(scale.aliases, table.mappings, scale.labels);

  await tx.sizeScale.upsert({
    where: { shopDomain_sigla: { shopDomain, sigla: scale.sigla } },
    create: {
      shopDomain,
      sigla: scale.sigla,
      name: scale.name,
      tagValue,
      gender: toPrismaGender(scale.gender),
      sourceScale: toPrismaSourceScale(scale.sourceScale),
      labels: scale.labels,
      aliases: enrichedAliases,
    },
    // Refresh aliases AND labels on every seed run so corrections reach
    // existing shops without requiring uninstall.
    //
    // Labels used to be create-only, to protect a merchant who had edited a
    // scale by hand. That protection cost more than it saved: `#CE` shipped
    // with four labels parsed wrongly out of taglie.xlsx, and every Dr.
    // Martens kid product failed to resolve its size with no way to fix it
    // short of uninstalling. Seed data that cannot be corrected in place is
    // worse than seed data that can overwrite a hand edit — and the admin
    // still lets the merchant re-apply theirs afterwards.
    update: {
      aliases: enrichedAliases,
      labels: scale.labels,
      ...(await tagValuePatch(tx, shopDomain, scale, tagValue)),
    },
  });

  if (table === null) return;
  const existing = await tx.conversionTable.findFirst({
    where: {
      shopDomain,
      scaleSigla: table.scaleSigla,
      brand: null,
    },
  });
  if (existing !== null) {
    // If the merchant has marked the table as validated (isSeed=false), keep
    // their data — they own it. If it's still a seed, refresh the mappings
    // so bug fixes in our seed data propagate to existing shops.
    if (!existing.isSeed) return;
    await tx.conversionTable.update({
      where: { id: existing.id },
      data: { mappings: table.mappings as never },
    });
    return;
  }
  await tx.conversionTable.create({
    data: {
      shopDomain,
      scaleSigla: table.scaleSigla,
      brand: null,
      isSeed: true,
      mappings: table.mappings as never,
    },
  });
}

/**
 * Idempotent first-install seed.
 *
 * On the first authenticated visit by a merchant, this:
 *   1. Upserts the `Shop` row (so `installedAt` is recorded).
 *   2. Creates Shopify Metafield Definitions for the `size_norm` namespace
 *      (idempotent — each definition swallows `TAKEN` errors).
 *   3. If `Shop.seededAt` is null, inserts the 28 Atelier scales + 28 generic
 *      conversion tables.
 *   4. Independent of `seededAt`: seeds the brand-official scales (120 scales
 *      with their generic conversion tables) — these are upserts so safe to
 *      re-run. Cached per-process so warm requests are no-ops.
 *   5. Sets `Shop.seededAt = now()` after Atelier seed.
 */
export async function ensureSeed(
  shopDomain: string,
  admin: Admin,
): Promise<void> {
  const shop = await prisma.shop.upsert({
    where: { shopDomain },
    create: { shopDomain },
    update: {},
  });

  // Step 2 — Metafield Definitions
  if (!metafieldDefsEnsuredInProcess.has(shopDomain)) {
    try {
      await ensureMetafieldDefinitions(admin);
      metafieldDefsEnsuredInProcess.add(shopDomain);
    } catch (e) {
      // eslint-disable-next-line no-undef, no-console
      console.warn(
        `[size-norm] ensureMetafieldDefinitions failed for ${shopDomain}:`,
        e instanceof Error ? e.message : e,
      );
    }
  }

  // Step 3 — Atelier seed (one-shot via seededAt)
  if (shop.seededAt === null) {
    await prisma.$transaction(async (tx) => {
      for (const scale of ATELIER_SCALES_V1) {
        const table = GENERIC_CONVERSION_TABLES_V1.find(
          (t) => t.scaleSigla === scale.sigla,
        );
        // Atelier scales are the ones the ERP names in its
        // `SCALATAGLIE_<name>` product tag, so they carry the tag link.
        await upsertScale(
          tx as typeof prisma,
          shopDomain,
          scale,
          table ?? null,
          scaleTagValue(scale),
        );
      }
      await tx.shop.update({
        where: { shopDomain },
        data: { seededAt: new Date() },
      });
    }, {
      // Here the transaction earns its keep: `seededAt` must not be set
      // unless every scale landed. But 29 scales and their tables are far
      // more than Prisma's 5-second default allows against a remote
      // Postgres, so the window is set explicitly.
      maxWait: 15_000,
      timeout: 120_000,
    });
  }

  // Step 4 — Brand scales (idempotent, cached per-process). Runs once per
  // Vercel cold start (per revision); afterwards a quick Set check skips
  // the DB work. The cache key includes BRAND_SEED_REVISION so that
  // shipping a new overrides revision invalidates the in-memory cache and
  // refreshes the mappings in every shop's existing seed tables.
  const cacheKey = `${shopDomain}@${BRAND_SEED_REVISION}`;
  if (!brandScalesSeededInProcess.has(cacheKey)) {
    try {
      // Deliberately NOT one transaction. These are idempotent upserts, and
      // the set has grown to 29 Atelier scales, 120 brand scales and 131
      // official charts — roughly 700 round trips. Prisma's interactive
      // transactions time out after 5 seconds by default, so wrapping the
      // lot guaranteed a P2028 on every request: the catch below swallowed
      // it, the cache flag never got set, and each /app load paid the full
      // cost again before rendering.
      //
      // Atomicity buys nothing here: a run that stops halfway leaves the
      // rows it already wrote, and the next request redoes the rest.
      {
        const tx = prisma;
        // Atelier scales are seeded once (step 3), but their alias maps must
        // still be refreshed when the derivation rules change — the
        // foreign-column enrichment used to shadow a scale's own labels, so
        // shops seeded before the fix carry aliases like UK "4" → "3".
        for (const scale of ATELIER_SCALES_V1) {
          const table = GENERIC_CONVERSION_TABLES_V1.find(
            (t) => t.scaleSigla === scale.sigla,
          );
          await upsertScale(
            tx as typeof prisma,
            shopDomain,
            scale,
            table ?? null,
            scaleTagValue(scale),
          );
        }
        for (const scale of BRAND_SCALES_V1) {
          const baseTable = BRAND_CONVERSION_TABLES_V1.find(
            (t) => t.scaleSigla === scale.sigla,
          );
          // Apply hand-sourced CM overrides on the way in. The original
          // seed array is untouched; only the per-shop DB rows receive
          // the patched mappings.
          const table: ConversionTable | null =
            baseTable === undefined
              ? null
              : {
                  ...baseTable,
                  mappings: applyCmOverrides(
                    baseTable.scaleSigla,
                    baseTable.mappings,
                  ),
                };
          await upsertScale(tx as typeof prisma, shopDomain, scale, table, null);
        }
        // Official manufacturer charts, attached to an existing scale for
        // one vendor. Unlike the generic tables these carry a `brand`, so
        // lookupConversion prefers them for that vendor's products.
        for (const table of BRAND_OFFICIAL_TABLES_V1) {
          await upsertBrandOfficialTable(tx as typeof prisma, shopDomain, table);
        }
        // Drop official charts we no longer ship. Upserting alone is not
        // enough: a table removed from the seed would otherwise sit in the
        // DB forever and keep winning over the generic one, because
        // lookupConversion prefers any brand-specific match. That is how
        // Isabel Marant kept resolving a size out after its chart was
        // withdrawn.
        //
        // Only seed rows are pruned. A table the merchant has validated
        // (isSeed=false) is theirs and survives, even if we stop shipping
        // our version of it.
        const shipped = new Set(
          BRAND_OFFICIAL_TABLES_V1.map((t) => `${t.scaleSigla}\u0000${t.brand}`),
        );
        const existingOfficial = await tx.conversionTable.findMany({
          where: { shopDomain, brand: { not: null }, isSeed: true },
          select: { id: true, scaleSigla: true, brand: true },
        });
        const stale = existingOfficial
          .filter((t) => !shipped.has(`${t.scaleSigla}\u0000${t.brand}`))
          .map((t) => t.id);
        if (stale.length > 0) {
          await tx.conversionTable.deleteMany({ where: { id: { in: stale } } });
        }
      }
      brandScalesSeededInProcess.add(cacheKey);
    } catch (e) {
      // eslint-disable-next-line no-undef, no-console
      console.warn(
        `[size-norm] brand-scales seed failed for ${shopDomain}:`,
        e instanceof Error ? e.message : e,
      );
      // Leave the flag unset so the next request retries.
    }
  }
}

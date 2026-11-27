import type { Admin } from "./client";

/**
 * Walks the footwear catalogue reading only what the coverage report needs:
 * each product's vendor and its `SCALATAGLIE_` tag.
 *
 * Deliberately NOT a reuse of `fetchProductIdPage`: that one returns ids so
 * the bulk functions can hand one product per Inngest step, and it pages at
 * 50. Here nothing is processed per product — we only tally — so the page
 * size is the Shopify maximum and the whole walk happens in one request.
 */
export const LIST_FOOTWEAR_VENDORS = `#graphql
  query ListFootwearVendors($first: Int!, $after: String, $query: String!) {
    products(first: $first, after: $after, query: $query) {
      nodes {
        vendor
        tags
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
` as const;

/**
 * Shopify search that selects footwear. The ERP marks every shoe with
 * `SUPERGRUPPO_Scarpe`; that tag, not `product_type`, is the signal the
 * processor trusts first.
 */
export const FOOTWEAR_QUERY = "tag:SUPERGRUPPO_Scarpe";

/** Shopify's maximum page size for a product connection. */
const PAGE_SIZE = 250;

/**
 * Hard stop, so a catalogue that grows past expectations degrades into a
 * partial report rather than a timed-out page. 40 x 250 = 10,000 products
 * against roughly 5,000 pairs of shoes today.
 */
const MAX_PAGES = 40;

export interface FootwearProductRow {
  vendor: string;
  tags: string[];
}

export interface FootwearWalk {
  rows: FootwearProductRow[];
  /** True when MAX_PAGES ran out before the catalogue did. */
  truncated: boolean;
}

export async function fetchFootwearProducts(
  admin: Admin,
  options: { query?: string } = {},
): Promise<FootwearWalk> {
  const query = options.query ?? FOOTWEAR_QUERY;
  const rows: FootwearProductRow[] = [];
  let after: string | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await admin.graphql(LIST_FOOTWEAR_VENDORS, {
      variables: { first: PAGE_SIZE, after, query },
    });
    const json = (await response.json()) as {
      data?: {
        products?: {
          nodes: { vendor: string | null; tags: string[] }[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      };
      errors?: { message: string }[];
    };
    if (json.errors !== undefined && json.errors.length > 0) {
      throw new Error(
        `GraphQL errors listing footwear vendors: ${json.errors
          .map((e) => e.message)
          .join("; ")}`,
      );
    }
    const products = json.data?.products;
    if (products === undefined) break;

    for (const node of products.nodes) {
      rows.push({ vendor: node.vendor ?? "", tags: node.tags });
    }
    if (!products.pageInfo.hasNextPage) return { rows, truncated: false };
    after = products.pageInfo.endCursor;
  }
  return { rows, truncated: true };
}

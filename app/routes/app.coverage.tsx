import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { fetchFootwearProducts } from "../lib/shopify/footwear-vendors";
import { buildCoverageReport } from "../lib/processor/coverage";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shopDomain = session.shop;

  const [walk, scales, brandTables] = await Promise.all([
    fetchFootwearProducts(admin),
    prisma.sizeScale.findMany({
      where: { shopDomain },
      select: {
        sigla: true,
        name: true,
        tagValue: true,
        sourceScale: true,
      },
    }),
    prisma.conversionTable.findMany({
      where: { shopDomain, NOT: { brand: null } },
      select: { scaleSigla: true, brand: true },
    }),
  ]);

  const brandTableKeys = new Set(
    brandTables.map((t) => `${t.scaleSigla}|${(t.brand ?? "").toLowerCase()}`),
  );
  const report = buildCoverageReport(walk.rows, scales, brandTableKeys);

  return {
    truncated: walk.truncated,
    scanned: report.totalProducts,
    withoutScaleTag: report.withoutScaleTag,
    uncovered: report.uncovered,
    uncoveredBySource: report.uncoveredBySource,
    coveredCount: report.covered.length,
    coveredProducts: report.covered.reduce((n, r) => n + r.products, 0),
    uncoveredProducts: report.uncovered.reduce((n, r) => n + r.products, 0),
  };
};

export default function Coverage() {
  const {
    truncated,
    scanned,
    withoutScaleTag,
    uncovered,
    uncoveredBySource,
    coveredCount,
    coveredProducts,
    uncoveredProducts,
  } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Copertura guide di marca">
      <s-section heading="Stato del catalogo calzature">
        <s-stack direction="inline" gap="small">
          <s-badge tone="neutral">{`${scanned} prodotti analizzati`}</s-badge>
          <s-badge tone="success">
            {`${coveredProducts} con guida di marca`}
          </s-badge>
          <s-badge tone={uncoveredProducts > 0 ? "warning" : "success"}>
            {`${uncoveredProducts} su tabella generica`}
          </s-badge>
        </s-stack>

        <s-paragraph color="subdued">
          Quando un marchio non ha una tabella propria, la conversione ricade
          sul master generico <s-text type="strong">senza segnalare nulla</s-text>
          : il prodotto si converte, scrive i metafield e mostra una matrice
          plausibile. È così che Keen è arrivata in vetrina con mezza taglia di
          scarto su ogni paio. Questa pagina elenca i marchi che si trovano in
          quella condizione adesso.
        </s-paragraph>
        <s-paragraph color="subdued">
          È un elenco di <s-text type="strong">copertura</s-text>, non di
          errori. Un marchio senza guida può benissimo calzare standard; uno
          con guida può averla sbagliata. Serve a decidere cosa controllare,
          non a dire cosa è rotto.
        </s-paragraph>

        {uncoveredBySource.length > 0 && (
          <s-stack direction="block" gap="small-200">
            <s-paragraph>
              <s-text type="strong">Dove si concentra il rischio.</s-text> Le
              tabelle generiche EU <s-text type="strong">sono</s-text> la
              convenzione italiana: un marchio a taglie IT senza guida propria
              sta già ricevendo la risposta migliore disponibile. Le scale US e
              UK no — lì ogni marchio grada sulla propria forma, ed è dove
              stavano sia Keen sia UGG. L&apos;elenco è ordinato di conseguenza.
            </s-paragraph>
            <s-stack direction="inline" gap="small">
              {uncoveredBySource.map((b) => (
                <s-badge
                  key={b.sourceScale}
                  tone={
                    b.sourceScale === "US" || b.sourceScale === "UK"
                      ? "warning"
                      : "neutral"
                  }
                >
                  {`${b.sourceScale === "?" ? "scala non trovata" : b.sourceScale}: ${b.products} prodotti, ${b.pairs} marchi`}
                </s-badge>
              ))}
            </s-stack>
          </s-stack>
        )}

        {truncated && (
          <s-banner tone="warning">
            Il catalogo supera il limite di scansione della pagina: l&apos;elenco
            qui sotto è parziale.
          </s-banner>
        )}
        {withoutScaleTag > 0 && (
          <s-paragraph color="subdued">
            {`${withoutScaleTag} prodotti non hanno un tag SCALATAGLIE_ utilizzabile e non sono conteggiati: per quelli il problema è a monte, nell'export dell'ERP.`}
          </s-paragraph>
        )}
      </s-section>

      <s-section
        heading={`${uncovered.length} marchi senza guida propria`}
      >
        {uncovered.length === 0 ? (
          <s-paragraph color="subdued">
            Ogni marchio con calzature in catalogo ha una tabella propria sulla
            scala che usa.
          </s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Marchio</s-table-header>
              <s-table-header>Scala</s-table-header>
              <s-table-header>Sigla</s-table-header>
              <s-table-header>Base</s-table-header>
              <s-table-header>Prodotti</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {uncovered.map((r) => (
                <s-table-row key={`${r.vendor}|${r.sigla ?? r.scaleTag ?? ""}`}>
                  <s-table-cell>
                    <s-text type="strong">{r.vendor}</s-text>
                  </s-table-cell>
                  <s-table-cell>
                    {r.scaleName ?? (
                      <s-text color="subdued">
                        {`tag non riconosciuto: ${r.scaleTag ?? "-"}`}
                      </s-text>
                    )}
                  </s-table-cell>
                  <s-table-cell>{r.sigla ?? "—"}</s-table-cell>
                  <s-table-cell>
                    {r.sourceScale === null ? (
                      "—"
                    ) : r.sourceScale === "US" || r.sourceScale === "UK" ? (
                      <s-badge tone="warning">{r.sourceScale}</s-badge>
                    ) : (
                      <s-badge tone="neutral">{r.sourceScale}</s-badge>
                    )}
                  </s-table-cell>
                  <s-table-cell>{r.products}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      <s-section heading="Per confronto">
        <s-paragraph color="subdued">
          {`${coveredCount} coppie marchio/scala hanno una guida ufficiale, per un totale di ${coveredProducts} prodotti.`}
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};

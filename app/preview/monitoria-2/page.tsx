import { requireCatalogPreview } from "@/src/billing/catalog-preview";
import { LandingFooter, LandingHeader } from "@/src/components/landing/hero";
import { PlanQuotes } from "./plan-quotes";

export const dynamic = "force-dynamic";
export const metadata = { title: "Simulação de planos", robots: { index: false, follow: false } };

export default async function CatalogPreviewPage() {
  const { catalog } = await requireCatalogPreview();
  return <>
    <LandingHeader homeAnchors />
    <main><PlanQuotes catalog={catalog} /></main>
    <LandingFooter />
  </>;
}

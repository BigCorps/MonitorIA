import { candidatePlanFeatures } from "@/src/billing/catalog-v2";
import { requireCatalogPreview } from "@/src/billing/catalog-preview";
import { LandingFooter, LandingHeader } from "@/src/components/landing/hero";
import { PlanQuotes } from "./plan-quotes";

export const dynamic = "force-dynamic";
export const metadata = { title: "Planos em preparação", robots: { index: false, follow: false } };

export default async function CatalogPreviewPage() {
  const { catalog } = await requireCatalogPreview();
  return <>
    <LandingHeader homeAnchors />
    <main><PlanQuotes plans={candidatePlanFeatures(catalog)} /></main>
    <LandingFooter />
  </>;
}

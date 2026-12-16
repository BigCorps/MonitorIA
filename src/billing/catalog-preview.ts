import "server-only";
import { commercialPreviewEnabled } from "@/src/billing/commercial-preview-gates";

import { notFound } from "next/navigation";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";
import { parseCandidateCatalog } from "./catalog-v2-default";

export async function requireCatalogPreview() {
  if (!commercialPreviewEnabled()) notFound();
  const user = await getAuthenticatedUser();
  if (!user || !isInternalOperatorEmail(user.email)) notFound();
  return { user, catalog: parseCandidateCatalog(process.env.MONITORIA_CATALOG_V2_JSON) };
}

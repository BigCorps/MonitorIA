"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/src/lib/supabase/server";
import { requireCatalogPreview } from "@/src/billing/catalog-preview";
import { candidateCameraQuantity, catalogPlanCode } from "@/src/billing/catalog-v2";

const draft = z.object({
  plan: catalogPlanCode,
  quantity: candidateCameraQuantity,
  processing: z.enum(["local", "cloud"]),
  setup: z.enum(["self", "assisted"]),
});

export async function saveCandidateDraft(form: FormData) {
  const { catalog } = await requireCatalogPreview();
  const fields = draft.safeParse({
    plan: form.get("plan"), quantity: Number(form.get("quantity")), processing: form.get("processing"), setup: form.get("setup"),
  });
  if (!fields.success) redirect("/onboarding/monitoria-2?erro=selecao");
  const plan = catalog.plans.find((entry) => entry.code === fields.data.plan);
  if (!plan || fields.data.processing === "cloud" && plan.cloudEvidenceDays === null) redirect("/onboarding/monitoria-2?erro=modalidade");
  const db = await createClient();
  const { error } = await db.auth.updateUser({ data: { monitoria2_preview_draft: { ...fields.data, catalog: catalog.version } } });
  if (error) redirect("/onboarding/monitoria-2?erro=salvar");
  redirect("/onboarding/monitoria-2?salvo=1");
}

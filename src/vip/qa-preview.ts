import "server-only";

import { createAdminClient } from "@/src/lib/supabase/admin";

/**
 * A 24-hour, unpaid QA preview is *not* an entitlement or a payment.
 * vip_projects is service-role-only; no user-editable token/query param can
 * grant access. All checks are repeated on every server request.
 */
export type VipQaPreview = {
  projectId: string;
  organizationId: string;
  invoiceNumber: string;
  expiresAt: string;
  contractId: string;
  contractedCameras: number;
  includedCameras: number;
  excessCameras: number;
};

export function isQaPreviewValid(value: unknown, now = Date.now()): value is {
  mode: "read_only";
  invoiceNumber: string;
  expiresAt: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const until = typeof data.expiresAt === "string" ? Date.parse(data.expiresAt) : NaN;
  return data.mode === "read_only" &&
    typeof data.invoiceNumber === "string" &&
    /^MON-\d{4}-\d{6}$/.test(data.invoiceNumber) &&
    Number.isFinite(until) && until > now;
}

export async function getVipQaPreviewForOrganization(
  organizationId: string,
): Promise<VipQaPreview | null> {
  const admin = createAdminClient();
  const { data: projects, error: projectError } = await admin.from("vip_projects")
    .select("id,organization_id,status,metadata")
    .eq("organization_id", organizationId)
    .eq("status", "payment_pending")
    .order("created_at", { ascending: false }).limit(6);
  if (projectError) throw new Error("vip_qa_project_query_failed");

  for (const project of projects ?? []) {
    const metadata = project.metadata && typeof project.metadata === "object" &&
      !Array.isArray(project.metadata)
      ? project.metadata as Record<string, unknown> : {};
    const grant = metadata.qaPreview;
    if (!isQaPreviewValid(grant)) continue;

    const { data: contract, error: contractError } = await admin.from("vip_contracts")
      .select("id,invoice_id,contracted_camera_count,included_cameras,excess_camera_count,status")
      .eq("project_id", project.id).eq("organization_id", organizationId)
      .eq("status", "awaiting_payment")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (contractError) throw new Error("vip_qa_contract_query_failed");
    if (!contract?.invoice_id) continue;
    const { data: invoice, error: invoiceError } = await admin.from("billing_invoices")
      .select("invoice_number,status")
      .eq("id", contract.invoice_id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (invoiceError) throw new Error("vip_qa_invoice_query_failed");
    if (invoice?.status !== "open" || invoice.invoice_number !== grant.invoiceNumber) continue;

    return {
      projectId: String(project.id), organizationId,
      invoiceNumber: grant.invoiceNumber, expiresAt: grant.expiresAt,
      contractId: String(contract.id),
      contractedCameras: Number(contract.contracted_camera_count),
      includedCameras: Number(contract.included_cameras),
      excessCameras: Number(contract.excess_camera_count),
    };
  }
  return null;
}

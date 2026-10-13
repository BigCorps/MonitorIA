"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import {
  acceptVipProposal,
  getVipProposalForProject,
  presentVipProposal,
} from "@/src/vip/proposal";
import { getVipPlanCatalog, getVipProjectForOrganization } from "@/src/vip/server";
import { VIP_BILLING_CYCLES, VIP_PLAN_CODES } from "@/src/vip/types";

function closingRedirect(
  kind: "message" | "error",
  message: string,
): never {
  redirect(`/vip/closing?${kind}=${encodeURIComponent(message)}`);
}

async function customerContext() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);

  if (!organization) redirect("/onboarding");

  const project = await getVipProjectForOrganization(organization.id);
  if (!project || project.organizationId !== organization.id) {
    redirect("/vip/access");
  }

  if (!["owner", "admin"].includes(organization.role)) {
    closingRedirect(
      "error",
      "Somente proprietários e administradores podem contratar um plano VIP.",
    );
  }

  return { user, organization, project };
}

export async function acceptVipProposalAction(formData: FormData) {
  const { user, project } = await customerContext();

  const proposalId = z.string().uuid().safeParse(
    String(formData.get("proposal_id") ?? ""),
  );
  const billingCycle = z.enum(VIP_BILLING_CYCLES).safeParse(
    String(formData.get("billing_cycle") ?? ""),
  );

  if (!proposalId.success || !billingCycle.success) {
    closingRedirect("error", "A proposta selecionada não é válida.");
  }

  const currentProposal = await getVipProposalForProject(project.id);
  if (
    !currentProposal ||
    currentProposal.id !== proposalId.data ||
    currentProposal.status !== "presented"
  ) {
    closingRedirect(
      "error",
      "Esta proposta foi atualizada. Recarregue a página e revise os novos valores.",
    );
  }

  try {
    const result = await acceptVipProposal({
      proposalId: proposalId.data,
      billingCycle: billingCycle.data,
      actorUserId: user.id,
    });

    revalidatePath("/vip/closing");
    revalidatePath("/comercial/vip");

    closingRedirect(
      "message",
      `${result.invoiceNumber || "Cobrança VIP"} preparada. Gere o Pix abaixo para confirmar a contratação.`,
    );
  } catch (error) {
    console.error(
      "Falha ao aceitar proposta VIP:",
      error instanceof Error ? error.message : String(error),
    );
    closingRedirect(
      "error",
      "Não foi possível aceitar a proposta agora. Nenhuma cobrança foi criada.",
    );
  }
}


/**
 * Fluxo de contratação direta: os dados oficiais continuam sendo cotados e
 * congelados no backend. A "proposta" é apenas o snapshot contábil interno,
 * não um documento ou uma etapa que o cliente precisa aguardar do vendedor.
 */
export async function chooseVipPlanAction(formData: FormData) {
  const { user, project } = await customerContext();
  const planCode = z.enum(VIP_PLAN_CODES).safeParse(String(formData.get("plan_code") ?? ""));
  const billingCycle = z.enum(VIP_BILLING_CYCLES).safeParse(String(formData.get("billing_cycle") ?? ""));

  if (!planCode.success || !billingCycle.success) {
    closingRedirect("error", "Escolha um plano e uma periodicidade válidos.");
  }
  if (!["trial_completed", "proposal"].includes(project.status)) {
    closingRedirect("error", "A contratação já avançou. Atualize a página para acompanhar seu pagamento.");
  }

  const plans = await getVipPlanCatalog();
  if (!plans.some((plan) => plan.code === planCode.data && plan.isActive)) {
    closingRedirect("error", "Este plano não está disponível. Atualize a página.");
  }

  let invoiceNumber: string | null = null;
  try {
    const presented = await presentVipProposal({
      projectId: project.id,
      planCode: planCode.data,
      cameraCount: project.expectedCameraCount,
      actorUserId: user.id,
      actorSalesOperatorId: null,
    });
    const accepted = await acceptVipProposal({
      proposalId: presented.proposalId,
      billingCycle: billingCycle.data,
      actorUserId: user.id,
    });
    invoiceNumber = accepted.invoiceNumber || null;
  } catch (error) {
    console.error("Falha na contratação direta VIP:", error instanceof Error ? error.name : "unknown");
    closingRedirect("error", "Não foi possível preparar o pagamento. Confira seu plano e tente novamente. Nenhum Pix foi gerado.");
  }

  revalidatePath("/vip/closing");
  revalidatePath("/vip/onboarding");
  closingRedirect("message", `${invoiceNumber ?? "Cobrança VIP"} pronta. Confira os valores e gere o Pix para ativar seu MonitorIA.`);
}

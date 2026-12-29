"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { hasTouchPayOrigin } from "@/src/pdv/touchpay-client";
import { matchesBusinessDay, salesSetupAccess, uuidPattern } from "@/src/pdv/sales-setup-access";
import { runTouchPaySetup } from "@/src/touchpay/setup";
import { touchPayStore } from "@/src/touchpay/store";
import type { TouchPayResult } from "@/src/touchpay/contract";

export async function manageTouchPay(form: FormData): Promise<TouchPayResult> {
  const denied: TouchPayResult = {
    status: "error",
    message: "Confira seu acesso e a unidade selecionada.",
  };
  try {
    // Next checks Origin against the forwarded host. Also reject absent origins.
    const h = await headers();
    if (!h.get("origin") || h.get("origin") === "null" || !(form instanceof FormData)) return denied;
    const siteId = form.get("siteId");
    const intent = form.get("intent");
    if (
      typeof siteId !== "string" ||
      !uuidPattern.test(siteId) ||
      typeof intent !== "string" ||
      !["check", "save", "recheck", "remove"].includes(intent) ||
      [...form.keys()].some((k) => form.getAll(k).length !== 1 || typeof form.get(k) !== "string")
    )
      return denied;
    if (
      intent !== "remove" &&
      (!hasTouchPayOrigin() || !process.env.MONITORIA_TOUCHPAY_CREDENTIALS_KEY_B64)
    )
      return denied;
    const scope = await salesSetupAccess();
    const site = scope?.sites.find((s) => s.id === siteId);
    if (!scope || !site) return denied;
    if (intent !== "remove" && !matchesBusinessDay(String(form.get("day")), site.timezone))
      return {
        status: "error",
        message: "Selecione um dia encerrado e uma unidade no horário de Brasília.",
      };
    const rate = await consumeRateLimit({
      scope: "touchpay-setup",
      subject: scope.userId,
      limit: 12,
      windowSeconds: 60,
    });
    if (!rate.allowed) return { status: "error", message: "Aguarde um minuto antes de outra consulta." };
    const result = await runTouchPaySetup(
      form,
      { siteId, organizationId: scope.organizationId, userId: scope.userId },
      touchPayStore(scope),
    );
    if (result.status === "saved" || result.status === "removed") revalidatePath("/dashboard/integrations");
    return result;
  } catch {
    return {
      status: "error",
      message: "Não foi possível confirmar a operação. Atualize a página e verifique o vínculo.",
    };
  }
}

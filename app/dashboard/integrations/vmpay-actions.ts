"use server";

import { revalidatePath } from "next/cache";
import { encryptVmpayApiKey, parseVmpayApiKey } from "@/src/vmpay/credentials";
import { getVmpaySetupScope } from "@/src/vmpay/setup-access";

export type VmpayActionState = { status: "idle" | "error" | "saved" | "removed"; message: string };

export async function manageVmpayCredential(
  _previous: VmpayActionState,
  form: FormData,
): Promise<VmpayActionState> {
  const fail = (message: string): VmpayActionState => ({ status: "error", message });
  try {
    const scope = await getVmpaySetupScope();
    if (!scope) return fail("A configuração da VMpay ainda não está disponível para sua organização.");
    const intent = form.get("intent");
    let ciphertext: string | null;
    if (intent === "save") {
      const key = parseVmpayApiKey(form.get("apiKey"));
      if (!key) return fail("Informe uma chave de API válida, sem espaços internos.");
      const material = process.env.MONITORIA_VMPAY_CREDENTIALS_KEY_B64;
      if (!material) return fail("O cofre de credenciais está indisponível.");
      ciphertext = encryptVmpayApiKey(scope.organizationId, key, material);
    } else if (intent === "remove" && form.get("confirmRemoval") === "yes") {
      ciphertext = null;
    } else {
      return fail("Operação inválida.");
    }
    const { data, error } = await scope.admin.rpc("vmpay_write_credential_setup", {
      p_organization_id: scope.organizationId,
      p_user_id: scope.userId,
      p_revision: scope.revision,
      p_ciphertext: ciphertext,
    });
    if (error || data !== true)
      return fail("Não foi possível concluir a operação. Atualize a página e tente novamente.");
    revalidatePath("/dashboard/integrations");
    return ciphertext
      ? { status: "saved", message: "Chave protegida e cadastrada. Aguardando validação da API e das máquinas pela equipe MonitorIA." }
      : { status: "removed", message: "Chave removida da MonitorIA. Se necessário, revogue-a também no VMpay." };
  } catch {
    return fail("Não foi possível concluir a configuração segura. Tente novamente mais tarde.");
  }
}

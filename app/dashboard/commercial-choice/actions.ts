"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";

export async function chooseStandardMulticameraTrialAction() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");
  if (!["owner", "admin"].includes(organization.role)) {
    redirect("/dashboard/commercial-choice?error=Somente+administradores+podem+iniciar+o+teste");
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(
    "choose_standard_multicamera_trial_v1",
    { p_organization_id: organization.id },
  );
  if (error || !data || (data as { success?: boolean }).success !== true) {
    const code = error?.message ?? "unavailable";
    const reason = /trial_selection_locked/.test(code)
      ? "O teste gratuito já foi iniciado ou utilizado."
      : /vip_trial_managed_separately/.test(code)
        ? "Seu teste VIP continua na jornada VIP."
        : /email_confirmation_required/.test(code)
          ? "Confirme seu e-mail para iniciar o teste."
          : /organization_already_(paid|subscribed)/.test(code)
            ? "Esta empresa já possui uma contratação."
            : "Não foi possível preparar a demonstração. Tente novamente.";
    redirect("/dashboard/commercial-choice?error=" + encodeURIComponent(reason));
  }
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/trial");
  revalidatePath("/dashboard/trial/sales");
  redirect("/dashboard/trial/sales?message=" +
    encodeURIComponent("Teste de 60 minutos preparado. Escolha até seis câmeras; o relógio ainda não começou."));
}

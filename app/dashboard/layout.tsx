import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/src/lib/supabase/server";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { getOrganizationSourceContext } from "@/src/lib/source-context";
import { EMPTY_SOURCE_CONTEXT } from "@/src/lib/source-mode";
import { getVipProjectForOrganization } from "@/src/vip/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { DashboardSourceProvider } from "./dashboard-source-context";
import { getStandardOnboardingState } from "@/src/lib/standard-onboarding-state";
import { StandardOnboardingFrame } from "./standard-onboarding-frame";
import { notificationSetupAllowed } from "@/src/vip/notification-setup-access";
import {
  passkeyLoginReady,
} from "@/src/lib/passkey-login-hint";
import { PasskeyLoginHint } from "./passkey-login-hint";
import { parseDashboardContext } from "@/src/lib/dashboard-origin";
import { protectEntryDestination } from "@/src/protect/entry";
import "@/app/vip/dashboard/vip-shared-theme.css";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    noarchive: true,
  },
};

function objectValue(
  value: unknown,
): Record<string, unknown> {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export default async function PrivateAreaLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const supabase = await createClient();

  const [
    { data: claimsData },
    { data: settingsData, error: settingsError },
  ] = await Promise.all([
    supabase.auth.getClaims(),
    supabase.rpc("get_current_user_auth_settings"),
  ]);

  const settings = objectValue(settingsData);
  const passkeyReady = settingsError
    ? null
    : passkeyLoginReady(settings);
  const claims = objectValue(claimsData?.claims);

  let sourceContext = EMPTY_SOURCE_CONTEXT;
  let currentOrganizationId: string | null = null;
  let currentOrganizationName = "";
  let activeVipProject = false;
  const userId =
    typeof claims.sub === "string" ? claims.sub : null;

  if (userId) {
    try {
      const organization =
        await getCurrentOrganization(userId);

      if (organization) {
        currentOrganizationId = organization.id;
        currentOrganizationName = organization.name;
      }
    } catch (error) {
      console.error(
        "Falha ao carregar organização atual:",
        error instanceof Error
          ? error.message
          : String(error),
      );
    }
  }

  // Um Projeto VIP em implantação não deve cair no dashboard comum.
  // A consulta é somente leitura e não afeta organizações sem Projeto VIP.
  if (currentOrganizationId) {
    let vipProject = null;

    try {
      const [currentVipProject, activeResult] = await Promise.all([
        getVipProjectForOrganization(currentOrganizationId),
        createAdminClient().from("vip_projects")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", currentOrganizationId).eq("status", "active"),
      ]);
      if (activeResult.error) throw new Error("vip_active_project_check_failed");
      vipProject = currentVipProject;
      activeVipProject = (activeResult.count ?? 0) > 0;
    } catch (error) {
      console.error(
        "Falha ao verificar onboarding VIP:",
        error instanceof Error ? error.message : String(error),
      );
    }

    if (
      !activeVipProject &&
      vipProject &&
      vipProject.status !== "active" &&
      vipProject.status !== "cancelled"
    ) {
      let notificationSetup = false;
      const requestPath = (await headers()).get("x-monitoria-path") ?? "";
      if (requestPath === "/dashboard/avisos" && vipProject.status === "payment_pending") {
        const { data: setupProject, error: setupError } = await createAdminClient()
          .from("vip_projects").select("metadata")
          .eq("id", vipProject.id).eq("organization_id", currentOrganizationId)
          .eq("status", "payment_pending").maybeSingle();
        notificationSetup = !setupError && notificationSetupAllowed(requestPath,
          objectValue(setupProject?.metadata).notificationSetup);
      }
      if (!notificationSetup) redirect("/vip/onboarding");
    }
  }

  if (currentOrganizationId) {
    try {
      sourceContext =
        await getOrganizationSourceContext(
          currentOrganizationId,
        );
    } catch (error) {
      console.error(
        "Falha ao carregar contexto das fontes:",
        error instanceof Error
          ? error.message
          : String(error),
      );
    }
  }

  if (!settingsError) {
    const mfaRequired =
      settings.effective_mfa_required === true;
    const aal =
      typeof claims.aal === "string"
        ? claims.aal
        : "aal1";

    if (mfaRequired && aal !== "aal2") {
      redirect(
        `/auth/mfa?next=${encodeURIComponent(
          "/dashboard",
        )}`,
      );
    }
  }

  const protectEntry = userId ? await protectEntryDestination(supabase, "/dashboard") : null;
  const standardState = currentOrganizationId && !activeVipProject && !protectEntry
    ? await getStandardOnboardingState(currentOrganizationId)
    : null;
  const pathname = (await headers()).get("x-monitoria-path") ?? "/dashboard";
  if (userId && !currentOrganizationId && pathname !== "/dashboard/avisos") {
    const routing = await supabase.rpc("current_dashboard_context");
    const context = !routing.error ? parseDashboardContext(routing.data) : null;
    if (context?.selectionRequired) redirect("/dashboard/avisos");
  }

  // Apenas rotas de preparação, resultados, suporte, conta e contratação
  // permanecem disponíveis para o novo cliente sem assinatura.
  if (standardState?.required &&
    ![
      "/dashboard", "/dashboard/recordings", "/dashboard/cameras",
      "/dashboard/installer", "/dashboard/commercial-choice",
      "/dashboard/trial", "/dashboard/events", "/dashboard/search",
      "/dashboard/plans", "/dashboard/billing", "/dashboard/support", "/dashboard/integrations",
      "/dashboard/administration", "/dashboard/settings",
      "/dashboard/account", "/dashboard/security", "/dashboard/admin", "/dashboard/avisos", "/dashboard/protect",
    ].some(prefix => pathname === prefix || pathname.startsWith(prefix + "/"))) {
    redirect("/dashboard");
  }

  return (
    <DashboardSourceProvider value={sourceContext}>
      <PasskeyLoginHint enabled={passkeyReady} />
      {activeVipProject ? (
        <div className="vip-dashboard-shell" data-dashboard-variant="vip">{children}</div>
      ) : standardState?.required ? (
        <StandardOnboardingFrame
          pathname={pathname} organizationName={currentOrganizationName} state={standardState}
        >{children}</StandardOnboardingFrame>
      ) : children}
    </DashboardSourceProvider>
  );
}


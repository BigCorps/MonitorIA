import { isOnboardingDualRouteEnabled } from "@/src/onboarding/dual-route/flag";
import { cloudGatewayEnabled } from "./dual-route-gateway";

/**
 * O backend assistido só fica ativo com AS DUAS flags ligadas no ambiente
 * autorizado. Em produção da Vercel exige, além delas, aprovação explícita
 * (`MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED=true`). Qualquer outro valor
 * mantém o handoff por WhatsApp e responde 404 nas rotas novas.
 */
export function isCloudAssistedBackendActive(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!isOnboardingDualRouteEnabled(env.MONITORIA_ONBOARDING_DUAL_ROUTE)) return false;
  if (!cloudGatewayEnabled(env.MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED)) return false;
  if (env.VERCEL_ENV === "production") {
    return env.MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED === "true";
  }
  return true;
}

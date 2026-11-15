/**
 * Feature flag do onboarding com duas rotas.
 *
 * Desligada por padrão: sem `MONITORIA_ONBOARDING_DUAL_ROUTE=true` o primeiro
 * acesso continua idêntico ao atual (instalador, código e descoberta).
 * Avaliada somente no servidor; não é exposta ao navegador.
 */
export const ONBOARDING_DUAL_ROUTE_FLAG = "MONITORIA_ONBOARDING_DUAL_ROUTE" as const;

export function isOnboardingDualRouteEnabled(
  value: string | undefined = process.env[ONBOARDING_DUAL_ROUTE_FLAG],
): boolean {
  return value?.trim().toLowerCase() === "true";
}

/**
 * Página de pré-visualização visual (sem login e sem dados reais).
 * Exige a flag própria e nunca abre no ambiente de produção da Vercel.
 */
export const ONBOARDING_DUAL_ROUTE_PREVIEW_FLAG = "MONITORIA_ONBOARDING_DUAL_ROUTE_PREVIEW" as const;

export function isOnboardingDualRoutePreviewEnabled(
  value: string | undefined = process.env[ONBOARDING_DUAL_ROUTE_PREVIEW_FLAG],
  vercelEnv: string | undefined = process.env.VERCEL_ENV,
): boolean {
  if (vercelEnv === "production") return false;
  return value?.trim().toLowerCase() === "true";
}

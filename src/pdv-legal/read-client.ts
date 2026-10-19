/**
 * Proteção no cliente HTTP: credenciais amplas do fornecedor NÃO são read-only.
 * Falha fechada, origem fixa, sem URL arbitrária e sem qualquer POST exceto
 * o fluxo de autenticação futuro (desabilitado até revisão do Swagger).
 */
export const PDV_LEGAL_ORIGIN = "https://api.pdvlegal.com.br";
export const PDV_LEGAL_READ_ROUTES = ["/v1/venda"] as const;
export type PdvLegalReadRoute = typeof PDV_LEGAL_READ_ROUTES[number];

export function buildPdvLegalReadUrl(
  path: string,
  parameters: Readonly<Record<string, string>>,
): URL {
  if (!PDV_LEGAL_READ_ROUTES.includes(path as PdvLegalReadRoute)) {
    throw new Error("pdv_path_not_allowed");
  }
  const url = new URL(path, PDV_LEGAL_ORIGIN);
  if (!/^[1-9]\d{0,9}$/.test(parameters.Filiais ?? ""))
    throw new Error("pdv_branch_required");
  for (const [name, value] of Object.entries(parameters)) {
    if (!["DataInicial", "DataFinal", "Filiais", "Pagina", "MaxRegistros"].includes(name) ||
        typeof value !== "string" || value.length > 100 ||
        /[\u0000-\u001f]/.test(value)) throw new Error("pdv_query_invalid");
    url.searchParams.set(name, value);
  }
  if (url.origin !== PDV_LEGAL_ORIGIN) throw new Error("pdv_origin_not_allowed");
  return url;
}
export type PdvLegalReadCredentials = {
  accessToken: string;
  clientId: string;
};
/** Preserve only enumerated internal gate failures; never propagate fetch URLs. */
export function pdvTransportFailure(error: unknown): Error {
  return error instanceof Error && ["pdv_rate_limited", "pdv_lease_lost", "pdv_budget_disabled"].includes(error.message)
    ? new Error(error.message) : new Error("pdv_provider_unavailable");
}
/**
 * Esta função NÃO busca credenciais, NÃO faz polling e NÃO é executada por
 * cron. É chamada somente após credenciais autorizadas e rate-limit central.
 */
export async function pdvLegalReadVenda(
  credentials: PdvLegalReadCredentials,
  params: Readonly<Record<string, string>>,
  request: typeof fetch = fetch,
): Promise<unknown> {
  if (!credentials.accessToken || !credentials.clientId ||
      /[\r\n]/.test(credentials.accessToken + credentials.clientId)) {
    throw new Error("pdv_credentials_invalid");
  }
  const url = buildPdvLegalReadUrl("/v1/venda", params);
  let response: Response;
  try { response = await request(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      clientid: credentials.clientId,
      Accept: "application/json",
    },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  }); } catch (error) { throw pdvTransportFailure(error); }
  if (!response.ok) {
    // Não devolver payload nem cabeçalhos: podem conter dados sensíveis.
    const code = response.status === 401 ? "pdv_token_expired" :
      response.status === 429 ? "pdv_rate_limited" :
      response.status >= 500 ? "pdv_provider_unavailable" : "pdv_read_failed";
    throw new Error(code);
  }
  try { return await response.json() as unknown; }
  catch { throw new Error("pdv_payload_invalid"); }
}

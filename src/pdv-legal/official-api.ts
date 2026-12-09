import { PDV_LEGAL_ORIGIN, pdvLegalReadVenda, pdvTransportFailure, type PdvLegalReadCredentials } from "./read-client";
import { normalizePdvLegalSale } from "./contract";
import type { TokenGrant } from "./token-lease";
import type { PdvListingPage, PdvSaleReference } from "./sync-batch";
import type { SyncWindow } from "./sync-plan";

// Contract: /swagger/v1/swagger.json, retrieved 2026-10-19.
// No global cache, credential lookup, DB, scheduler or automatic activation.
function numericId(value: unknown): string {
  const text = String(value ?? "");
  if (!/^[1-9]\d{0,9}$/.test(text) || Number(text) > 2147483647)
    throw new Error("pdv_identifier_invalid");
  return text;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("pdv_payload_invalid");
  return value as Record<string, unknown>;
}
function terminal(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9:_-]{1,60}$/.test(value))
    throw new Error("pdv_identifier_invalid");
  return value;
}

/** Only POST allowed: form-urlencoded OAuth client_credentials, no portal password. */
export async function requestPdvClientCredentials(
  input: Readonly<{ code: string; apiToken: string }>, request: typeof fetch = fetch,
): Promise<TokenGrant> {
  numericId(input.code);
  if (!input.apiToken || input.apiToken.length > 400 || /[\u0000-\u001f]/.test(input.apiToken))
    throw new Error("pdv_credentials_invalid");
  let response: Response;
  try {
    response = await request(new URL("/token", PDV_LEGAL_ORIGIN), {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: input.code, client_secret: input.apiToken }),
    });
  } catch (error) { throw pdvTransportFailure(error); }
  if (!response.ok) {
    console.warn("pdv_official_http_failure",{endpoint:"token",status:response.status});
    throw new Error([400,401,403].includes(response.status) ? "pdv_auth_rejected" :
      response.status === 429 ? "pdv_rate_limited" : response.status >= 500 ? "pdv_provider_unavailable" : "pdv_auth_failed");
  }
  let row: Record<string, unknown>;
  try { row = object(await response.json()); } catch { throw new Error("pdv_token_response_invalid"); }
  // OAuth response shape is not declared in Swagger: require it, never infer a JWT lifetime.
  if (typeof row.access_token !== "string" || row.access_token.length < 3 || row.access_token.length > 8192 ||
      /[\u0000-\u0020]/.test(row.access_token) || typeof row.expires_in !== "number" ||
      !Number.isFinite(row.expires_in) || row.expires_in <= 60 || row.expires_in > 86400 ||
      (row.token_type !== undefined && String(row.token_type).toLowerCase() !== "bearer"))
    throw new Error("pdv_token_response_invalid");
  return { accessToken: row.access_token, expiresIn: row.expires_in };
}

export function pdvSalesParameters(window: SyncWindow, branchId: string, cursor: string | null) {
  numericId(branchId);
  const page = cursor ?? "1";
  if (!/^[1-9]\d{0,4}$/.test(page)) throw new Error("pdv_page_invalid");
  for (const date of [window.from, window.to]) {
    if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(date) || !Number.isFinite(Date.parse(date)))
      throw new Error("pdv_window_invalid");
  }
  const duration = Date.parse(window.to) - Date.parse(window.from);
  // Local conservative bound; not a documented supplier maximum.
  if (duration <= 0 || duration > 24 * 60 * 60 * 1000) throw new Error("pdv_window_invalid");
  return { DataInicial: window.from, DataFinal: window.to, Filiais: branchId, Pagina: page, MaxRegistros: "25" };
}

export function parsePdvSalesPage(payload: unknown, branchId: string, page: number): PdvListingPage {
  numericId(branchId);
  const row = object(payload);
  const current = row.current_page, total = row.total_pages;
  if (!Number.isInteger(current) || current !== page || !Number.isInteger(total) ||
      (total as number) < 0 || (total as number) > 99999 ||
      ((total as number) < page && !(page === 1 && total === 0)) ||
      !Array.isArray(row.data) || row.data.length > 25 ||
      row.total_on_this_page !== row.data.length || !Number.isInteger(row.total_records) ||
      (row.total_records as number) < row.data.length || (total === 0 && row.data.length > 0))
    throw new Error("pdv_batch_page_invalid");
  const references = row.data.map(value => {
    const sale = object(value);
    const branch = numericId(sale.lojaId);
    if (branch !== branchId) throw new Error("pdv_batch_branch_or_key_invalid");
    return { vendaId: numericId(sale.vendaId), terminalId: terminal(sale.terminalId), branchId: branch };
  });
  return { references, nextCursor: page < (total as number) ? String(page + 1) : null };
}

/** One authenticated GET. Caller must reserve budget again for each retry. */
export async function readPdvSalesPage(credentials: PdvLegalReadCredentials, window: SyncWindow,
  branchId: string, cursor: string | null, request: typeof fetch = fetch): Promise<PdvListingPage> {
  const parameters = pdvSalesParameters(window, branchId, cursor);
  return parsePdvSalesPage(await pdvLegalReadVenda(credentials, parameters, request), branchId, Number(parameters.Pagina));
}

/** Detail endpoint is built from three validated identifiers, never an arbitrary path. */
export async function readPdvSaleDetail(credentials: PdvLegalReadCredentials,
  ref: PdvSaleReference, authorizedBranchId: string, request: typeof fetch = fetch) {
  if (ref.branchId !== authorizedBranchId) throw new Error("pdv_batch_branch_or_key_invalid");
  const saleId = numericId(ref.vendaId), branchId = numericId(ref.branchId), terminalId = terminal(ref.terminalId);
  if (!credentials.accessToken || !credentials.clientId || /[\u0000-\u001f]/.test(credentials.accessToken + credentials.clientId))
    throw new Error("pdv_credentials_invalid");
  let response: Response;
  try {
    response = await request(new URL(`/v1/venda/${saleId}/${encodeURIComponent(terminalId)}/${branchId}`, PDV_LEGAL_ORIGIN), {
      method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${credentials.accessToken}`, clientid: credentials.clientId, Accept: "application/json" },
    });
  } catch (error) { throw pdvTransportFailure(error); }
  if (!response.ok) throw new Error(response.status === 401 ? "pdv_token_expired" :
    response.status === 429 ? "pdv_rate_limited" : response.status >= 500 ? "pdv_provider_unavailable" : "pdv_read_failed");
  let normalized;
  try { normalized = normalizePdvLegalSale(await response.json()); }
  catch { throw new Error("pdv_payload_invalid"); }
  if (normalized.branchId !== branchId || normalized.terminalId !== terminalId || normalized.saleId !== saleId)
    throw new Error("pdv_batch_detail_mismatch");
  return normalized;
}

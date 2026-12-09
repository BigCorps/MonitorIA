import { PDV_LEGAL_ORIGIN, pdvLegalReadVenda, pdvTransportFailure, type PdvLegalReadCredentials } from "./read-client";
import { normalizePdvLegalSale } from "./contract";
import type { TokenGrant } from "./token-lease";
import type { PdvSaleReference } from "./sync-batch";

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

export const PDV_OFFICIAL_PAGE_SIZE = 100;

export type PdvOfficialSaleReference = PdvSaleReference & Readonly<{
  providerTerminalId: string;
  openedAt: string | null;
  receivedAt: string | null;
  reversedAt: string | null;
  hasCancellation?: boolean;
  reversed?: boolean;
  totalAmount?: number | null;
  cancelledAmount?: number | null;
}>;

function dateValue(value: unknown): string | null {
  return typeof value === "string" && !value.startsWith("0001-01-01") ? value : null;
}

function amount(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function flag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === "true" || value === "1") return true;
  if (value === false || value === 0 || value === "false" || value === "0") return false;
}

export function pdvSalesParameters(day: string, branchId: string, page: number) {
  numericId(branchId);
  if (!Number.isInteger(page) || page < 1 || page > 99999) throw new Error("pdv_page_invalid");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day) throw new Error("pdv_window_invalid");
  return { DataInicial: day, DataFinal: day, Filiais: branchId, Pagina: String(page), MaxRegistros: String(PDV_OFFICIAL_PAGE_SIZE) };
}

export function parsePdvSalesPage(payload: unknown, branchId: string, page: number) {
  numericId(branchId);
  const row = object(payload);
  const totalPages = Number(row.total_pages), totalRecords = Number(row.total_records);
  if (row.current_page !== page || !Number.isInteger(row.total_pages) ||
      totalPages < 0 || totalPages > 99999 ||
      (totalPages < page && !(page === 1 && totalPages === 0)) ||
      !Array.isArray(row.data) || row.data.length > PDV_OFFICIAL_PAGE_SIZE ||
      row.total_on_this_page !== row.data.length || !Number.isInteger(row.total_records) ||
      totalRecords < row.data.length || (totalPages === 0 && totalRecords !== 0) ||
      (totalRecords > 0 && row.data.length === 0))
    throw new Error("pdv_batch_page_invalid");
  const references: PdvOfficialSaleReference[] = row.data.map(value => {
    const sale = object(value);
    const branch = numericId(sale.lojaId);
    if (branch !== branchId) throw new Error("pdv_batch_branch_or_key_invalid");
    const providerTerminalId = terminal(sale.terminalId);
    return { vendaId: numericId(sale.vendaId), terminalId: providerTerminalId.toUpperCase(), providerTerminalId, branchId: branch,
      openedAt: dateValue(sale.dtAbertura), receivedAt: dateValue(sale.dtRecebimento), reversedAt: dateValue(sale.dtEstorno),
      hasCancellation: flag(sale.isCancelado), reversed: flag(sale.isEstornado),
      totalAmount: amount(sale.valorTotal), cancelledAmount: amount(sale.valorCancelamento) };
  });
  return { references, totalPages, totalRecords, nextPage: page < totalPages ? page + 1 : null };
}

export async function readPdvSalesPage(credentials: PdvLegalReadCredentials, day: string,
  branchId: string, page: number, request: typeof fetch = fetch) {
  const parameters = pdvSalesParameters(day, branchId, page);
  return parsePdvSalesPage(await pdvLegalReadVenda(credentials, parameters, request), branchId, page);
}

/** Detail endpoint is built from three validated identifiers, never an arbitrary path. */
export async function readPdvSaleDetail(credentials: PdvLegalReadCredentials,
  ref: PdvSaleReference & { providerTerminalId?: string }, authorizedBranchId: string, request: typeof fetch = fetch) {
  if (ref.branchId !== authorizedBranchId) throw new Error("pdv_batch_branch_or_key_invalid");
  const saleId = numericId(ref.vendaId), branchId = numericId(ref.branchId), terminalId = terminal(ref.providerTerminalId ?? ref.terminalId);
  if (terminalId.toUpperCase() !== ref.terminalId.toUpperCase()) throw new Error("pdv_batch_branch_or_key_invalid");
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
  if (normalized.branchId !== branchId || normalized.terminalId.toUpperCase() !== terminalId.toUpperCase() || normalized.saleId !== saleId)
    throw new Error("pdv_batch_detail_mismatch");
  const normalizedTerminal = terminalId.toUpperCase();
  return { ...normalized, terminalId: normalizedTerminal,
    externalKey: [branchId, normalizedTerminal, saleId].map(encodeURIComponent).join(":") };
}

import { normalizePdvLegalSale } from "./contract";
import { pdvTransportFailure } from "./read-client";
import { instantFromPdvLocal } from "./provider-time";
import type { TokenGrant } from "./token-lease";
import type { PdvListingPage, PdvSaleReference } from "./sync-batch";
import type { SyncWindow } from "./sync-plan";

/** Explicitly authorized provider; never a silent fallback from api.pdvlegal. */
export const TABLETCLOUD_ORIGIN = "https://api.tabletcloud.com.br";
export type TabletCloudCredentials = Readonly<{
  code: string; apiToken: string; integrationUsername: string; integrationPassword: string;
}>;
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("pdv_payload_invalid");
  return value as Record<string, unknown>;
}
function id(value: unknown): string {
  const text = String(value ?? "");
  if (!/^[1-9]\d{0,9}$/.test(text) || Number(text) > 2147483647) throw new Error("pdv_identifier_invalid");
  return text;
}
function mac(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Fa-f0-9]{12}$/.test(value)) throw new Error("pdv_identifier_invalid");
  return value.toUpperCase();
}
/** Bounded body read; emit only an allowlisted category, never arbitrary text. */
export async function classifyTabletCloudBadRequest(result: Response, endpoint: "sale_list" | "token" = "sale_list"): Promise<string> {
  try {
    const reader=result.body?.getReader();
    if(!reader)return "empty_body";
    const decoder=new TextDecoder();let body="",size=0;
    try{
      while(size<8192){
        const {value,done}=await reader.read();
        if(done)break;
        if(!value)continue;
        const remaining=8192-size;
        body+=decoder.decode(value.subarray(0,remaining),{stream:true});
        size+=Math.min(value.length,remaining);
      }
      body+=decoder.decode();
    }finally{void reader.cancel().catch(()=>{});}
    if(endpoint==="token"){
      // OAuth error codes only. Never emit error_description, token, credentials,
      // arbitrary upstream fields, or untrusted text, including on malformed JSON.
      try{
        const payload:unknown=JSON.parse(body);
        if(payload&&typeof payload==="object"&&!Array.isArray(payload)){
          const code=(payload as Record<string,unknown>).error;
          const known=["invalid_grant","invalid_client","invalid_request","unsupported_grant_type","unauthorized_client","invalid_scope","invalid_credentials","access_denied","temporarily_unavailable","server_error","rate_limited","too_many_requests"];
          if(typeof code==="string"&&known.includes(code))return "oauth_"+code;
        }
      }catch{/* no raw-body fallback for authentication */}
      return body.trim()?"oauth_unclassified":"empty_body";
    }
    const s=body.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
    if(!s.trim())return "empty_body";
    if(/nenhum(a)? (registro|venda|cupom|dado)|no (records|sales|data) found/.test(s))return "no_records_message";
    if(/data inicial|data final|datainicial|datafinal|intervalo|date.?time|date range|invalid date|periodo/.test(s))return "date_or_interval";
    if(/invalid_credentials|invalid_grant|token|credencial|unauthorized|autenticacao|access denied|permissao/.test(s))return "auth_or_permission";
    if(/filial|loja|branch/.test(s))return "branch_or_scope";
    if(/timeout|timed out|tempo limite|object reference|nullable object|sql exception|erro interno|internal server error|exception/.test(s))return "provider_processing";
    if(/rate limit|too many requests|limite de requisicoes/.test(s))return "rate_limit_message";
    return "unclassified_body";
  }catch{return "body_unavailable";}
}
class TabletCloudHttpFailure extends Error {
  constructor(message:string, readonly status:number, readonly diagnostic:string) { super(message); }
}
async function response(request: typeof fetch, path: string, init: RequestInit): Promise<unknown> {
  let result: Response;
  try {
    result = await request(new URL(path, TABLETCLOUD_ORIGIN), {
      ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000),
    });
  } catch (error) { throw pdvTransportFailure(error); }
  if (!result.ok) {
    const endpoint = path === "/token" ? "token" : path.startsWith("/cupom/getByMac/") ? "sale_detail" :
      path.startsWith("/cupom/get/") ? "sale_list" : "other";
    // Never log the provider's raw body, which may contain fiscal/customer data.
    const diagnostic = endpoint === "token" && [400,401,403,429].includes(result.status)
      ? await classifyTabletCloudBadRequest(result, "token")
      : result.status === 400 && endpoint === "sale_list"
      ? await classifyTabletCloudBadRequest(result) : "not_inspected";
    console.warn("pdv_provider_http_failure", { endpoint, status: result.status, diagnostic });
    throw new TabletCloudHttpFailure(result.status === 401 ?
      (path === "/token" ? "pdv_auth_rejected" : "pdv_token_expired") :
      result.status === 403 || (path === "/token" && result.status === 400) ? "pdv_auth_rejected" :
      result.status === 429 ? "pdv_rate_limited" : result.status >= 500 || result.status === 408 || result.status === 425
        ? "pdv_provider_unavailable" : "pdv_read_failed", result.status, diagnostic);
  }
  try { return await result.json() as unknown; } catch { throw new Error("pdv_payload_invalid"); }
}
export async function requestTabletCloudToken(credentials: TabletCloudCredentials,
  request: typeof fetch = fetch): Promise<TokenGrant> {
  id(credentials.code);
  for (const field of [credentials.apiToken, credentials.integrationUsername, credentials.integrationPassword])
    if (!field || field.length > 400 || /[\u0000-\u001f]/.test(field)) throw new Error("pdv_credentials_invalid");
  const row = record(await response(request, "/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "password", client_id: credentials.code,
      client_secret: credentials.apiToken, username: credentials.integrationUsername, password: credentials.integrationPassword }),
  }));
  const seconds = typeof row.expires_in === "number" ? row.expires_in :
    typeof row.expires_in === "string" && /^\d+$/.test(row.expires_in) ? Number(row.expires_in) : NaN;
  if (typeof row.access_token !== "string" || row.access_token.length < 3 || row.access_token.length > 8192 ||
      /[\u0000-\u0020]/.test(row.access_token) || !Number.isFinite(seconds) || seconds <= 60 || seconds > 86400 ||
      String(row.token_type).toLowerCase() !== "bearer") throw new Error("pdv_token_response_invalid");
  return { accessToken: row.access_token, expiresIn: seconds };
}
function get(token: string): RequestInit {
  if (!token || token.length > 8192 || /[\u0000-\u0020]/.test(token)) throw new Error("pdv_credentials_invalid");
  return { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } };
}
/** Filial endpoint includes fiscal secrets: return code/name only, before any caller sees it. */
export async function readTabletCloudBranches(token: string, allowedBranchIds: readonly string[], request: typeof fetch = fetch) {
  if (!allowedBranchIds.length) throw new Error("pdv_source_scope_invalid");
  allowedBranchIds.forEach(id);
  const payload = await response(request, "/filial/get", get(token));
  if (!Array.isArray(payload) || payload.length > 500) throw new Error("pdv_payload_invalid");
  return payload.flatMap(value => {
    const row = record(value), code = id(row.codigo);
    if (!allowedBranchIds.includes(code)) return [];
    if (typeof row.nome !== "string" || !row.nome.trim() || row.nome.length > 150) throw new Error("pdv_payload_invalid");
    return [{ code, name: row.nome }];
  });
}

/** Project only boolean comparisons; dataaccess may contain partner secrets. */
export async function readTabletCloudAccessSummary(token:string, companyCode:string, branchId:string, request:typeof fetch=fetch){
  id(companyCode);id(branchId);
  const row=record(await response(request,"/dataaccess",get(token)));
  const company=row.codEmpresa??row.CodEmpresa,branch=row.codLoja??row.CodLoja;
  const prod=row.ambienteProducao??row.AmbienteProducao;
  const master=row.isMaster??row.IsMaster;
  return {
    companyMatches:company==null?null:String(company)===companyCode,
    branchMatches:branch==null?null:String(branch)===branchId,
    production:typeof prod==="boolean"?prod:null,
    master:typeof master==="boolean"?master:null,
  };
}
/** Preserve offset-less provider timestamps. Storage/conference will fail closed until calibrated. */
export function projectTabletCloudSale(payload: unknown, ref: PdvSaleReference) {
  const row = record(payload);
  if (id(row.loja_id) !== ref.branchId || id(row.venda_id) !== ref.vendaId || mac(row.terminal_id) !== mac(ref.terminalId))
    throw new Error("pdv_batch_detail_mismatch");
  if (!Array.isArray(row.itens) || row.itens.length > 2500 ||
      typeof row.iscancelado !== "boolean" || typeof row.isestornado !== "boolean" ||
      (row.formaPgtos !== null && row.formaPgtos !== undefined && !Array.isArray(row.formaPgtos)))
    throw new Error("pdv_payload_invalid");
  const dto = {
    vendaId: ref.vendaId, lojaId: ref.branchId, terminalId: mac(ref.terminalId),
    pontoVendaId: row.pontoVenda, dtAbertura: row.dtabertura, dtRecebimento: row.dtrecebimento,
    dtEstorno: row.dtestorno, isCancelado: row.iscancelado, isEstornado: row.isestornado,
    valorTotal: row.valortotal, valorCancelamento: row.valorCancelamento ?? row.valorcancelamento,
    formaPgtos: Array.isArray(row.formaPgtos) && row.formaPgtos.length ? [{}] : [],
    itens: row.itens.map(value => {
      const item = record(value);
      if (typeof item.iscancelado !== "boolean") throw new Error("pdv_payload_invalid");
      return { codProduto: item.codproduto, codRef: item.codRef ?? item.codigoVenda,
        nomeProduto: item.nomeProduto,
        quantidade: item.quantidade, isCancelado: item.iscancelado,
        dtMovimento: item.dtmovimento, dtCancelamento: item.dtcancelamento };
    }),
  };
  // Validate before returning the minimal DTO consumed by the existing batch.
  normalizePdvLegalSale(dto);
  return dto;
}
function localDate(value: string, timeZone: string): string {
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw new Error("pdv_window_invalid");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(value));
  const field = (name: string) => parts.find(part => part.type === name)?.value;
  return `${field("year")}-${field("month")}-${field("day")}T${field("hour")}:${field("minute")}:${field("second")}`;
}
export function tabletCloudSalesPath(window: SyncWindow, branchId: string, cursor: string | null, verifiedTimeZone: string) {
  id(branchId);
  const page = cursor ?? "1", duration = Date.parse(window.to) - Date.parse(window.from);
  if (!/^[1-9]\d{0,4}$/.test(page)) throw new Error("pdv_page_invalid");
  if (!Number.isFinite(duration) || duration <= 0 || duration > 24 * 3600_000) throw new Error("pdv_window_invalid");
  // Timezone is an explicit, verified server setting. Never infer from browser locale.
  if (!verifiedTimeZone) throw new Error("pdv_storage_timezone_required");
  return `/cupom/get/${page}/${encodeURIComponent(localDate(window.from, verifiedTimeZone))}/${encodeURIComponent(localDate(window.to, verifiedTimeZone))}/${branchId}`;
}
/** A same-date unpaged request is documented by TabletCloud as uncapped.
 * Only use it after BOTH exact-window routes reject with HTTP 400. Never
 * treat an empty/possibly truncated or malformed day as proven coverage.
 * Scope and timestamp checks precede the existing per-sale detail reads.
 */
async function readTabletCloudDayFallback(token: string, window: SyncWindow,
  branchId: string, verifiedTimeZone: string, request: typeof fetch): Promise<PdvListingPage> {
  const from = Date.parse(window.from), to = Date.parse(window.to);
  const first = localDate(window.from, verifiedTimeZone).slice(0, 10);
  const last = localDate(window.to, verifiedTimeZone).slice(0, 10);
  const days = first === last ? [first] : [first, last];
  if (days.length === 2 && Date.parse(last) - Date.parse(first) !== 86400000)
    throw new Error("pdv_day_fallback_window_invalid");
  const refs = new Map<string, PdvSaleReference>();
  for (const day of days) {
    const payload = await response(request, `/cupom/get/${day}/${day}/${branchId}`, get(token));
    // Exactly 100 can be a silently capped ordinary response. A zero-row day
    // does not prove the alternate date interpretation is valid.
    if (!Array.isArray(payload) || payload.length === 0 || payload.length === 100 || payload.length >= 500)
      throw new Error("pdv_day_fallback_coverage_unverified");
    let hasRequestedDay = false;
    for (const value of payload) {
      const sale = record(value);
      if (id(sale.loja_id) !== branchId) throw new Error("pdv_batch_branch_or_key_invalid");
      const ref = { vendaId: id(sale.venda_id), branchId, terminalId: mac(sale.terminal_id) };
      const dates = [sale.dtmovimento, sale.dtabertura, sale.dtrecebimento, sale.dtestorno];
      if (Array.isArray(sale.itens)) for (const item of sale.itens) {
        const row = record(item);
        dates.push(row.dtmovimento, row.dtcancelamento);
      }
      const times = dates.map(value => instantFromPdvLocal(value, verifiedTimeZone))
        .filter((value): value is string => value !== null);
      if (!times.length) throw new Error("pdv_day_fallback_time_missing");
      if (times.some(time => localDate(time, verifiedTimeZone).slice(0, 10) === day))
        hasRequestedDay = true;
      else throw new Error("pdv_day_fallback_wrong_date");
      // The normal route truncates query dates to seconds; retain its
      // overlap semantics without treating the entire day as a batch.
      if (times.some(time => Date.parse(time) >= Math.floor(from / 1000) * 1000 &&
          Date.parse(time) <= Math.floor(to / 1000) * 1000 + 999))
        refs.set(ref.terminalId + ":" + ref.vendaId, ref);
      if (refs.size > 100) throw new Error("pdv_batch_sale_limit");
    }
    if (!hasRequestedDay) throw new Error("pdv_day_fallback_coverage_unverified");
  }
  console.info("pdv_daily_fallback_ok", { days: days.length, references: refs.size });
  return { references: [...refs.values()], nextCursor: null };
}
function mayFallbackFromBadRequest(error: unknown): error is TabletCloudHttpFailure {
  return error instanceof TabletCloudHttpFailure && error.status === 400 &&
    !["auth_or_permission", "branch_or_scope", "rate_limit_message"].includes(error.diagnostic);
}

export async function readTabletCloudSalesPage(token: string, window: SyncWindow, branchId: string,
  cursor: string | null, verifiedTimeZone: string, request: typeof fetch = fetch,
  allowUnpagedFallback = false): Promise<PdvListingPage> {
  const page = Number(cursor ?? "1");
  const path=tabletCloudSalesPath(window,branchId,cursor,verifiedTimeZone);
  let payload:unknown;
  try{payload=await response(request,path,get(token));}
  catch(error){
    if(!allowUnpagedFallback || page!==1 || !mayFallbackFromBadRequest(error))throw error;
    // Official same-provider route, same exact authorized interval and branch.
    // No fallback after a partial page sequence. A capped response is not complete.
    const fallbackPath=path.replace(/^\/cupom\/get\/1\//,"/cupom/get/");
    let fallback: unknown;
    try { fallback=await response(request,fallbackPath,get(token)); }
    catch (unpagedError) {
      if (!mayFallbackFromBadRequest(unpagedError)) throw unpagedError;
      try {
        return await readTabletCloudDayFallback(token,window,branchId,verifiedTimeZone,request);
      } catch (dailyError) {
        // Unproven alternate coverage must not turn the existing transient
        // fiscal outage into a manual-review dead end. Keep the original
        // retryable 400 for coverage failures; preserve auth/rate/lease errors.
        if (dailyError instanceof Error && /^pdv_day_fallback_(?:coverage_unverified|time_missing|wrong_date|window_invalid)$/.test(dailyError.message)) {
          console.warn("pdv_daily_fallback_inconclusive", { reason: dailyError.message });
          throw unpagedError;
        }
        throw dailyError;
      }
    }
    if(!Array.isArray(fallback)||fallback.length>=100)throw new Error("pdv_batch_page_invalid");
    const references=fallback.map(value=>{
      const sale=record(value);
      if(id(sale.loja_id)!==branchId)throw new Error("pdv_batch_branch_or_key_invalid");
      return {vendaId:id(sale.venda_id),branchId,terminalId:mac(sale.terminal_id)};
    });
    console.info("pdv_unpaged_fallback_ok",{references:references.length});
    return {references,nextCursor:null};
  }
  const row=record(payload);
  if (row.current_page !== page || !Number.isInteger(row.total_pages) || (row.total_pages as number) < 0 ||
      (row.total_pages as number) > 99999 || ((row.total_pages as number) < page && !(page === 1 && row.total_pages === 0)) ||
      !Array.isArray(row.data) || row.data.length > 100 || row.total_on_this_page !== row.data.length ||
      !Number.isInteger(row.total_records) || (row.total_records as number) < row.data.length ||
      (row.total_pages === 0 && row.data.length > 0)) throw new Error("pdv_batch_page_invalid");
  const references = row.data.map(value => {
    const sale = record(value);
    if (id(sale.loja_id) !== branchId) throw new Error("pdv_batch_branch_or_key_invalid");
    return { vendaId: id(sale.venda_id), branchId, terminalId: mac(sale.terminal_id) };
  });
  return { references, nextCursor: page < (row.total_pages as number) ? String(page + 1) : null };
}
export async function readTabletCloudSale(token: string, ref: PdvSaleReference, authorizedBranchId: string, request: typeof fetch = fetch) {
  if (ref.branchId !== authorizedBranchId) throw new Error("pdv_batch_branch_or_key_invalid");
  const path = `/cupom/getByMac/${id(ref.vendaId)}/${id(ref.branchId)}/${mac(ref.terminalId)}`;
  const result = await response(request, path, get(token));
  // Live provider detail returns an object; no unverified list/envelope fallback.
  return projectTabletCloudSale(result, ref);
}

/** Caller supplies product IDs observed in authorized pilot sale items. No catalog scan. */
export async function readTabletCloudProduct(token: string, productId: string, observedProductIds: readonly string[], request: typeof fetch = fetch) {
  id(productId);
  if (!observedProductIds.includes(productId)) throw new Error("pdv_product_scope_invalid");
  const row = record(await response(request, `/produtos/get/${productId}`, get(token)));
  if (id(row.codigo) !== productId) throw new Error("pdv_product_scope_invalid");
  const reference = row.codigoVenda;
  const unit = row.unidade;
  if ((typeof reference !== "string" && typeof reference !== "number") || String(reference).length > 120 ||
      typeof unit !== "string" || unit.length > 20) throw new Error("pdv_payload_invalid");
  return { productCode: productId, reference: String(reference), unit };
}

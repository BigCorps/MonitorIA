import {loadHistoricalEvidenceWindow,type HistoricalEvidenceWindow} from "@/src/lib/historical-evidence-window";
import type {LocalFiscalDetails} from "../pdv/local-fiscal-details";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { isAuthorizedPdvTerminal } from "@/src/pdv-legal/authorized-terminals";
import { pdvMonitoringVisibility, uniquePdvTerminalCameraKeys } from "./monitoring-visibility";
import { pdvVisualEstimateDiffersFromFiscal, pdvReceiptVisualEstimate } from "./sale-visual-comparison";

/** Somente as vendas mínimas de uma câmera vinculada, nunca o DTO fiscal. */
export type PdvMonitoringSale = Readonly<{
  key: string;
  localRevision?:number;
  localReceipt?:Readonly<{provider:"syndata"|"onii";moduleId:string;saleId:string}>;
  fiscalDetails?:LocalFiscalDetails;
  cameraId: string;
  cameraName: string;
  branchCode: string;
  terminalId: string;
  zoneId?: string;
  zoneName?: string;
  /** More than one terminal shares the camera; camera-only matching is unsafe. */
  cameraTerminalCount?: number;
  openedAt: string | null;
  receivedAt: string;
  registeredUnits: number;
  cancelledUnits: number;
  totalAmount: number | null;
  hasItemCancellation: boolean;
  hasPaymentRecord?: boolean;
  isReversed?: boolean;
  /** Persisted visual estimate that qualified the sale in the server-side review filter. */
  visualEstimate?: Readonly<{ possibleItems: number; limited: boolean }>;
}>;

const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Não consulta nenhum dado do PDV para quem não tem integração habilitada.
 * A autorização de monitoramento exige três gates além da senha cadastrada:
 * checkpoint ativo, orçamento habilitado e vínculo com terminal inventariado.
 * Erros na consulta retornam lista vazia, preservando a UI normal.
 */
export type PdvMonitoringSnapshot = Readonly<{
  connected: boolean;
  sales: PdvMonitoringSale[];
  /** Exact totals for the selected range and its final calendar day, when requested. */
  totalSalesCount?: number | null;
  selectedDaySalesCount?: number | null;
  /** Authorized dedicated-PDV cameras, even when the period contains no sale. */
  cameraIds?:readonly string[];
  terminals?:readonly Readonly<{id:string;label:string}>[];
  /** Server-side visual review page: cursor for the next (older) page, when any. */
  nextCursor?: PdvSalesCursor | null;
  /** True when the server-side visual review covered the whole authorized range. */
  reviewScope?: "server_range" | "recent_only";
  /** Exact count only when the bounded first-page review scan exhausted every authorized terminal. */
  reviewTotal?: number | null;
  /** Only requested by daily reports. False means a count/scan could not be reconciled. */
  reportSourceComplete?: boolean;
  reportBranches?: readonly string[];
  reportBindings?: readonly {branchCode:string;terminalId:string;cameraId:string;zoneId:string;label:string}[];
}>;

/** Keyset cursor (descending): the next page holds sales strictly before it. */
export type PdvSalesCursor = Readonly<{ receivedAt: string; key: string }>;
export function encodePdvSalesCursor(cursor: PdvSalesCursor): string {
  return Buffer.from(JSON.stringify([cursor.receivedAt, cursor.key]), "utf8").toString("base64url");
}
export function decodePdvSalesCursor(raw: string | null | undefined): PdvSalesCursor | null {
  if (!raw || raw.length > 900 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 2) return null;
    const [receivedAt, key] = value;
    if (typeof receivedAt !== "string" || typeof key !== "string" || key.length > 500 ||
        !Number.isFinite(Date.parse(receivedAt))) return null;
    return { receivedAt: new Date(Date.parse(receivedAt)).toISOString(), key };
  } catch { return null; }
}
/** Code-point order: deterministic, independent of locale. */
function compareKeys(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }
/** Same total order used by the listing (received time, then fiscal key), descending. */
export function pdvSaleIsBeforeCursor(sale: Readonly<{receivedAt:string;key:string}>, cursor: PdvSalesCursor | null): boolean {
  if (!cursor) return true;
  const at = Date.parse(sale.receivedAt), limit = Date.parse(cursor.receivedAt);
  return at < limit || (at === limit && compareKeys(sale.key, cursor.key) < 0);
}

/**
 * Merge per-terminal keyset pages. A terminal whose scan budget ran out
 * reports its last scanned row ("floor"): nothing older than the newest
 * floor may be shown yet, and the next cursor resumes exactly there.
 */
export function pdvDifferencePage<T extends Readonly<{receivedAt:string;key:string}>>(
  pages: readonly Readonly<{sales:readonly T[];floor:PdvSalesCursor|null}>[],
  pageSize = PDV_DIFFERENCE_PAGE_SIZE,
): {sales:T[];nextCursor:PdvSalesCursor|null} {
  const desc=(a:{receivedAt:string;key:string},b:{receivedAt:string;key:string})=>
    Date.parse(b.receivedAt)-Date.parse(a.receivedAt)||compareKeys(b.key,a.key);
  const floor=pages.map(p=>p.floor).filter((f):f is PdvSalesCursor=>!!f).sort(desc)[0]??null;
  const eligible=pages.flatMap(p=>p.sales)
    .filter(sale=>!floor||!pdvSaleIsBeforeCursor(sale,floor)).sort(desc);
  const sales=eligible.slice(0,pageSize);
  const tail=sales[sales.length-1];
  if(eligible.length>pageSize&&tail)return {sales,nextCursor:{receivedAt:tail.receivedAt,key:tail.key}};
  return {sales,nextCursor:floor};
}

/** Bounded server-side scan for the "possible inconsistency" review filter. */
export const PDV_DIFFERENCE_PAGE_SIZE = 30;
const DIFFERENCE_SCAN_ROWS = 200;
const DIFFERENCE_SCAN_PAGES = 10;
const DIFFERENCE_BUCKET_ROWS = 1000;
type DifferenceClip = Readonly<{
  camera_id: string; zone_id: string; part_index?:number; part_count: number; status: string;
  analysis_probable_items: number | null; analysis_counter_visible_items?:number|null; analysis_count_limited?: boolean | null; expires_at: string;
}>;
/**
 * Pure selection used after the database already restricted the rows to the
 * authorized organization/branch/terminal/camera/zone. A candidate requires
 * all receipt parts ready and unexpired; maximum corroborated simultaneous
 * inventory across parts, never a sum or a comparison with another terminal.
 */
export function isPdvDifferenceCandidate(row: Readonly<{
  registered_units: unknown; cancelled_units: unknown; has_item_cancellation: unknown;
  is_reversed: unknown; has_payment_record: unknown; pdv_sale_clips?: unknown;
}>, binding: Readonly<{cameraId:string;zoneId:string}>, nowMs: number): boolean {
  if (row.is_reversed === true || row.has_payment_record !== true) return false;
  const clips = Array.isArray(row.pdv_sale_clips) ? row.pdv_sale_clips as DifferenceClip[] : [];
  if (!clips.length||clips.some(clip=>clip.camera_id!==binding.cameraId||clip.zone_id!==binding.zoneId||
      clip.status!=="ready"||!(Date.parse(clip.expires_at)>nowMs)))return false;
  const estimate=pdvReceiptVisualEstimate(clips);
  return pdvVisualEstimateDiffersFromFiscal({
    possibleItems: estimate?.possibleItems,
    registeredUnits: Number(row.registered_units),
    cancelledUnits: Number(row.cancelled_units),
    hasItemCancellation: row.has_item_cancellation === true,
  });
}

/**
 * Tie-safe keyset scan of ONE authorized terminal. Total order: received
 * time (millisecond bucket) descending, then fiscal key in code-point order
 * descending, computed here and never delegated to database collation.
 * Each batch uses a STRICT upper bound; when a batch is full, the whole
 * millisecond bucket of its last row is fetched separately, so any number of
 * sales sharing the same received_at is processed exactly once.
 */
export type PdvScanRow = Readonly<{ received_at: unknown }>;
export async function scanPdvDifferenceTerminal<R extends PdvScanRow, T extends Readonly<{receivedAt:string;key:string}>>(input: Readonly<{
  cursor: PdvSalesCursor | null; toIso: string;
  fetchBefore(upperExclusiveIso: string, limit: number): Promise<readonly R[] | null>;
  fetchBucket(fromIso: string, toExclusiveIso: string, limit: number): Promise<readonly R[] | null>;
  toSale(row: R): T | null; isCandidate(row: R): boolean;
  pageSize?: number; batchRows?: number; maxBatches?: number; maxBucketRows?: number;
}>): Promise<{ sales: T[]; floor: PdvSalesCursor | null; failed: boolean }> {
  const pageSize = input.pageSize ?? PDV_DIFFERENCE_PAGE_SIZE;
  const batchRows = input.batchRows ?? DIFFERENCE_SCAN_ROWS;
  const maxBatches = input.maxBatches ?? DIFFERENCE_SCAN_PAGES;
  const maxBucketRows = input.maxBucketRows ?? DIFFERENCE_BUCKET_ROWS;
  const toMs = Date.parse(input.toIso);
  const found: T[] = [];
  const seen = new Set<string>();
  const take = (row: R) => {
    const sale = input.toSale(row);
    if (!sale || seen.has(sale.key)) return;
    seen.add(sale.key);
    if (!(Date.parse(sale.receivedAt) < toMs) || !pdvSaleIsBeforeCursor(sale, input.cursor)) return;
    if (input.isCandidate(row)) found.push(sale);
  };
  const msOf = (row: R) => Math.floor(Date.parse(String(row.received_at ?? "")));
  const bucket = async (ms: number) => {
    const rows = await input.fetchBucket(new Date(ms).toISOString(), new Date(ms + 1).toISOString(), maxBucketRows + 1);
    // Never guess inside an oversized bucket: report failure instead of skipping.
    if (!rows || rows.length > maxBucketRows) return false;
    rows.forEach(take);
    return true;
  };
  let upperMs = toMs;
  // On any failure, report the last fully processed point as the floor so
  // the next page resumes there: nothing older than it is ever skipped.
  let floor: PdvSalesCursor | null = null;
  const failedAt = () => ({ sales: found, failed: true,
    floor: floor ?? input.cursor ?? { receivedAt: new Date(toMs).toISOString(), key: "" } });
  if (input.cursor) {
    const cursorMs = Date.parse(input.cursor.receivedAt);
    if (cursorMs < toMs) {
      if (!(await bucket(cursorMs))) return failedAt();
      upperMs = cursorMs;
      floor = { receivedAt: new Date(cursorMs).toISOString(), key: "" };
    }
  }
  for (let batch = 0; batch < maxBatches && found.length <= pageSize; batch++) {
    const rows = await input.fetchBefore(new Date(upperMs).toISOString(), batchRows);
    if (!rows || rows.some(row => !Number.isFinite(msOf(row)))) return failedAt();
    if (rows.length < batchRows) { rows.forEach(take); return { sales: found, floor: null, failed: false }; }
    const lastMs = msOf(rows[rows.length - 1]!);
    rows.filter(row => msOf(row) > lastMs).forEach(take);
    if (!(await bucket(lastMs))) return failedAt();
    upperMs = lastMs;
    // Everything at or after this bucket is fully processed; key "" sorts first.
    floor = { receivedAt: new Date(lastMs).toISOString(), key: "" };
  }
  return { sales: found, floor, failed: false };
}

const inactiveSnapshot = (): PdvMonitoringSnapshot => ({ connected:false, sales:[] });

export async function loadPdvMonitoringSales(input: Readonly<{
  organizationId: string;
  selectedCameraIds?: readonly string[];
  terminalFilter?: string;
  fiscalFilter?: "all"|"cancelled"|"reversed"|"regular";
  /** Enables exact counts on the monitoring page; detail and navigation callers avoid extra queries. */
  countDayFromIso?: string;
  /** Ascending is used only for the next fiscal occurrence cursor. */
  sortDirection?: "ascending" | "descending";
  /**
   * "difference": search the WHOLE authorized range on the server for sales
   * whose persisted positive visual estimate differs from net fiscal units, one bounded
   * keyset page at a time. Never loads images or the full history.
   */
  visualReview?: "difference";
  countReviewTotal?: boolean;
  /** Bounded customer timeline page; other callers keep their original behavior. */
  timelinePage?: boolean;
  /** On explicit numbered jumps, return a bounded chronological prefix of lightweight fiscal records. */
  timelinePrefixLimit?: number;
  scopeOnly?: boolean;
  /** Authenticated evidence views only; never an operational/capture decision. */
  historicalEvidence?: boolean;
  /** Count the authorized range after its fiscal stream is exhausted. */
  countOnly?: boolean;
  exportRange?: boolean;
  /** Internal server-only report mode. Existing timeline limits are unchanged. */
  completeReportRange?: boolean;
  cursor?: PdvSalesCursor | null;
  fromIso: string | null;
  toIso: string | null;
}>): Promise<PdvMonitoringSnapshot> {
  const {organizationId,fromIso,toIso,sortDirection="descending"}=input;
  if (process.env.PDV_LEGAL_MONITORING_ENABLED!=="true" ||
      !fromIso || !toIso ||
      !idPattern.test(organizationId) ||
      !Number.isFinite(Date.parse(fromIso)) || !Number.isFinite(Date.parse(toIso)) ||
      Date.parse(toIso)<=Date.parse(fromIso) ||
      Date.parse(toIso)-Date.parse(fromIso)>31*86400_000) return inactiveSnapshot();
  // Never use an empty selected scope as unrestricted in report mode.
  if(input.completeReportRange && (!input.selectedCameraIds?.length || input.selectedCameraIds.length>32 || input.visualReview || !input.countDayFromIso || Date.parse(toIso)-Date.parse(fromIso)>(input.exportRange?31*86400_000:26*3600_000))) return inactiveSnapshot();
  const requested=(input.selectedCameraIds??[]).filter(id=>idPattern.test(id)).slice(0,32);
  if (input.selectedCameraIds?.length && !requested.length) return inactiveSnapshot();

  const admin=createAdminClient();
  const legacyScope=!process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID ||
    process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID===organizationId;
  // A verified starting point for customer-facing PDV sales. Fiscal backfills
  // must never re-expose discarded pilot history, even through the detail URL.
  const floor=await admin.from("pdv_customer_visibility_floors")
    .select("visible_from").eq("organization_id",organizationId).maybeSingle();
  if(floor.error)return inactiveSnapshot(); // fail closed if visibility guard is unavailable
  const visibleFrom=floor.data?.visible_from?String(floor.data.visible_from):null;
  const effectiveFrom=visibleFrom&&Date.parse(visibleFrom)>Date.parse(fromIso)?
    visibleFrom:fromIso;
  const requestedDayFrom=input.countDayFromIso &&
    Number.isFinite(Date.parse(input.countDayFromIso)) &&
    Date.parse(input.countDayFromIso)>=Date.parse(fromIso) &&
    Date.parse(input.countDayFromIso)<Date.parse(toIso)
    ?input.countDayFromIso:null;
  const dayLowerBound=requestedDayFrom &&
    Date.parse(requestedDayFrom)>Date.parse(effectiveFrom)?requestedDayFrom:effectiveFrom;
  // Sem credenciais da organização não consultar orçamentos, câmeras ou vendas.
  const connection=await admin.from("pdv_legal_connections")
    .select("organization_id,status").eq("organization_id",organizationId).maybeSingle();
  if(connection.error||!connection.data||connection.data.status!=="paused")
    return inactiveSnapshot();

  const [budget,checkpoints,bindings]=await Promise.all([
    admin.from("pdv_legal_read_budgets").select("enabled")
      .eq("organization_id",organizationId).maybeSingle(),
    admin.from("pdv_legal_sync_checkpoints").select("branch_code,status")
      .eq("organization_id",organizationId).eq("status","enabled").limit(50),
    admin.from("pdv_legal_camera_bindings").select("camera_id,organization_id,branch_code,terminal_id,zone_id,status")
      .eq("organization_id",organizationId).limit(50),
  ]);
  if (budget.error||checkpoints.error||bindings.error ||
      budget.data?.enabled!==true ||
      !checkpoints.data?.length || !bindings.data?.length) return inactiveSnapshot();

  // Read only non-secret authorization for branches outside the legacy pilot.
  // Do not let an unavailable new table interrupt authorized legacy sales.
  const legacyAuthorized=(branch:string,terminal:string)=>legacyScope &&
    isAuthorizedPdvTerminal(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,organizationId,branch,terminal);
  const needBranchScopes=bindings.data.some(row=>!legacyAuthorized(String(row.branch_code),String(row.terminal_id)));
  const officialScopes=new Map<string,{siteId:string;terminalIds:string[]}>();
  if(needBranchScopes){
    const scoped=await admin.from("pdv_legal_official_branches")
      .select("branch_code,site_id,terminal_ids").eq("organization_id",organizationId)
      .eq("status","enabled").limit(101);
    if(!scoped.error && scoped.data && scoped.data.length<=100){
      for(const row of scoped.data){
        if(Array.isArray(row.terminal_ids))officialScopes.set(String(row.branch_code),{
          siteId:String(row.site_id),terminalIds:row.terminal_ids,
        });
      }
    }
  }
  const cameras = uniquePdvTerminalCameraKeys((bindings.data??[]).map(row=>({
    cameraId:String(row.camera_id),organizationId:String(row.organization_id),
    branchCode:String(row.branch_code),terminalId:String(row.terminal_id),
    zoneId:String(row.zone_id??""),status:String(row.status),
  }))).filter(row=>
    (!requested.length || requested.includes(row.cameraId)) &&
    pdvMonitoringVisibility({
      requestedOrganizationId:organizationId,
      connectionOrganizationId:String(connection.data!.organization_id),
      credentialStatus:String(connection.data!.status),
      bindingOrganizationId:row.organizationId,
      cameraId:row.cameraId,branchCode:row.branchCode,
      terminalId:row.terminalId,bindingStatus:row.status,
      checkpointStatus:(checkpoints.data??[]).find(cp=>cp.branch_code===row.branchCode)?.status??null,
      budgetEnabled:true,
      allowedTerminal:legacyAuthorized(row.branchCode,row.terminalId) ||
        officialScopes.get(row.branchCode)?.terminalIds.includes(row.terminalId)===true,
      featureEnabled:true,
    })==="connected").slice(0,12);
  if(!cameras.length)return inactiveSnapshot();
  const terminalCounts=new Map<string,number>();
  for(const row of bindings.data??[]){
    if(row.status!=="draft")continue;
    const cameraId=String(row.camera_id);
    terminalCounts.set(cameraId,(terminalCounts.get(cameraId)??0)+1);
  }

  // Garante existência de cada câmera na própria organização (client não controla essa lista).
  const [valid,entitlements,zones]=await Promise.all([
    admin.from("cameras").select("id,name,site_id,status,pairing_status,last_seen_at")
      .eq("organization_id",organizationId).in("id",cameras.map(c=>c.cameraId)),
    admin.from("camera_entitlements").select("camera_id,monitoring_allowed,capture_ends_at")
      .eq("organization_id",organizationId).in("camera_id",cameras.map(c=>c.cameraId)),
    admin.from("camera_zones").select("id,name")
      .eq("organization_id",organizationId).eq("zone_type","service").in("id",cameras.map(c=>c.zoneId)),
  ]);
  if(valid.error||entitlements.error||!valid.data||!entitlements.data)return inactiveSnapshot();
  const zoneNames=new Map((zones.data??[]).map(zone=>[String(zone.id),String(zone.name)]));
  const nowForRights=Date.now();
  const activeEntitlements=new Set(entitlements.data.filter(e=>
    e.monitoring_allowed===true &&
    (!e.capture_ends_at || Date.parse(String(e.capture_ends_at))>nowForRights))
    .map(e=>String(e.camera_id)));
  const historical=new Map<string,HistoricalEvidenceWindow>();
  if(input.historicalEvidence){
    await Promise.all(entitlements.data.filter(e=>e.monitoring_allowed===false).map(async e=>{
      const id=String(e.camera_id);
      if(!valid.data!.some(c=>String(c.id)===id&&c.pairing_status==="paired"))return;
      const w=await loadHistoricalEvidenceWindow(admin,organizationId,id,nowForRights);
      if(w?.plan_code==="intensive")historical.set(id,w);
    }));
  }
  // Fiscal history is stored independently from the RTMP connection.
  // Show only authorized, paired cameras while their entitlement is valid.
  // Camera status/lastFrameAt still controls *visual* evidence elsewhere.
  const authorizedCameras=new Map(valid.data.filter(camera=>
    camera.pairing_status==="paired" &&
    (activeEntitlements.has(String(camera.id)) || historical.has(String(camera.id)))
  ).map(camera=>[String(camera.id),String(camera.name)]));
  if(!authorizedCameras.size)return inactiveSnapshot();

  // Select only verified authorized terminals, never arbitrary POS identifiers.
  const allowedBindings=cameras.filter(c=>authorizedCameras.has(c.cameraId) &&
    (legacyAuthorized(c.branchCode,c.terminalId) ||
      officialScopes.get(c.branchCode)?.siteId===valid.data!.find(v=>String(v.id)===c.cameraId)?.site_id));
  if(!allowedBindings.length)return inactiveSnapshot();
  const allowedCameraIds=new Set(allowedBindings.map(b=>b.cameraId));
  for(const cameraId of authorizedCameras.keys())if(!allowedCameraIds.has(cameraId))authorizedCameras.delete(cameraId);
  const terminals=allowedBindings.map(c=>({id:c.terminalId,label:zoneNames.get(c.zoneId)??"Caixa "+c.terminalId.slice(-4)}))
    .filter((v,i,a)=>a.findIndex(x=>x.id===v.id)===i);
  if(input.scopeOnly)return {connected:true,cameraIds:[...authorizedCameras.keys()],terminals,sales:[]};
  const {terminalFilter, fiscalFilter}=input;
  const historicalBounds=<T extends {gte(column:string,value:string):T;lte(column:string,value:string):T}>(q:T,cameraId:string):T=>{
    const w=historical.get(cameraId);
    return w?q.gte("received_at",w.period_start).lte("received_at",w.capture_end):q;
  };
  function applyFiscalFilter<T extends {eq(column: string, value: boolean): T}>(query: T): T {
    if(fiscalFilter==="cancelled")return query.eq("has_item_cancellation",true);
    if(fiscalFilter==="reversed")return query.eq("is_reversed",true);
    if(fiscalFilter==="regular")return query.eq("has_item_cancellation",false).eq("is_reversed",false);
    return query;
  }
  // Filter the authorized bindings directly. Unknown terminals match no bindings.
  const differenceMode=input.visualReview==="difference"&&
    process.env.PDV_SALE_CLIPS_ENABLED==="true"&&sortDirection==="descending";
  const cursor=differenceMode||input.timelinePage?input.cursor??null:null;
  const timelineLimit=input.timelinePage?Math.max(20,Math.min(5000,Math.floor(input.timelinePrefixLimit??20))):20;
  const saleSelect="sale_id,branch_code,terminal_id,opened_at,received_at,registered_units,cancelled_units,total_amount,has_item_cancellation,has_payment_record,is_reversed";
  type SaleRow=Readonly<{sale_id:unknown;branch_code:unknown;terminal_id:unknown;opened_at:unknown;
    received_at:unknown;registered_units:unknown;cancelled_units:unknown;total_amount:unknown;
    has_item_cancellation:unknown;has_payment_record:unknown;is_reversed:unknown}>;
  const toSale=(camera:typeof allowedBindings[number],row:SaleRow):PdvMonitoringSale[]=>{
      const received=String(row.received_at??"");
      if(!received||!Number.isFinite(Date.parse(received)))return[];
      return[{
        key:[organizationId,row.branch_code,row.terminal_id,row.sale_id].map(v=>encodeURIComponent(String(v))).join(":"),
        cameraId:camera.cameraId,cameraName:authorizedCameras.get(camera.cameraId)!,
        branchCode:camera.branchCode,terminalId:camera.terminalId,
        zoneId:camera.zoneId,zoneName:zoneNames.get(camera.zoneId)??undefined,
        cameraTerminalCount:terminalCounts.get(camera.cameraId)??1,
        openedAt:row.opened_at?String(row.opened_at):null,
        receivedAt:received,
        registeredUnits:Number(row.registered_units),
        cancelledUnits:Number(row.cancelled_units),
        totalAmount:row.total_amount==null?null:Number(row.total_amount),
        hasItemCancellation:row.has_item_cancellation===true,
        hasPaymentRecord:row.has_payment_record===true,isReversed:row.is_reversed===true,
      }];
  };
  if(differenceMode){
    const nowIso=new Date().toISOString(),nowMs=Date.parse(nowIso);
    const pages=await Promise.all(allowedBindings.filter(c=>!terminalFilter||c.terminalId===terminalFilter).map(camera=>{
      // Same organization/branch/terminal/time/visibility limits as the
      // listing; the clip must belong to this exact receipt, camera and zone.
      const base=()=>{
        let query=admin.from("pdv_legal_sale_records")
          .select(saleSelect+",pdv_sale_clips!inner(camera_id,zone_id,part_index,part_count,status,analysis_probable_items,analysis_counter_visible_items,analysis_count_limited,expires_at)")
          .eq("organization_id",organizationId).eq("branch_code",camera.branchCode)
          .eq("terminal_id",camera.terminalId)
          .eq("is_reversed",false).eq("has_payment_record",true)
          .eq("pdv_sale_clips.camera_id",camera.cameraId).eq("pdv_sale_clips.zone_id",camera.zoneId)
          .eq("pdv_sale_clips.status","ready").gt("pdv_sale_clips.expires_at",nowIso)
          .gte("received_at",effectiveFrom);
        if(visibleFrom)query=query.gte("opened_at",visibleFrom);
        return applyFiscalFilter(historicalBounds(query,camera.cameraId));
      };
      type Row=SaleRow&{pdv_sale_clips?:unknown};
      const rows=async(query:PromiseLike<{data:unknown;error:unknown}>)=>{
        const {data,error}=await query;
        return error||!Array.isArray(data)?null:data as Row[];
      };
      return scanPdvDifferenceTerminal<Row,PdvMonitoringSale>({
        cursor,toIso,
        ...(input.countReviewTotal&&!cursor?{pageSize:5000}:input.timelinePage?{pageSize:timelineLimit}:{}),
        fetchBefore:(upper,limit)=>rows(base().lt("received_at",upper)
          .order("received_at",{ascending:false}).limit(limit)),
        fetchBucket:(from,to,limit)=>rows(base().gte("received_at",from).lt("received_at",to).limit(limit)),
        toSale:row=>{
          const [sale]=toSale(camera,row);
          if(!sale)return null;
          const estimate=pdvReceiptVisualEstimate(Array.isArray(row.pdv_sale_clips)?row.pdv_sale_clips as DifferenceClip[]:[]);
          return estimate?{...sale,visualEstimate:{possibleItems:estimate.possibleItems,limited:estimate.limited}}:sale;
        },
        isCandidate:row=>isPdvDifferenceCandidate(row,camera,nowMs),
      });
    }));
    const page=pdvDifferencePage(pages,input.timelinePage?timelineLimit:PDV_DIFFERENCE_PAGE_SIZE);
    const reviewTotal=input.countReviewTotal&&!cursor&&pages.every(p=>!p.failed&&!p.floor)&&allowedBindings.length<12&&bindings.data.length<50&&checkpoints.data.length<50
      ?new Set(pages.flatMap(p=>p.sales.map(s=>s.key))).size:null;
    return {
      connected:true,cameraIds:[...authorizedCameras.keys()],terminals,sales:page.sales,
      nextCursor:page.nextCursor,reviewTotal,
      reviewScope:pages.some(p=>p.failed)?"recent_only":"server_range",
      totalSalesCount:null,selectedDaySalesCount:null,
    };
  }
  const results=await Promise.all(allowedBindings.filter(c=>!terminalFilter||c.terminalId===terminalFilter).map(async camera=>{
    const listQuery=()=>{
      let query=admin.from("pdv_legal_sale_records").select(saleSelect)
        .eq("organization_id",organizationId).eq("branch_code",camera.branchCode)
        .eq("terminal_id",camera.terminalId)
        .gte("received_at",effectiveFrom).lt("received_at",toIso);
      if(visibleFrom)query=query.gte("opened_at",visibleFrom);
      return applyFiscalFilter(historicalBounds(query,camera.cameraId));
    };
    // A contagem usa as mesmas permissões e limites temporais da listagem,
    // mas não transfere registros, imagens nem cupons para calcular o total.
    async function countSales(startIso:string):Promise<number|null>{
      let countQuery=admin.from("pdv_legal_sale_records")
        .select("sale_id",{count:"exact",head:true})
        .eq("organization_id",organizationId).eq("branch_code",camera.branchCode)
        .eq("terminal_id",camera.terminalId)
        .gte("received_at",startIso).lt("received_at",toIso);
      if(visibleFrom)countQuery=countQuery.gte("opened_at",visibleFrom);
      const {count,error}=await applyFiscalFilter(historicalBounds(countQuery,camera.cameraId));
      return error||typeof count!=="number"?null:count;
    }
    if(input.completeReportRange){
      const countBefore=await countSales(effectiveFrom);
      // Bounded by design; refuse partial numbers rather than invent totals.
      if(countBefore===null||countBefore>5000)return {sales:[] as PdvMonitoringSale[],periodCount:null,dayCount:null,complete:false};
      const sales:PdvMonitoringSale[]=[];
      for(let offset=0;offset<countBefore;offset+=250){
        const page=await listQuery().order("received_at",{ascending:true}).order("sale_id",{ascending:true}).range(offset,Math.min(offset+249,countBefore-1));
        if(page.error||!page.data)return {sales:[] as PdvMonitoringSale[],periodCount:null,dayCount:null,complete:false};
        sales.push(...page.data.flatMap(row=>toSale(camera,row)));
      }
      const countAfter=await countSales(effectiveFrom);
      const complete=countAfter===countBefore&&sales.length===countBefore&&new Set(sales.map(x=>x.key)).size===countBefore;
      return {sales,periodCount:complete?countBefore:null,dayCount:complete?countBefore:null,complete};
    }
    if(input.timelinePage&&input.countOnly){
      const [periodCount,dayCount]=await Promise.all([
        requestedDayFrom?countSales(effectiveFrom):Promise.resolve(null),
        requestedDayFrom&&dayLowerBound!==effectiveFrom?countSales(dayLowerBound):Promise.resolve(null),
      ]);
      return {sales:[] as PdvMonitoringSale[],floor:null,failed:false,periodCount,dayCount:dayLowerBound===effectiveFrom?periodCount:dayCount,complete:false};
    }
    if(input.timelinePage){
      const rows=async(q:PromiseLike<{data:unknown;error:unknown}>)=>{
        const {data,error}=await q;
        return error||!Array.isArray(data)?null:data as SaleRow[];
      };
      const [scan,periodCount,dayCount]=await Promise.all([
        scanPdvDifferenceTerminal<SaleRow,PdvMonitoringSale>({
          cursor,toIso,pageSize:timelineLimit,batchRows:timelineLimit>20?200:21,maxBatches:timelineLimit>20?Math.ceil(timelineLimit/199)+2:4,
          fetchBefore:(upper,limit)=>rows(listQuery().lt("received_at",upper).order("received_at",{ascending:false}).limit(limit)),
          fetchBucket:(from,to,limit)=>rows(listQuery().gte("received_at",from).lt("received_at",to).limit(limit)),
          toSale:row=>toSale(camera,row)[0]??null,isCandidate:()=>true,
        }),
        requestedDayFrom?countSales(effectiveFrom):Promise.resolve(null),
        requestedDayFrom&&dayLowerBound!==effectiveFrom?countSales(dayLowerBound):Promise.resolve(null),
      ]);
      return {...scan,periodCount,dayCount:dayLowerBound===effectiveFrom?periodCount:dayCount,complete:false};
    }
    const [listResult,periodCount,dayCount]=await Promise.all([
      listQuery().order("received_at",{ascending:sortDirection==="ascending"}).limit(50),
      requestedDayFrom?countSales(effectiveFrom):Promise.resolve(null),
      requestedDayFrom&&dayLowerBound!==effectiveFrom?countSales(dayLowerBound):Promise.resolve(null),
    ]);
    const {data,error}=listResult;
    const sales=(error||!data?[]:data).flatMap(row=>toSale(camera,row));
    return {sales,periodCount,dayCount:dayLowerBound===effectiveFrom?periodCount:dayCount,complete:false};
  }));
  const countsComplete=!!requestedDayFrom&&results.every(row=>
    typeof row.periodCount==="number"&&typeof row.dayCount==="number");
  const timelinePage=input.timelinePage?pdvDifferencePage(results.map(row=>({sales:row.sales,floor:"floor" in row?row.floor??null:null})),timelineLimit):null;
  const sorted=results.flatMap(row=>row.sales).sort((a,b)=>sortDirection==="ascending"
      ?Date.parse(a.receivedAt)-Date.parse(b.receivedAt)||a.key.localeCompare(b.key)
      :Date.parse(b.receivedAt)-Date.parse(a.receivedAt)||b.key.localeCompare(a.key));
  const reportSourceComplete=results.every(row=>row.complete)&&new Set(sorted.map(row=>row.key)).size===sorted.length&&allowedBindings.length<12&&bindings.data.length<50&&checkpoints.data.length<50;
  return {
    connected:true,
    cameraIds:[...authorizedCameras.keys()],
    terminals,
    sales:timelinePage?timelinePage.sales:input.completeReportRange?sorted:sorted.slice(0,60),
    ...(timelinePage?{nextCursor:timelinePage.nextCursor,reviewScope:results.some(row=>"failed" in row&&row.failed)?"recent_only" as const:"server_range" as const}:{}),
    ...(input.completeReportRange?{reportSourceComplete:reportSourceComplete&&(!visibleFrom||Date.parse(visibleFrom)<=Date.parse(fromIso)),reportBranches:[...new Set(allowedBindings.map(c=>c.branchCode))],reportBindings:allowedBindings.map(c=>({branchCode:c.branchCode,terminalId:c.terminalId,cameraId:c.cameraId,zoneId:c.zoneId,label:zoneNames.get(c.zoneId)??"Caixa "+c.terminalId.slice(-4)}))}:{}),
    // Não rotular uma contagem parcial como total em caso de falha de consulta.
    totalSalesCount:requestedDayFrom?(countsComplete?
      results.reduce((sum,row)=>sum+row.periodCount!,0):null):undefined,
    selectedDaySalesCount:requestedDayFrom?(countsComplete?
      results.reduce((sum,row)=>sum+row.dayCount!,0):null):undefined,
  };
}

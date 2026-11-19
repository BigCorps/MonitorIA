import { createAdminClient } from "@/src/lib/supabase/admin";
import { isAuthorizedPdvTerminal } from "@/src/pdv-legal/authorized-terminals";
import { pdvMonitoringVisibility, uniquePdvTerminalCameraKeys } from "./monitoring-visibility";

/** Somente as vendas mínimas de uma câmera vinculada, nunca o DTO fiscal. */
export type PdvMonitoringSale = Readonly<{
  key: string;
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
}>;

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
  fromIso: string | null;
  toIso: string | null;
}>): Promise<PdvMonitoringSnapshot> {
  const {organizationId,fromIso,toIso,sortDirection="descending"}=input;
  if (process.env.PDV_LEGAL_MONITORING_ENABLED!=="true" ||
      (process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID &&
       process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==organizationId) ||
      !fromIso || !toIso ||
      !idPattern.test(organizationId) ||
      !Number.isFinite(Date.parse(fromIso)) || !Number.isFinite(Date.parse(toIso)) ||
      Date.parse(toIso)<=Date.parse(fromIso) ||
      Date.parse(toIso)-Date.parse(fromIso)>31*86400_000) return inactiveSnapshot();
  const requested=(input.selectedCameraIds??[]).filter(id=>idPattern.test(id)).slice(0,32);
  if (input.selectedCameraIds?.length && !requested.length) return inactiveSnapshot();

  const admin=createAdminClient();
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
      allowedTerminal:isAuthorizedPdvTerminal(
        process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,organizationId,row.branchCode,row.terminalId),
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
    admin.from("cameras").select("id,name,status,pairing_status,last_seen_at")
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
  // Fiscal history is stored independently from the RTMP connection.
  // Show only authorized, paired cameras while their entitlement is valid.
  // Camera status/lastFrameAt still controls *visual* evidence elsewhere.
  const authorizedCameras=new Map(valid.data.filter(camera=>
    camera.pairing_status==="paired" &&
    activeEntitlements.has(String(camera.id))
  ).map(camera=>[String(camera.id),String(camera.name)]));
  if(!authorizedCameras.size)return inactiveSnapshot();

  // Select only verified authorized terminals, never arbitrary POS identifiers.
  const allowedBindings=cameras.filter(c=>authorizedCameras.has(c.cameraId));
  const terminals=allowedBindings.map(c=>({id:c.terminalId,label:zoneNames.get(c.zoneId)??"Caixa "+c.terminalId.slice(-4)}))
    .filter((v,i,a)=>a.findIndex(x=>x.id===v.id)===i);
  const terminalFilter=typeof input.terminalFilter==="string"&&
    terminals.some(t=>t.id===input.terminalFilter)?input.terminalFilter:null;
  const fiscalFilter=["cancelled","reversed","regular"].includes(input.fiscalFilter??"")?input.fiscalFilter:"all";
  // Nunca carregar vendas de outros terminais ou de outras filiais.
  const results=await Promise.all(allowedBindings.filter(c=>!terminalFilter||c.terminalId===terminalFilter).map(async camera=>{
    let query=admin.from("pdv_legal_sale_records")
      .select("sale_id,branch_code,terminal_id,opened_at,received_at,registered_units,cancelled_units,total_amount,has_item_cancellation,has_payment_record,is_reversed")
      .eq("organization_id",organizationId).eq("branch_code",camera.branchCode)
      .eq("terminal_id",camera.terminalId)
      .gte("received_at",effectiveFrom).lt("received_at",toIso);
    // Both fiscal creation and receipt times must follow the verified cutoff.
    if(visibleFrom)query=query.gte("opened_at",visibleFrom);
    if(fiscalFilter==="cancelled")query=query.eq("has_item_cancellation",true);
    if(fiscalFilter==="reversed")query=query.eq("is_reversed",true);
    if(fiscalFilter==="regular")query=query.eq("has_item_cancellation",false).eq("is_reversed",false);
    // A contagem usa as mesmas permissões e limites temporais da listagem,
    // mas não transfere registros, imagens nem cupons para calcular o total.
    async function countSales(startIso:string):Promise<number|null>{
      let countQuery=admin.from("pdv_legal_sale_records")
        .select("sale_id",{count:"exact",head:true})
        .eq("organization_id",organizationId).eq("branch_code",camera.branchCode)
        .eq("terminal_id",camera.terminalId)
        .gte("received_at",startIso).lt("received_at",toIso);
      if(visibleFrom)countQuery=countQuery.gte("opened_at",visibleFrom);
      if(fiscalFilter==="cancelled")countQuery=countQuery.eq("has_item_cancellation",true);
      if(fiscalFilter==="reversed")countQuery=countQuery.eq("is_reversed",true);
      if(fiscalFilter==="regular")countQuery=countQuery.eq("has_item_cancellation",false).eq("is_reversed",false);
      const {count,error}=await countQuery;
      return error||typeof count!=="number"?null:count;
    }
    const [listResult,periodCount,dayCount]=await Promise.all([
      query.order("received_at",{ascending:sortDirection==="ascending"}).limit(50),
      requestedDayFrom?countSales(effectiveFrom):Promise.resolve(null),
      requestedDayFrom&&dayLowerBound!==effectiveFrom?countSales(dayLowerBound):Promise.resolve(null),
    ]);
    const {data,error}=listResult;
    const sales=(error||!data?[]:data).flatMap(row=>{
      const received=String(row.received_at??"");
      if(!received||!Number.isFinite(Date.parse(received)))return[];
      return[{
        key:[organizationId,row.branch_code,row.terminal_id,row.sale_id].map(encodeURIComponent).join(":"),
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
    });
    return {sales,periodCount,dayCount:dayLowerBound===effectiveFrom?periodCount:dayCount};
  }));
  const countsComplete=!!requestedDayFrom&&results.every(row=>
    typeof row.periodCount==="number"&&typeof row.dayCount==="number");
  return {
    connected:true,
    cameraIds:[...authorizedCameras.keys()],
    terminals,
    sales:results.flatMap(row=>row.sales).sort((a,b)=>sortDirection==="ascending"
      ?Date.parse(a.receivedAt)-Date.parse(b.receivedAt)||a.key.localeCompare(b.key)
      :Date.parse(b.receivedAt)-Date.parse(a.receivedAt)||b.key.localeCompare(a.key)).slice(0,60),
    // Não rotular uma contagem parcial como total em caso de falha de consulta.
    totalSalesCount:requestedDayFrom?(countsComplete?
      results.reduce((sum,row)=>sum+row.periodCount!,0):null):undefined,
    selectedDaySalesCount:requestedDayFrom?(countsComplete?
      results.reduce((sum,row)=>sum+row.dayCount!,0):null):undefined,
  };
}

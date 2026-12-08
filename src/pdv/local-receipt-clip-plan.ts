import {projectModuleSale} from "@/src/lib/pdv-module-sales";
import {planPdvSaleClipParts,PDV_SALE_CLIP_SOURCE_WINDOW_MS,type PdvSaleClipPart} from "@/src/pdv-legal/sale-clip-plan";

/** Local-provider counterpart to PDV Legal's receipt-led planner.
 * A caller MUST establish this grant from the authenticated installation,
 * active module/terminal, active zone, and camera capture entitlement.
 * This pure function is not an authorization service or an upload endpoint.
 */
export type LocalPdvCaptureGrant=Readonly<{
  organizationId:string;agentId:string;moduleId:string;provider:string;branchCode:string;
  terminalId:string;cameraId:string;zoneId:string;
  captureStartedAt:string;captureEndsAt:string;
}>;
type Source=Parameters<typeof projectModuleSale>;
export type LocalPdvClipPart=PdvSaleClipPart&Readonly<{
  organizationId:string;agentId:string;moduleId:string;provider:string;
  branchCode:string;terminalId:string;saleId:string;cameraId:string;zoneId:string;
  receiptRevision:number;identity:string;
}>;
type Result=
  |Readonly<{status:"blocked"|"waiting"|"unavailable";parts:readonly []}>
  |Readonly<{status:"planned";parts:readonly LocalPdvClipPart[]}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const provider=/^[a-z][a-z0-9_-]{0,39}$/;
const empty=(status:"blocked"|"waiting"|"unavailable"):Result=>({status,parts:[]});
export function planLocalPdvReceiptClips(
  source:Source,grant:LocalPdvCaptureGrant,now=Date.now()
):Result{
  const [scope,row,bindings]=source;
  if(!Number.isFinite(now)||!provider.test(grant.provider)||grant.provider==="pdv_legal"||
    ![grant.organizationId,grant.agentId,grant.moduleId,grant.cameraId,grant.zoneId].every(v=>uuid.test(v))||
    scope.id!==grant.moduleId||scope.provider!==grant.provider||scope.branch_code!==grant.branchCode||
    row.terminal_id!==grant.terminalId||typeof row.sale_id!=="string"||row.sale_id.length<1||row.sale_id.length>120)return empty("blocked");
  const sale=projectModuleSale(scope,row,bindings);
  if(!sale||sale.cameraId!==grant.cameraId||sale.zoneId!==grant.zoneId||sale.terminalId!==grant.terminalId)return empty("blocked");
  const start=Date.parse(grant.captureStartedAt),end=Date.parse(grant.captureEndsAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end||now<start||now>=end)return empty("blocked");
  const parts=planPdvSaleClipParts({openedAt:sale.openedAt,receivedAt:sale.receivedAt});
  if(!parts.length)return empty("unavailable");
  // Never claim a video that spans time outside its actual capture authorization.
  if(parts.some(p=>Date.parse(p.clipStartsAt)<start||Date.parse(p.clipEndsAt)>end))return empty("unavailable");
  if(parts.some(p=>Date.parse(p.clipStartsAt)<now-PDV_SALE_CLIP_SOURCE_WINDOW_MS))return empty("unavailable");
  if(parts.some(p=>Date.parse(p.clipEndsAt)>now-1000))return empty("waiting");
  return {status:"planned",parts:parts.map(part=>({...part,
    organizationId:grant.organizationId,agentId:grant.agentId,moduleId:grant.moduleId,provider:grant.provider,
    branchCode:grant.branchCode,terminalId:grant.terminalId,saleId:row.sale_id,cameraId:grant.cameraId,zoneId:grant.zoneId,
    receiptRevision:row.revision,
    // Stable across idempotent receipt revisions, but not across provider/module/zone.
    identity:JSON.stringify([grant.organizationId,grant.provider,grant.moduleId,grant.branchCode,grant.terminalId,row.sale_id,grant.cameraId,grant.zoneId,part.partIndex])
  }))};
}

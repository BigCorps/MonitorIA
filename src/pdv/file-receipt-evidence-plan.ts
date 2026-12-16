/** Evidence qualification for delayed file reports. This is not a claim,
 * upload, media authorization, or scheduler. A trusted server must verify the
 * historical binding and actual source retention before calling this function.
 */
import {planPdvSaleClipParts,type PdvSaleClipPart} from "../pdv-legal/sale-clip-plan";
import type {FileReceiptProjection,FileReceiptRef} from "./file-receipt-projection";

type Span=Readonly<{startsAt:string;endsAt:string}>;
export type FileHistoricalEvidenceScope=Readonly<{
 organizationId:string;moduleId:string;siteId:string;cameraId:string;zoneId:string;branchCode:string;terminalId:string;
 moduleRevision:number;profileRevision:number;profileId:string;
 monitoringAuthorized:boolean;
 // Independently verified historical binding, entitlement, and coverage,
 // not a retention setting or a guess from the first/last available segment.
 bindingWindow:Span;captureWindow:Span;observedAt:string;validUntil:string;
 coverage:readonly Span[];
}>;
type CandidatePart=PdvSaleClipPart&Readonly<{identity:string}>;
type Result=Readonly<{state:"blocked"|"review_only"|"waiting"|"unavailable";parts:readonly []}>
 | Readonly<{state:"candidate";parts:readonly CandidatePart[]}>;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ts=(s:unknown)=>typeof s==="string"&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)?Date.parse(s):NaN;
const valid=(s:Span)=>!!s&&Number.isFinite(ts(s.startsAt))&&Number.isFinite(ts(s.endsAt))&&ts(s.startsAt)<ts(s.endsAt);
const empty=(state:"blocked"|"review_only"|"waiting"|"unavailable"):Result=>({state,parts:[]});
const covers=(s:Span,a:number,b:number)=>valid(s)&&ts(s.startsAt)<=a&&ts(s.endsAt)>=b;

export function planFileReceiptEvidence(projection:FileReceiptProjection,grant:FileHistoricalEvidenceScope,now=Date.now()):Result{
 const r:FileReceiptRef=projection.ref,b=r.binding;
 if(!grant.monitoringAuthorized||!Number.isFinite(now)||!uuid.test(grant.profileId)||
    r.organizationId!==grant.organizationId||r.moduleId!==grant.moduleId||
    r.moduleRevision!==grant.moduleRevision||r.profileRevision!==grant.profileRevision||
    b.siteId!==grant.siteId||b.cameraId!==grant.cameraId||b.zoneId!==grant.zoneId||
    b.branchCode!==grant.branchCode||b.terminalId!==grant.terminalId||
    !valid(grant.bindingWindow)||!valid(grant.captureWindow))return empty("blocked");
 if(projection.kind!=="fiscal_sale"||projection.sale.isReversed)return empty("review_only");
 if(projection.sale.provider!=="csv"||projection.sale.cameraId!==b.cameraId||projection.sale.zoneId!==b.zoneId||
    projection.sale.branchCode!==b.branchCode||projection.sale.terminalId!==b.terminalId||
    projection.sale.key!==["csv",r.moduleId,r.storageId].map(encodeURIComponent).join(":")||
    ts(projection.sale.receivedAt)!==ts(r.sourceClosedAt))return empty("blocked");
 const observed=ts(grant.observedAt),expires=ts(grant.validUntil);
 if(!Number.isFinite(observed)||!Number.isFinite(expires)||observed>now||expires<=now||expires<=observed||
    now-observed>60_000||expires-observed>60_000||!Array.isArray(grant.coverage)||grant.coverage.length>2000||
    grant.coverage.some(s=>!valid(s)||ts(s.endsAt)>observed))return empty("blocked");
 const parts=planPdvSaleClipParts(projection.sale);
 if(!parts.length)return empty("unavailable");
 const a=ts(parts[0].clipStartsAt),z=ts(parts[parts.length-1].clipEndsAt);
 if(!covers(grant.bindingWindow,a,z)||!covers(grant.captureWindow,a,z))return empty("unavailable");
 if(z>now-1000)return empty("waiting");
 // Coverage must be continuous across the entire window, not simply contain
 // its endpoints. Adjacent spans may be combined; never bridge a gap.
 const ordered=[...grant.coverage].sort((x,y)=>ts(x.startsAt)-ts(y.startsAt));
 let cursor=a;
 for(const span of ordered){
  const start=ts(span.startsAt),end=ts(span.endsAt);
  if(end<=cursor)continue;
  if(start>cursor)break;
  cursor=Math.max(cursor,end);
  if(cursor>=z)break;
 }
 if(cursor<z)return empty("unavailable");
 // A candidate still requires live reauthorization, source seal/hash,
 // retrieval, completeness, attribution and the existing review pipeline.
 return {state:"candidate",parts:parts.map(p=>({...p,identity:JSON.stringify([
  r.organizationId,r.provider,r.moduleId,r.storageId,b.branchCode,b.terminalId,b.cameraId,b.zoneId,
  grant.profileId,r.moduleRevision,r.profileRevision,p.partIndex
 ])}))};
}

/** Link a reported Onii transaction to an already-preserved event clip.
 * This is a candidate for controlled media retrieval, NOT payment confirmation,
 * proof of product count, proof of uninterrupted video, or an AI job.
 * The caller must load authenticated, tenant-scoped historical grants and
 * complete candidate windows from the server. Never accept evidence from upload.
 */
import type {OniiDailySnapshot} from "./onii-daily-snapshot";
export type OniiEvidenceGrant=Readonly<{
 organizationId:string;moduleId:string;branchCode:string;terminalId:string;
 siteId:string;cameraId:string;profileId:string;zoneId:string;
 startsAt:string;endsAt:string;currentAuthorized:boolean;historicalAuthorized:boolean;
}>;
export type PreservedClip=Readonly<{
 id:string;organizationId:string;cameraId:string;eventId:string;
 status:string;kind:string;capturedAt:string;expiresAt:string|null;deleted:boolean;
 byteSize:number;sha256:string|null;
}>;
export type TerminalEvent=Readonly<{
 id:string;organizationId:string;siteId:string;cameraId:string;profileId:string;
 startsAt:string;endsAt:string;deleted:boolean;requiresReview:boolean;
 signals:readonly Readonly<{type:string;offsetSeconds:number;confidence:number;zoneIds:readonly string[]}>[];
 clips:readonly PreservedClip[];
}>;
type Match=Readonly<{identity:string;state:"candidate";eventId:string;clipId:string;deltaMs:number;sha256:string}>
 | Readonly<{identity:string;state:"outside_authorized_capture"|"not_payment"|"unavailable"|"ambiguous"}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ts=(s:string|null)=>typeof s==="string"&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)?Date.parse(s):NaN;
const inside=(x:number,a:number,b:number)=>Number.isFinite(x)&&x>=a&&x<b;
const MAX_DELTA_MS=15_000; // narrow pilot; no wider guessing or nearest-neighbor fallback
export function matchOniiPreservedEvidence(snapshot:OniiDailySnapshot,grant:OniiEvidenceGrant,events:readonly TerminalEvent[],now=Date.now()):readonly Match[]{
 const start=ts(grant.startsAt),end=ts(grant.endsAt);
 if(!grant.currentAuthorized||!grant.historicalAuthorized||!Number.isFinite(now)||!Number.isFinite(start)||!Number.isFinite(end)||start>=end||
    snapshot.organizationId!==grant.organizationId||snapshot.moduleId!==grant.moduleId||snapshot.branchCode!==grant.branchCode||snapshot.terminalId!==grant.terminalId||
    ![grant.organizationId,grant.moduleId,grant.siteId,grant.cameraId,grant.profileId,grant.zoneId].every(x=>uuid.test(x))||
    new Set(snapshot.transactions.map(t=>t.identity)).size!==snapshot.transactions.length||
    events.length>10000||new Set(events.map(e=>e.id)).size!==events.length)throw Error("onii_evidence_scope_invalid");
 type SignalCandidate={eventId:string;clipId:string;deltaMs:number;sha256:string};
 const byReceipt=new Map<string,SignalCandidate[]>();
 const competingEvents=new Map<string,number>();
 const receiptUsersByEvent=new Map<string,Set<string>>();
 for(const t of snapshot.transactions){
  const at=ts(t.sourceTransactionAt);
  if(!inside(at,start,end))continue;
  const candidates:SignalCandidate[]=[];
  for(const event of events){
   if(event.organizationId!==grant.organizationId||event.siteId!==grant.siteId||event.cameraId!==grant.cameraId||
      event.profileId!==grant.profileId||!uuid.test(event.id)||event.deleted||event.requiresReview)continue;
   const a=ts(event.startsAt),b=ts(event.endsAt);
   // Entire event must be inside historical authorization. A signal must be
   // inside the event and close to the fiscal anchor, not just same day.
   if(!inside(a,start,end)||!Number.isFinite(b)||b<=a||b>end||b>now||at<a||at>b)continue;
   const signals=event.signals.filter(s=>s.type==="terminal_activity"&&s.zoneIds.includes(grant.zoneId)&&
    Number.isFinite(s.confidence)&&s.confidence>=0.7&&s.confidence<=1&&Number.isFinite(s.offsetSeconds)&&s.offsetSeconds>=0&&
    a+Math.round(s.offsetSeconds*1000)<=b&&Math.abs(a+Math.round(s.offsetSeconds*1000)-at)<=MAX_DELTA_MS);
   if(!signals.length)continue;
   competingEvents.set(t.identity,(competingEvents.get(t.identity)??0)+1);
   // An event near several transactions (including declined/void attempts)
   // is ambiguous even if only one of those transactions was successful.
   const users=receiptUsersByEvent.get(event.id)??new Set<string>();users.add(t.identity);receiptUsersByEvent.set(event.id,users);
   const clips=event.clips.filter(c=>c.kind==="preserved_clip"&&c.status==="ready"&&!c.deleted&&uuid.test(c.id)&&
    c.organizationId===grant.organizationId&&c.cameraId===grant.cameraId&&c.eventId===event.id&&
    ts(c.capturedAt)===a&&ts(c.expiresAt)>now&&Number.isSafeInteger(c.byteSize)&&c.byteSize>0&&
    typeof c.sha256==="string"&&/^[a-f0-9]{64}$/i.test(c.sha256));
   if(signals.length!==1||clips.length!==1)continue;
   candidates.push({eventId:event.id,clipId:clips[0].id,deltaMs:a+Math.round(signals[0].offsetSeconds*1000)-at,sha256:clips[0].sha256!});
  }
  byReceipt.set(t.identity,candidates);
 }
 return snapshot.transactions.map(t=>{
  const at=ts(t.sourceTransactionAt);
  if(!inside(at,start,end))return {identity:t.identity,state:"outside_authorized_capture"};
  if(t.status!=="Sucesso")return {identity:t.identity,state:"not_payment"};
  const candidates=byReceipt.get(t.identity)??[];
  if((competingEvents.get(t.identity)??0)>1||candidates.length>1||candidates.some(c=>(receiptUsersByEvent.get(c.eventId)?.size??0)>1))return {identity:t.identity,state:"ambiguous"};
  if(candidates.length!==1)return {identity:t.identity,state:"unavailable"};
  return {identity:t.identity,state:"candidate",...candidates[0]};
 });
}

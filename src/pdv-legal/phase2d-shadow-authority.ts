import type {SupabaseClient} from "@supabase/supabase-js";
import {parseSaleGallery} from "./sale-display-gallery-policy";
import type {ShadowAuthority,ShadowProof,ShadowGrant,ShadowCompletion} from "./phase2d-shadow-transport";

// Deliberately disconnected: the route must wire the EXISTING
// authorizeLocalPdvClip and parseTemporalZone functions using a service-role
// client with bounded fetch timeouts. No alternate allow implementation.
type LocalClip={local_module_id:string;agent_id:string;camera_id:string;zone_id:string;branch_code:string;terminal_id:string;sale_id:string;provider:"syndata"};
export type ShadowCanonicalPolicy={
 authorizeLocalPdvClip:(admin:SupabaseClient,organizationId:string,clip:LocalClip)=>Promise<boolean>;
 parseTemporalZone:(profileId:string,zoneId:string,polygon:unknown)=>unknown;
};
const TABLE="phase2d_shadow_candidate_job",RPC="phase2d_shadow_candidate_transition";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const etag=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/;
const hash=/^[a-f0-9]{64}$/;
const asObj=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const epoch=(v:unknown)=>typeof v==="string"?Date.parse(v):NaN;
const isId=(v:unknown):v is string=>typeof v==="string"&&uuid.test(v);
const text=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256;
const decimal=(v:unknown):v is string=>typeof v==="string"&&/^[1-9][0-9]{0,9}$/.test(v);
const bytes=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=10000&&v<=16777216;

export function createPhase2dShadowAuthority(db:SupabaseClient,policy:ShadowCanonicalPolicy,clock:()=>number=Date.now):ShadowAuthority{
 function open(p:ShadowProof){
  const n=clock();return isId(p.jobId)&&isId(p.requestId)&&hash.test(p.workerFingerprint)&&Number.isSafeInteger(n)&&
   Number.isSafeInteger(p.requestDeadline)&&Number.isSafeInteger(p.windowDeadline)&&n<p.requestDeadline&&n<p.windowDeadline;
 }
 async function checkedSnapshot(p:ShadowProof,state:string){
  if(!open(p))return null;
  const row=await db.from(TABLE).select("id,clip_id,expected_snapshot,not_before,expires_at,state")
   .eq("id",p.jobId).eq("worker_fingerprint",p.workerFingerprint).eq("state",state).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
  if(row.error||!row.data||row.data.id!==p.jobId||row.data.state!==state||epoch(row.data.expires_at)!==p.windowDeadline||
   !(epoch(row.data.not_before)<=clock())||!open(p))return null;
  const raw=asObj(row.data.expected_snapshot);
  if(!raw||row.data.clip_id!==raw.clipId||raw.provider!=="syndata"||raw.partIndex!==0||raw.partCount!==1||
   !isId(raw.clipId)||!isId(raw.organizationId)||!isId(raw.cameraId)||!isId(raw.agentId)||!isId(raw.moduleId)||
   !isId(raw.anchorZoneId)||!isId(raw.anchorProfileId)||!isId(raw.effectiveZoneId)||!isId(raw.effectiveProfileId)||
   !isId(raw.analysisZoneId)||!isId(raw.analysisProfileId)||!decimal(raw.branchCode)||!decimal(raw.terminalId)||!text(raw.saleId)||
   typeof raw.sha256!=="string"||!hash.test(raw.sha256)||typeof raw.etag!=="string"||!etag.test(raw.etag)||!bytes(raw.byteSize)||!parseSaleGallery(raw.gallery,raw.sha256)||
   !(epoch(raw.sourceUntil)>clock())||!(epoch(raw.authorityUntil)>clock()))return null;
  // Validate the exact pinned geometries with the canonical parser, not a
  // polygon approximation or a different active profile.
  policy.parseTemporalZone(raw.anchorProfileId,raw.anchorZoneId,raw.anchorPolygon);
  policy.parseTemporalZone(raw.effectiveProfileId,raw.effectiveZoneId,raw.effectivePolygon);
  policy.parseTemporalZone(raw.analysisProfileId,raw.analysisZoneId,raw.analysisPolygon);
  if(await policy.authorizeLocalPdvClip(db,raw.organizationId,{
   local_module_id:raw.moduleId,agent_id:raw.agentId,camera_id:raw.cameraId,zone_id:raw.anchorZoneId,branch_code:raw.branchCode,terminal_id:raw.terminalId,sale_id:raw.saleId,provider:"syndata"
  })!==true||!open(p))return null;
  const requestedDurationSeconds=(epoch(raw.requestedEndAt)-epoch(raw.requestedStartAt))/1000;
  if(!(requestedDurationSeconds>=1&&requestedDurationSeconds<=180))return null;
  return {raw,requestedDurationSeconds,clipId:raw.clipId,organizationId:raw.organizationId,cameraId:raw.cameraId,sha256:raw.sha256,etag:raw.etag,byteSize:raw.byteSize,sourceUntil:epoch(raw.sourceUntil),authorityUntil:epoch(raw.authorityUntil)};
 }
 async function transition(action:string,p:ShadowProof,leaseId:string,snapshot:Record<string,unknown>,fields:{urlUntil?:number;manifest?:unknown;sha?:string;byteSize?:number}={}){
  if(!open(p)||!isId(leaseId))return null;
  const result=await db.rpc(RPC,{
   p_action:action,p_job:p.jobId,p_worker:p.workerFingerprint,p_request:p.requestId,p_lease:leaseId,
   p_request_deadline:new Date(p.requestDeadline).toISOString(),p_window_deadline:new Date(p.windowDeadline).toISOString(),
   p_snapshot:snapshot,p_url_until:fields.urlUntil===undefined?null:new Date(fields.urlUntil).toISOString(),
   p_manifest:fields.manifest??null,p_video_sha:fields.sha??null,p_byte_size:fields.byteSize??null,
  }).abortSignal(AbortSignal.timeout(3000));
  return result.error?null:asObj(result.data);
 }
 return {
  async claimAuthorized(p,leaseId){
   try{
    const s=await checkedSnapshot(p,"pending");if(!s)return null;
    const r=await transition("claim",p,leaseId,s.raw);
    if(!r||r.state!=="granted"||r.jobId!==p.jobId||r.leaseId!==leaseId||r.clipId!==s.clipId||
     r.organizationId!==s.organizationId||r.cameraId!==s.cameraId||r.sha256!==s.sha256||r.etag!==s.etag||r.byteSize!==s.byteSize||r.requestedDurationSeconds!==s.requestedDurationSeconds||
     epoch(r.sourceUntil)!==s.sourceUntil||epoch(r.authorityUntil)!==s.authorityUntil)return null;
    const leaseUntil=epoch(r.leaseUntil);
    if(!(leaseUntil>clock()&&leaseUntil<=Math.min(p.windowDeadline,s.sourceUntil,s.authorityUntil,clock()+5*60000)))return null;
    return {jobId:p.jobId,leaseId,clipId:s.clipId,organizationId:s.organizationId,cameraId:s.cameraId,sha256:s.sha256,etag:s.etag,byteSize:s.byteSize,requestedDurationSeconds:s.requestedDurationSeconds,leaseUntil,sourceUntil:s.sourceUntil,authorityUntil:s.authorityUntil};
   }catch{return null;}
  },
  async sealDelivery(p,g:ShadowGrant,urlUntil){
   try{
    const s=await checkedSnapshot(p,"granted");
    if(!s||g.jobId!==p.jobId||g.clipId!==s.clipId||g.organizationId!==s.organizationId||g.cameraId!==s.cameraId||
     g.sha256!==s.sha256||g.etag!==s.etag||g.byteSize!==s.byteSize||g.requestedDurationSeconds!==s.requestedDurationSeconds||g.sourceUntil!==s.sourceUntil||g.authorityUntil!==s.authorityUntil||
     !Number.isSafeInteger(urlUntil)||!(urlUntil>clock()&&urlUntil<=Math.min(clock()+60000,p.windowDeadline,g.leaseUntil,s.sourceUntil,s.authorityUntil)))return false;
    return (await transition("seal",p,g.leaseId,s.raw,{urlUntil}))?.state==="delivered";
   }catch{return false;}
  },
  async completeAuthorized(c:ShadowCompletion){
   try{
    const s=await checkedSnapshot(c,"delivered");
    if(!s||s.sha256!==c.videoSha256||s.byteSize!==c.byteSize||!parseSaleGallery(c.gallery,c.videoSha256))return false;
    return (await transition("complete",c,c.leaseId,s.raw,{manifest:c.gallery,sha:c.videoSha256,byteSize:c.byteSize}))?.state==="verified";
   }catch{return false;}
  },
 };
}

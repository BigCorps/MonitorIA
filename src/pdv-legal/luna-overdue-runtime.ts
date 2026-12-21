import {tryDecision} from "./decisions";
import "server-only";
import {createHash,randomUUID} from "node:crypto";
import {createAdminClient} from "../lib/supabase/admin";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import sharp from "sharp";
import {DREAMS_FOODS_ORG,overdueLunaEnabled,overdueCutoff,allPartsOverdue,isOverdue} from "./luna-overdue-policy";
import {loadIntegrationAssignmentGroups} from "./integration-assignment";
import {loadLocalCheckoutScopes,clipMatchesLocalCheckout} from "./local-checkout-scope";
import {parseTemporalZone,maskTemporalZoneImage} from "./temporal-zone";
import {readObject} from "./uploaded-clip-recovery";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {extractRecoveredVideoFrames} from "./recovered-video-frames";
import {readV4Receipt} from "./local-pdv-v4-receipt";
import {requiresContextualReview,finalizeV4Sale,contextualObservedCount,matchesPaidFiscalCount} from "./local-pdv-v4-policy";
import {analyzePdvTemporalSequence} from "../vision/pdv-temporal-provider";
import {countProbablePdvItems} from "./sale-visual-comparison";
import {estimateSimultaneouslyVisibleItems} from "./counter-visible-estimate";
import {reviewV4WithReceipt} from "./local-pdv-v4-contextual-review";
import {loadMultipartV4Manifest,runMultipartV4,type MultipartScope} from "./multipart-v4";
import {multipartEnabled,multipartSamplesCover,type MultipartClip} from "./multipart-v4-policy";

const org=DREAMS_FOODS_ORG;
type Clip=MultipartClip&{ready_at:string|null};
type Zone={polygon:number[][];zoneHash:string;profileId:string};
const columns="id,organization_id,camera_id,agent_id,zone_id,branch_code,terminal_id,sale_id,part_index,part_count,status,visual_submitted,local_module_id,expires_at,content_sha256,byte_size,actual_duration_seconds,requested_start_at,requested_end_at,ready_at";
type Frame={offsetMs:number;jpeg:string};
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const sameSource=(a:Clip,b:Clip)=>columns.split(",").every(k=>a[k as keyof Clip]===b[k as keyof Clip]);
async function prepare(db:SupabaseClient,c:Clip,zone:Zone,max=12):Promise<Frame[]>{
 const requested=Date.parse(c.requested_end_at)-Date.parse(c.requested_start_at);
 const video=await readObject(db,"pdv-sale-clips",org+"/"+c.camera_id+"/"+c.id+".mp4",100*1024*1024,"video/mp4");
 if(!video||video.length!==Number(c.byte_size)||sha(video)!==c.content_sha256)throw Error("source_changed");
 const checked=inspectPdvUploadedVideo(video,requested/1000);
 if(!checked||checked.contentSha256!==c.content_sha256||Math.abs(checked.actualDurationSeconds-Number(c.actual_duration_seconds))>1)throw Error("invalid_video");
 const scope=parseTemporalZone(zone.profileId,c.zone_id,zone.polygon.map(([x,y])=>({x,y})));
 const sampled=await extractRecoveredVideoFrames(video,checked.actualDurationSeconds,requested,12,undefined,[],false,true);
 const chosen=sampled.filter(f=>f.offsetMs>0&&f.offsetMs<requested).map(f=>({...f,offsetMs:Math.min(Math.round(checked.actualDurationSeconds*1000)-1,Math.round(f.offsetMs*checked.actualDurationSeconds*1000/requested))}));
 const indices=[...new Set(Array.from({length:Math.min(max,chosen.length)},(_,i)=>Math.round(i*(chosen.length-1)/Math.max(1,Math.min(max,chosen.length)-1))))];
 const result:Frame[]=[],hashes=new Set<string>();
 for(const i of indices){
  const f=chosen[i]!;
  const masked=await maskTemporalZoneImage(f.bytes,scope,undefined,128*1024,true,true);
  const jpg=await sharp(masked,{limitInputPixels:2000000}).resize({width:960,height:960,fit:"inside",withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
  if(jpg.length<100||jpg.length>135000||hashes.has(sha(jpg)))continue;
  hashes.add(sha(jpg));result.push({offsetMs:f.offsetMs,jpeg:jpg.toString("base64")});
 }
 if(!result.length)throw Error("no_frames");
 return result;
}
async function loadScope(db:SupabaseClient,agent:string,camera:string):Promise<MultipartScope|null>{
 const [a,link,cam]=await Promise.all([
  db.from("agents").select("site_id,platform,status").eq("id",agent).eq("organization_id",org).maybeSingle(),
  db.from("agent_cameras").select("camera_id").eq("agent_id",agent).eq("camera_id",camera).eq("enabled",true).maybeSingle(),
  db.from("cameras").select("site_id,pairing_status").eq("id",camera).eq("organization_id",org).maybeSingle()
 ]);
 if(a.error||link.error||cam.error||!a.data||!link.data||!cam.data||a.data.platform!=="linux"||a.data.status==="disabled"||a.data.site_id!==cam.data.site_id||cam.data.pairing_status!=="paired")return null;
 const groups=await loadIntegrationAssignmentGroups(db,org,[camera]);
 const scopes=await loadLocalCheckoutScopes(db,org,camera,cam.data.site_id,groups[camera]??[]);
 if(!scopes.length)return null;
 const zoneIds=[...new Set(scopes.flatMap(s=>s.zoneIds))];
 const zones=await db.from("camera_zones").select("id,polygon,camera_profile_id").eq("organization_id",org).in("id",zoneIds).eq("zone_type","service");
 if(zones.error||!zones.data)return null;
 const frozen=new Map<string,Zone>();
 for(const zone of zones.data){
  const parsed=z.array(z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)})).min(3).max(24).safeParse(zone.polygon);
  if(!parsed.success)continue;
  const polygon=parsed.data.map(p=>[p.x,p.y]);
  frozen.set(zone.id,{polygon,profileId:zone.camera_profile_id,zoneHash:sha(Buffer.from(JSON.stringify({profile:zone.camera_profile_id,polygon})))});
 }
 return scopes.every(s=>frozen.has(s.zoneIds[0]!))?{org,agent,camera,scopes,zones:frozen,enabled:true}:null;
}
const receiptScope=(c:Clip)=>({organizationId:org,branchCode:c.branch_code,terminalId:c.terminal_id,saleId:c.sale_id});
async function single(db:SupabaseClient,s:MultipartScope,c:Clip,zone:Zone){
 if(!isOverdue(c.ready_at)||!clipMatchesLocalCheckout(s.scopes,c))return "scope_changed";
 const receipt=await readV4Receipt(db,receiptScope(c));if(!receipt)return "no_receipt";
 const samples=await prepare(db,c,zone);
 if(samples.length<2||samples.reduce((n,f)=>n+Buffer.from(f.jpeg,"base64").length,0)>900000)return "frame_budget";
 // Exact same primary key used by the Qwen worker. Insert BEFORE any provider call.
 const fresh=await db.from("pdv_sale_clips").select(columns).eq("id",c.id).eq("organization_id",org).eq("agent_id",s.agent).eq("camera_id",s.camera).eq("status","ready").eq("visual_submitted",false).eq("part_count",1).eq("content_sha256",c.content_sha256!).eq("zone_id",c.zone_id).gt("expires_at",new Date().toISOString()).maybeSingle();
 const scope=await loadScope(db,s.agent,s.camera);
 if(fresh.error||!fresh.data||!scope||!clipMatchesLocalCheckout(scope.scopes,fresh.data)||scope.zones.get(c.zone_id)?.zoneHash!==zone.zoneHash||!isOverdue(fresh.data.ready_at)||!sameSource(fresh.data,c))return "source_changed";
 // Reuse a completed Qwen result only for the same immutable video and
 // zone. The original lease and unique paid permit fence the VM/cron race.
 const prior=await db.from("pdv_local_inference_results").select("agent_id,organization_id,engine_revision,status,report,lease_id,lease_until,video_sha256,zone_sha256").eq("clip_id",c.id).maybeSingle();
 if(prior.error)return "source_changed";
 let lease=randomUUID(),qwen:number|null=null,qwenLimited=true;
 const fallbackReport={engineRevision:"hybrid-v4",method:"pdv_local_qualification_v1",production:false,externalApiCalls:0,tracks:{status:"not_run",candidateCount:null,reason:"overdue_luna"},snapshots:{status:"not_run",candidateCount:null},reviewRouting:{needsComplement:true},qualityMode:"single_pass_pilot",routing:"luna_after_30_minutes"};
 if(prior.data){
  const r=prior.data;
  if(r.organization_id!==org||r.agent_id!==s.agent||r.engine_revision!=="hybrid-v4"||!["candidate","inconclusive"].includes(r.status)||r.video_sha256!==c.content_sha256||r.zone_sha256!==zone.zoneHash||!r.lease_id)return "already_claimed";
  if(r.report===null&&r.status==="inconclusive"&&Date.parse(r.lease_until)<=Date.now()){
   // The expired Qwen lease produced no report and no paid review exists.
   // Reuse its identity; CAS prevents replacing a result published meanwhile.
   const recovered=await db.from("pdv_local_inference_results").update({report:fallbackReport,updated_at:new Date().toISOString()})
    .eq("clip_id",c.id).eq("organization_id",org).eq("agent_id",s.agent).eq("engine_revision","hybrid-v4").eq("status","inconclusive")
    .eq("lease_id",r.lease_id).eq("video_sha256",c.content_sha256!).eq("zone_sha256",zone.zoneHash).is("report",null).lte("lease_until",new Date().toISOString()).select("clip_id").maybeSingle();
   if(recovered.error||!recovered.data)return "already_claimed";
  }else if(r.report?.reviewRouting?.needsComplement!==true)return "already_claimed";
  const local=r.report?.tracks;
  qwen=local?.status==="candidate"&&Number.isSafeInteger(local.candidateCount)?Number(local.candidateCount):null;
  qwenLimited=local?.countLimited!==false||!Array.isArray(local?.uncertainties)||local.uncertainties.length!==0;
  if(matchesPaidFiscalCount(receipt.fiscal,qwen))return "already_compatible";
  lease=r.lease_id;
 }else{
  const until=new Date(Date.now()+15*60000).toISOString();
  const report=fallbackReport;
  const claimed=await db.from("pdv_local_inference_results").insert({clip_id:c.id,agent_id:s.agent,organization_id:org,video_sha256:c.content_sha256,zone_sha256:zone.zoneHash,lease_id:lease,lease_until:until,status:"inconclusive",engine_revision:"hybrid-v4",report,updated_at:new Date().toISOString()}).select("clip_id").maybeSingle();
  if(claimed.error||!claimed.data)return "already_claimed";
 }
 const latestReceipt=await readV4Receipt(db,receiptScope(c));
 if(latestReceipt?.fiscal.revision!==receipt.fiscal.revision)return "source_changed";
 const permit=await db.rpc("reserve_pdv_local_luna",{p_agent:s.agent,p_org:org,p_clip:c.id,p_lease:lease,p_video:c.content_sha256,p_zone:zone.zoneHash});
 if(permit.error||!permit.data)return "permit_unavailable";
 const running=await db.from("pdv_local_luna_reviews").update({status:"running"}).eq("clip_id",c.id).eq("agent_id",s.agent).eq("organization_id",org).eq("permit_id",permit.data).eq("status","reserved").gt("expires_at",new Date().toISOString()).select("clip_id").maybeSingle();
 if(running.error||!running.data)return "permit_changed";
 let recordComparison:((saved:boolean)=>Promise<boolean>)|undefined;
 let diagnostic:Record<string,unknown>={status:"inconclusive",reason:"review_failed",routing:"luna_after_30_minutes"};
 try{
  const started=Date.parse(c.requested_start_at),duration=Math.round(Number(c.actual_duration_seconds)*1000);
  const frames=samples.map((f,i)=>({evidenceId:randomUUID(),sequence:i,offsetMs:f.offsetMs}));
  const images=samples.map((f,i)=>({evidenceId:frames[i]!.evidenceId,dataUrl:"data:image/jpeg;base64,"+f.jpeg}));
  const gap=Math.max(1,frames[0]!.offsetMs,duration-frames.at(-1)!.offsetMs,...frames.slice(1).map((f,i)=>f.offsetMs-frames[i]!.offsetMs));
  const coverage={sessionComplete:false,maximumGapMs:gap};
  const overdue=!["candidate","inconclusive"].includes(prior.data?.report?.tracks?.status);
  const decide=()=>tryDecision(db,{org,camera:s.camera,clip:c.id,hash:c.content_sha256!,flow:"overdue",prior:qwen,
   fiscal:receipt.fiscal,images,frames,duration,complete:duration>=Date.parse(c.requested_end_at)-started});
  let trial=overdue?null:await decide();
  if(trial&&!trial.active)throw Error("review_revoked");
  const review=trial?.accepted?null:await analyzePdvTemporalSequence({version:1,organizationId:org,cameraId:s.camera,sessionId:c.id,zoneId:c.zone_id,branchId:c.branch_code,terminalId:c.terminal_id,startedAt:new Date(started).toISOString(),endedAt:new Date(started+duration).toISOString(),clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage,frames},images,{timeoutMs:40000,maxOutputTokens:4096}).catch(()=>null);
  const observation=review?.result??null;
  const first=observation?countProbablePdvItems(observation,coverage):null;
  const snapshot=observation?estimateSimultaneouslyVisibleItems(observation,frames.map(f=>f.evidenceId)):null;
  const luna=first&&first.possibleItems>0?first.possibleItems:null;
  const needsContext=requiresContextualReview({fiscal:receipt.fiscal,qwen,qwenLimited,luna,lunaLimited:review?.status!=="completed"||first?.uncertainTracks!==0||!observation||observation.uncertainties.length>0,simultaneous:snapshot});
  // Without a Qwen pass the original temporal analysis remains mandatory.
  if(overdue&&needsContext)trial=await decide();
  if(trial&&!trial.active)throw Error("review_revoked");
  const confirmed=trial?.accepted??null;
  const contextualRequired=!confirmed&&needsContext;
  const contextual=contextualRequired?await reviewV4WithReceipt(images,receipt,"primary",s.scopes.some(x=>x.terminalId!==c.terminal_id)):null;
  const current=await readV4Receipt(db,receiptScope(c));
  const latest=await db.from("pdv_sale_clips").select(columns).eq("id",c.id).eq("organization_id",org).maybeSingle();
  const latestScope=await loadScope(db,s.agent,s.camera);
  const unchanged=!latest.error&&!!latest.data&&sameSource(latest.data,c)&&!!latestScope&&clipMatchesLocalCheckout(latestScope.scopes,latest.data)&&latestScope.zones.get(c.zone_id)?.zoneHash===zone.zoneHash;
  const final=finalizeV4Sale({fiscal:receipt.fiscal,independentCount:confirmed??(matchesPaidFiscalCount(receipt.fiscal,qwen)?qwen:matchesPaidFiscalCount(receipt.fiscal,luna)?luna:matchesPaidFiscalCount(receipt.fiscal,snapshot)?snapshot:luna),contextualRequired,contextualCount:contextual?.count??null,observedCount:contextualObservedCount(contextual?.observation,images.length)??luna??qwen,receiptUnchanged:current?.fiscal.revision===receipt.fiscal.revision,completeVideo:unchanged});
  const firstCost=review?.usage?.estimatedCostUsd??null,contextCost=contextual?.usage.estimatedCostUsd??null;
  if(trial)recordComparison=saved=>trial.compare(luna,contextual?.count??null,saved&&final?.state==="compatible"?final.found:null);
  diagnostic={...(confirmed?{decisionSnapshots:trial?.snapshots}:{}),status:final.state==="unverified"?"inconclusive":"completed",reason:null,routing:"luna_after_30_minutes",qwenCount:qwen,firstCount:luna,secondCount:contextual?.count??null,sameCallSnapshot:snapshot,independentObservation:observation,contextualRequired,contextualObservation:contextual?.observation??null,contextualScope:contextual?"primary":null,final,frameOffsets:frames,usage:{providerCalls:confirmed&&!overdue?0:1+(contextual?.usage.providerCalls??0),estimatedCostUsd:confirmed&&!overdue?0:firstCost===null||(contextual&&contextCost===null)?null:firstCost+(contextCost??0),independent:review?.usage??null,contextual:contextual?.usage??null},preliminary:final.state==="unverified"};
 }catch{/* One paid permit, never repeat after ambiguous provider transport. */}
 const saved=await db.from("pdv_local_luna_reviews").update({status:diagnostic.status==="completed"?"completed":"inconclusive",report:diagnostic}).eq("clip_id",c.id).eq("organization_id",org).eq("agent_id",s.agent).eq("permit_id",permit.data).eq("status","running").select("clip_id").maybeSingle();
 await recordComparison?.(!saved.error&&!!saved.data);
 return saved.error||!saved.data?"save_failed":String(diagnostic.status);
}
async function multipart(db:SupabaseClient,s:MultipartScope,id:string){
 const m=await loadMultipartV4Manifest(db,s,id);
 if(!m||!allPartsOverdue(m.rows))return "not_overdue";
 const rows=m.rows as Clip[],frames:{partIndex:number;offsetMs:number;jpeg:string}[]=[];
 for(const part of m.manifest){
  const c=rows.find(r=>r.id===part.clipId)!;
  const selected=await prepare(db,c,m.zone,Math.floor(12/m.manifest.length));
  for(const f of selected)frames.push({partIndex:part.partIndex,offsetMs:part.startMs+f.offsetMs,jpeg:f.jpeg});
 }
 if(!multipartSamplesCover(m.manifest,frames,12)||frames.reduce((n,f)=>n+Buffer.from(f.jpeg,"base64").length,0)>900000)return "frame_budget";
 const scope=await loadScope(db,s.agent,s.camera);if(!scope)return "scope_changed";
 const fresh=await loadMultipartV4Manifest(db,scope,id);
 if(!fresh||fresh.manifestSha256!==m.manifestSha256||fresh.zone.zoneHash!==m.zone.zoneHash||!allPartsOverdue(fresh.rows))return "source_changed";
 if(!await readV4Receipt(db,receiptScope(m.a)))return "no_receipt";
 const leaseId=randomUUID(),leaseUntil=new Date(Date.now()+20*60000).toISOString();
 const claimed=await db.from("pdv_v4_multipart_results").insert({anchor_id:id,organization_id:org,agent_id:s.agent,camera_id:s.camera,zone_id:m.a.zone_id,manifest:m.manifest,manifest_sha256:m.manifestSha256,zone_sha256:m.zone.zoneHash,lease_id:leaseId,lease_until:leaseUntil,status:"review_pending",qwen_report:{count:null,limited:true,allPartsSampled:false,samples:[],elapsedSeconds:0,routing:"luna_after_30_minutes"}}).select("anchor_id").maybeSingle();
 if(claimed.error||!claimed.data)return "already_claimed";
 // Same one-use review transition and consolidated policy as the VM path.
 const output=await runMultipartV4(db,scope,{action:"multipart-review",anchorId:id,leaseId,manifestSha256:m.manifestSha256,zoneSha256:m.zone.zoneHash,frames});
 return output.status===200?"completed":"review_failed";
}
export async function runOverdueLunaCycle(){
 if(!overdueLunaEnabled(org))return {status:"off"};
 const db=createAdminClient(),cutoff=overdueCutoff();
 const workers=await db.from("pdv_local_inference_workers").select("agent_id,camera_id,v4_started_at").eq("organization_id",org).eq("enabled",true).eq("v4_enabled",true).eq("luna_enabled",true).eq("luna_review_percent",100);
 if(workers.error||!workers.data)return {status:"unavailable"};
 type Job={at:number;scope:MultipartScope;clip?:Clip;anchor?:string};
 const jobs:Job[]=[];
 for(const w of workers.data){
  if(!w.v4_started_at)continue;
  const s=await loadScope(db,w.agent_id,w.camera_id);if(!s)continue;
  const singleCandidates=await db.rpc("pdv_overdue_single_candidates_v1",{p_org:org,p_agent:s.agent,p_camera:s.camera}).abortSignal(AbortSignal.timeout(5000));
  if(!singleCandidates.error&&singleCandidates.data?.length){
   const ids=singleCandidates.data.map((row:{clip_id:string})=>row.clip_id);
   const rows=await db.from("pdv_sale_clips").select(columns).eq("organization_id",org).eq("agent_id",s.agent).eq("camera_id",s.camera).eq("status","ready").eq("visual_submitted",false).is("local_module_id",null).eq("part_count",1).gte("ready_at",w.v4_started_at).lte("ready_at",cutoff).gt("expires_at",new Date().toISOString()).in("id",ids).order("ready_at").limit(8);
   if(!rows.error)for(const raw of rows.data??[]){
    const c=raw as Clip;
    if(clipMatchesLocalCheckout(s.scopes,c)&&s.zones.has(c.zone_id))jobs.push({at:Date.parse(c.ready_at!),scope:s,clip:c});
   }
  }
  if(multipartEnabled(org)){
   const candidates=await db.rpc("pdv_v4_multipart_candidates",{p_org:org,p_agent:s.agent,p_camera:s.camera,p_limit:60});
   if(!candidates.error)for(const row of candidates.data??[]){
    const m=await loadMultipartV4Manifest(db,s,row.anchor_id);
    if(m&&allPartsOverdue(m.rows))jobs.push({at:Math.max(...m.rows.map(r=>Date.parse(r.ready_at!))),scope:s,anchor:m.anchorId});
   }
  }
 }
 jobs.sort((a,b)=>a.at-b.at);
 // Two bounded sales per minute, oldest eligible first; independent durable claims prevent duplicate charges.
 const results:string[]=[];
 // A broken MP4 must not permanently starve all younger jobs. Try up to four
 // candidates in two bounded waves; at most two paid attempts per cycle.
 for(let i=0;i<Math.min(4,jobs.length)&&results.filter(x=>!["preparation_failed","frame_budget","source_changed","scope_changed","no_receipt","not_overdue","already_claimed","already_compatible"].includes(x)).length<2;i+=2){
  if(i>0&&results.some(x=>!["preparation_failed","frame_budget","source_changed","scope_changed","no_receipt","not_overdue","already_claimed","already_compatible"].includes(x)))break;
  results.push(...await Promise.all(jobs.slice(i,i+2).map(async job=>{
   try{return job.clip?await single(db,job.scope,job.clip,job.scope.zones.get(job.clip.zone_id)!):await multipart(db,job.scope,job.anchor!);}
   catch{return "preparation_failed";}
  })));
 }
 return {status:jobs.length?"processed":"idle",eligible:jobs.length,results};
}

import {tryDecision} from "./decisions";
import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {legacyContextConfigSchema,legacyContextReceipt,type LegacyContextConfig} from "./legacy-contextual-policy";
import {pdvModulePolicy} from "./module-policy";
import {legacyMultipartManifest,selectJointFrames,runJointReview,type LegacyPart} from "./legacy-multipart-policy";
import {pdvTemporalSequenceSchema,type PdvTemporalSequence} from "./temporal-sequence";
import {temporalVisualDigest} from "./temporal-session-executor";
import {parseStoredTemporalVisual} from "./temporal-storage";
import {authorizeLocalPdvClip} from "@/src/pdv/local-receipt-clip-queue";
import {authorizeTemporalIngestion} from "./temporal-ingestion";
import {resolveTemporalZone,sameTemporalZone,maskTemporalZoneImage} from "./temporal-zone";
import {loadContinuousCountingProfile,loadPdvMediaGeometry} from "./continuous-counting-profile";
import {normalizedAttention} from "./attended-context";
import {readObject} from "./uploaded-clip-recovery";
import {readManifestFrames} from "./verified-storage-frames";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {extractRecoveredVideoFrames} from "./recovered-video-frames";
import {recoveredSequence} from "./recovered-sale-evidence";
import {loadAdaptiveVideoBounds} from "./adaptive-video-profile";
import {selectContinuousCounterReviewIndices} from "./counter-review-selection";
import {mapTemporalFramesBounded} from "./temporal-bounded-frames";
import {analyzePdvTemporalSequence} from "../vision/pdv-temporal-provider";
import {countProbablePdvItems} from "./sale-visual-comparison";
import {estimateSimultaneouslyVisibleItems} from "./counter-visible-estimate";
import {reviewContinuousSaleCounter} from "./counter-review-runtime";
import {reviewV4WithReceipt} from "./local-pdv-v4-contextual-review";
import {contextualObservedCount} from "./local-pdv-v4-policy";

const hash=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
const now=()=>new Date().toISOString();
const uuid=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/);
const jobSchema=z.object({key:z.string(),permit:z.string().regex(/^\d+$/),saleId:z.string().regex(/^\d+$/),terminalId:z.string().regex(/^\d+$/),branchCode:z.string().regex(/^\d+$/),revision:z.number().int().positive(),clips:z.array(z.object({id:uuid,hash:digest,part:z.number().int().min(0).max(7),zoneId:uuid,analysisZoneId:uuid})).min(2).max(8)});
const frameSchema=z.array(z.object({evidenceId:uuid,sha256:digest,storagePath:z.string().max(250),byteSize:z.number().int().min(8).max(262144)}).strict()).min(2).max(64);
type Job=z.infer<typeof jobSchema>;
const select="id,organization_id,camera_id,agent_id,zone_id,analysis_zone_id,branch_code,terminal_id,sale_id,local_module_id,part_index,part_count,status,visual_submitted,expires_at,content_sha256,byte_size,actual_duration_seconds,requested_start_at,requested_end_at";
async function readReceipt(db:SupabaseClient,config:LegacyContextConfig,job:Job){
 const r=await db.from("agent_pdv_receipts").select("receipt,revision").eq("module_id",config.moduleId).eq("sale_id",job.saleId).eq("terminal_id",job.terminalId).abortSignal(AbortSignal.timeout(12000)).maybeSingle();
 return !r.error&&r.data?.revision===job.revision?legacyContextReceipt(r.data.receipt,job,hash(JSON.stringify(r.data.receipt))):null;
}
async function readRows(db:SupabaseClient,org:string,c:LegacyContextConfig,j:Job){
 const r=await db.from("pdv_sale_clips").select(select).eq("organization_id",org).eq("local_module_id",c.moduleId).eq("sale_id",j.saleId).eq("terminal_id",j.terminalId).order("part_index").limit(9).abortSignal(AbortSignal.timeout(12000));
 if(r.error||!r.data)throw Error("joint_manifest_unavailable");
 const rows=r.data as LegacyPart[],manifest=legacyMultipartManifest(rows,c.moduleId);
 if(!manifest||rows.length!==j.clips.length||rows.some((row,i)=>row.camera_id!==c.cameraId||row.branch_code!==j.branchCode||row.id!==j.clips[i]!.id||row.content_sha256!==j.clips[i]!.hash||row.zone_id!==j.clips[i]!.zoneId||row.analysis_zone_id!==j.clips[i]!.analysisZoneId||row.part_index!==j.clips[i]!.part))throw Error("joint_manifest_changed");
 return {rows,manifest};
}
async function source(db:SupabaseClient,row:LegacyPart){
 if(!row.organization_id||!row.local_module_id||!await authorizeLocalPdvClip(db,row.organization_id,{...row,local_module_id:row.local_module_id}))throw Error("joint_denied");
 const t=await db.from("pdv_temporal_sessions").select("sequence,frames,digest,visual,state,expires_at").eq("organization_id",row.organization_id!).eq("camera_id",row.camera_id).eq("session_id",row.id).gt("expires_at",now()).abortSignal(AbortSignal.timeout(12000)).maybeSingle();
 if(t.error)throw Error("joint_session_unavailable");
 const scores=new Map<string,number>();
 let seq:PdvTemporalSequence|undefined,raw:{evidenceId:string;offsetMs:number;sha256:string;score:number;bytes:Buffer}[]|undefined,expected:unknown;
 if(t.data){
  seq=pdvTemporalSequenceSchema.parse(t.data.sequence);
  if(temporalVisualDigest(seq)!==t.data.digest)throw Error("joint_session_digest");
  if(t.data.visual){const v=parseStoredTemporalVisual(t.data.visual);if(v.digest!==t.data.digest||temporalVisualDigest(v.sequence)!==t.data.digest)throw Error("joint_visual_digest");expected=v.zoneContext;const obs=v.analysis.result;for(const f of obs?.possibleProductSnapshots??[])scores.set(f.evidenceId,10+f.possibleItems);for(const f of obs?.counterSnapshots??[])scores.set(f.evidenceId,Math.max(scores.get(f.evidenceId)??0,10+f.visibleItems));for(const tr of obs?.tracks??[])for(const movement of tr.movements)for(const id of movement.evidenceIds)scores.set(id,(scores.get(id)??0)+1); }
  if(!await authorizeTemporalIngestion(db,seq))throw Error("joint_denied");
  if(seq.organizationId!==row.organization_id||seq.cameraId!==row.camera_id||seq.sessionId!==row.id||seq.zoneId!==row.zone_id||seq.localReceipt?.moduleId!==row.local_module_id||seq.localReceipt?.saleId!==row.sale_id)throw Error("joint_session_scope");
  const frames=frameSchema.parse(t.data.frames);
  if(frames.length!==seq.frames.length||frames.reduce((n,f)=>n+f.byteSize,0)>2500*1024||frames.some((f,i)=>f.evidenceId!==seq!.frames[i]!.evidenceId||f.storagePath!==row.organization_id+"/"+row.id+"/"+f.evidenceId+"/"+f.sha256+".jpg"))throw Error("joint_frame_manifest");
  const candidates=frames.map((f,i)=>({...f,offsetMs:seq!.frames[i]!.offsetMs,score:scores.get(f.evidenceId)??0}));
  const chosen=selectContinuousCounterReviewIndices(candidates,Math.min(24,frames.length)).map(i=>candidates[i]!);
  try{raw=await readManifestFrames(db,chosen);}
  catch(error){
   // Do not bypass a digest or authorization failure. Only missing/transport
   // evidence can be reconstructed from the separately verified original MP4.
   const code=error instanceof Error?error.message:"";
   if(code==="joint_frame_digest"||code==="joint_frame_scope")throw error;
   console.warn("legacy_multipart_frame_recovery");
  }
 }
 if(!raw){
  const duration=Date.parse(row.requested_end_at)-Date.parse(row.requested_start_at);
  const video=await readObject(db,"pdv-sale-clips",row.organization_id+"/"+row.camera_id+"/"+row.id+".mp4",100*1024*1024,"video/mp4");
  if(!video||video.length!==Number(row.byte_size))throw Error("joint_video_unavailable");
  const verified=inspectPdvUploadedVideo(video,duration/1000);
  if(!verified||verified.contentSha256!==row.content_sha256)throw Error("joint_video_digest");
  const localReceipt={provider:"syndata" as const,moduleId:row.local_module_id!,saleId:row.sale_id};
  const bounds=await loadAdaptiveVideoBounds(db,{organizationId:row.organization_id!,cameraId:row.camera_id,sessionId:row.id,zoneId:row.zone_id,branchId:row.branch_code,terminalId:row.terminal_id,startedAt:row.requested_start_at,endedAt:row.requested_end_at,localReceipt});
  const frames=(await extractRecoveredVideoFrames(video,verified.actualDurationSeconds,Math.round(duration),32,bounds??undefined,[],false,true)).filter(f=>f.offsetMs>0&&f.offsetMs<duration);
  seq=recoveredSequence({...row,organization_id:row.organization_id!},frames);
  raw=frames.map((f,i)=>({...f,evidenceId:seq!.frames[i]!.evidenceId,sha256:hash(f.bytes),score:0}));
 }
 if(!seq||!raw||seq.organizationId!==row.organization_id||seq.cameraId!==row.camera_id||seq.sessionId!==row.id||seq.zoneId!==row.zone_id||seq.localReceipt?.moduleId!==row.local_module_id||seq.localReceipt?.saleId!==row.sale_id||seq.branchId!==row.branch_code||seq.terminalId!==row.terminal_id||Date.parse(seq.startedAt)!==Date.parse(row.requested_start_at)||Date.parse(seq.endedAt)!==Date.parse(row.requested_end_at)||!await authorizeTemporalIngestion(db,seq)||!await loadContinuousCountingProfile(db,seq))throw Error("joint_scope");
 const zone=await resolveTemporalZone(db,seq,expected?{expectedContext:expected}:{});
 if(!zone||zone.additionalPolygons?.length||(expected&&!sameTemporalZone(expected,zone.context)))throw Error("joint_zone");
 return {row,seq,zone,raw,geometry:await loadPdvMediaGeometry(db,seq)};
}
async function runOne(db:SupabaseClient,org:string,config:LegacyContextConfig){
 const claim=await db.rpc("claim_legacy_pdv_multipart_v1",{p_org:org,p_module:config.moduleId,p_camera:config.cameraId,p_from:config.effectiveFrom}).abortSignal(AbortSignal.timeout(15000));
 if(claim.error){console.warn("legacy_multipart_claim_unavailable");return "unavailable";}
 if(!claim.data)return "idle";
 const parsedJob=jobSchema.safeParse(claim.data);if(!parsedJob.success){console.warn("legacy_multipart_claim_invalid");return "unavailable";}
 const job=parsedJob.data;
 let recordPublication:((count:number)=>Promise<boolean>)|undefined;
 let outcome:Awaited<ReturnType<typeof runJointReview>>|null=null,reason="joint_source_unavailable",evidence:unknown=[],providerAttempts=0,phase="receipt";
 const started=performance.now();
 try{
  const receipt=await readReceipt(db,config,job);if(!receipt)throw Error("joint_receipt");
  phase="manifest";const {rows,manifest}=await readRows(db,org,config,job);
  phase="source";const sources=await mapTemporalFramesBounded(rows,2,AbortSignal.timeout(100000),async row=>source(db,row));
  if(sources.some(s=>!sameTemporalZone(s.zone.context,sources[0]!.zone.context)))throw Error("joint_zone_changed");
  const all=sources.flatMap((s,i)=>s.raw.filter(f=>f.offsetMs<manifest.manifest[i]!.endMs-manifest.manifest[i]!.startMs&&f.offsetMs<=manifest.manifest[i]!.durationMs).map(f=>({...f,source:s,partIndex:i,offsetMs:manifest.manifest[i]!.startMs+f.offsetMs})));
  // A single budget, not a separate model call per file.
  const selected=selectJointFrames(all,manifest.manifest,48);
  const prepare=async<T extends typeof all[number]>(frames:readonly T[],attended:boolean)=>mapTemporalFramesBounded(frames,4,AbortSignal.timeout(25000),async(f,_i,signal)=>{
   const masked=await maskTemporalZoneImage(f.bytes,f.source.zone,signal,96*1024,true,true,f.source.geometry,attended&&!!f.source.zone.attendedPolygon);
   return {partIndex:f.partIndex,offsetMs:f.offsetMs,evidenceId:f.evidenceId,sha256:hash(masked),sourceSha256:f.sha256,score:f.score,dataUrl:"data:image/png;base64,"+masked.toString("base64")};
  });
  phase="mask";const images=await prepare(selected,true);
  const provenance=(set:typeof images)=>set.map(({dataUrl,...f})=>f);
  const stageEvidence:{first:ReturnType<typeof provenance>;second?:ReturnType<typeof provenance>;third?:ReturnType<typeof provenance>}={first:provenance(images)};
  evidence=stageEvidence;
  const authorize=async()=>{
   const a=await db.from("billing_accounts").select("metadata").eq("organization_id",org).abortSignal(AbortSignal.timeout(12000)).maybeSingle();
   const gate=legacyContextConfigSchema.safeParse(pdvModulePolicy(a.data?.metadata,config.moduleId,config.cameraId)?.pdvLegacyMultipartReview);
   if(a.error||!gate.success||JSON.stringify(gate.data)!==JSON.stringify(config))return false;
   // Re-read the same database admission used by the claim (live cutover,
   // selected historical results, exact receipt revision and source manifest).
   const scope=await db.rpc("pdv_legacy_multipart_source_v1",{p_org:org,p_module:config.moduleId,p_terminal:job.terminalId,p_sale:job.saleId}).abortSignal(AbortSignal.timeout(10000));
   const current=jobSchema.omit({permit:true}).safeParse(scope.data);
   if(scope.error||!current.success||current.data.key!==job.key||current.data.revision!==job.revision||current.data.branchCode!==job.branchCode||JSON.stringify(current.data.clips)!==JSON.stringify(job.clips))return false;
   if((await readReceipt(db,config,job))?.fiscal.revision!==receipt.fiscal.revision)return false;
   const fresh=await readRows(db,org,config,job);
   if(fresh.manifest.manifestSha256!==manifest.manifestSha256)return false;
   return (await Promise.all(sources.map(async s=>await authorizeTemporalIngestion(db,s.seq)&&sameTemporalZone((await resolveTemporalZone(db,s.seq,{expectedContext:s.zone.context}))?.context,s.zone.context)))).every(Boolean);
  };
  const frames=images.map((f,i)=>({evidenceId:f.evidenceId,offsetMs:f.offsetMs,sequence:i}));
  const duration=Date.parse(manifest.endedAt)-Date.parse(manifest.startedAt);
  const coverage={sessionComplete:false,maximumGapMs:Math.max(1,frames[0]!.offsetMs,duration-frames.at(-1)!.offsetMs,...frames.slice(1).map((f,i)=>f.offsetMs-frames[i]!.offsetMs))};
  // Synthetic sequence is only passed to the vision provider; each original
  // part has its own authorization and original immutable evidence.
  const sequence=pdvTemporalSequenceSchema.parse({...sources[0]!.seq,startedAt:manifest.startedAt,endedAt:manifest.endedAt,coverage,frames});
  phase="review";outcome=await runJointReview(receipt.fiscal,{
   authorize,
   first:async()=>{
    providerAttempts++;const v=await analyzePdvTemporalSequence(sequence,images,{timeoutMs:40000,maxOutputTokens:4096,continuousPassage:true,multipartPartStarts:manifest.manifest.map(p=>p.startMs),attendedAttention:sources[0]!.zone.attendedPolygon?normalizedAttention(sources[0]!.zone.polygon,sources[0]!.zone.attendedPolygon):undefined});
    const count=v.result?countProbablePdvItems(v.result,coverage):null;
    const simultaneous=v.result?estimateSimultaneouslyVisibleItems(v.result,frames.map(f=>f.evidenceId)):null;
    return {count:count&&count.possibleItems>0?count.possibleItems:null,observed:simultaneous,observation:v.result,usage:v.usage};
   },
   second:async()=>{const second=await prepare(selectJointFrames(selected,manifest.manifest,32),false);stageEvidence.second=provenance(second);
    const trial=await tryDecision(db,{org,camera:config.cameraId,clip:manifest.anchorId,hash:manifest.manifest[0]!.sha256,
     flow:"joint",prior:null,fiscal:receipt.fiscal,images:second,frames:second,duration,
     complete:manifest.manifest.every(p=>p.durationMs>=p.endMs-p.startMs&&second.filter(f=>f.partIndex===p.partIndex).length>=2)});
    if(trial&&(!trial.active||!await authorize()))throw Error("joint_source_changed");
    if(trial?.accepted){
     recordPublication=count=>trial.compare(null,null,count);
     return {count:trial.accepted,observation:trial.snapshots,usage:{providerCalls:0,status:"not_called",source:"decisions_v1"}};
    }
    providerAttempts++;
    const result=await reviewContinuousSaleCounter(second);
    await trial?.compare(result.count);
    return result;
   },
   third:async()=>{
    const contextual=selectJointFrames(images,manifest.manifest,24,true);
    stageEvidence.third=provenance(contextual);
    providerAttempts++;const r=await reviewV4WithReceipt(contextual,receipt,"attended_legacy",false,true);
    return {count:r.count,observed:contextualObservedCount(r.observation,contextual.length,24),observation:z.object({visibility:z.string(),uncertainty:z.string(),zeroObserved:z.boolean(),zeroEvidenceFrames:z.array(z.number()),distinctGroups:z.array(z.object({quantity:z.number(),frameNumbers:z.array(z.number())}))}).safeParse(r.observation).data??null,usage:r.usage};
   }
  });
  reason="completed";
 }catch(error){const code=error instanceof Error&&/^joint_[a-z_]{1,60}$/.test(error.message)?error.message:"joint_source_unavailable";reason=code;console.warn("legacy_multipart_unavailable",phase,code);}
 const metadata={permit:job.permit,revision:job.revision,clips:job.clips,outcome,reason,evidence,providerAttempts,phase,elapsedMs:Math.round(performance.now()-started)};
 // Idempotent result persistence: retry only the database write, never the AI.
 for(let attempt=0;attempt<2;attempt++){
  const saved=await db.rpc("finish_legacy_pdv_multipart_v1",{p_org:org,p_permit:job.permit,p_metadata:metadata}).abortSignal(AbortSignal.timeout(12000));
  if(!saved.error&&saved.data===true){
   if(recordPublication&&outcome?.stage===2&&outcome.final.state==="compatible"&&outcome.final.found!==null){
    // The idempotent finish also acknowledges a previously saved result for this permit.
    const published=await db.from("audit_logs").select("id").eq("organization_id",org).eq("entity_type","pdv_sale")
     .eq("entity_id",job.key).eq("action","pdv_legacy_multipart_result_v1").is("actor_user_id",null)
     .contains("metadata",{permit:job.permit,revision:job.revision,reason:"completed",outcome:{stage:2,
      final:{state:"compatible",found:outcome.final.found,fiscal:{revision:outcome.final.fiscal.revision}}}})
     .eq("metadata->outcome->reports->1->usage->>source","decisions_v1")
     .abortSignal(AbortSignal.timeout(1200)).maybeSingle().then(r=>!r.error&&!!r.data,()=>false);
    if(published)await recordPublication(outcome.final.found);
   }
   return reason;
  }
  if(!saved.error)break;
 }
 console.warn("legacy_multipart_result_unavailable");
 return "unavailable";
}
export async function runLegacyMultipartCycle(){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true"||process.env.PDV_TEMPORAL_API_ENABLED!=="true"||process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!process.env.OPENAI_API_KEY?.trim())return {status:"off"};
 const db=createAdminClient();
 const accounts=await db.rpc("pdv_scoped_review_candidates",{p_kind:"pdvLegacyMultipartReview",p_limit:10}).abortSignal(AbortSignal.timeout(5000));
 if(accounts.error)return {status:"unavailable"};
 for(const a of accounts.data??[]){const config=legacyContextConfigSchema.safeParse(a.profile);if(!config.success||config.data.moduleId!==a.module_id||config.data.cameraId!==a.camera_id)continue;const status=await runOne(db,a.organization_id,config.data);if(status!=="idle")return {status};}
 return {status:"idle"};
}

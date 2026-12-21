import {tryDecision} from "./decisions";
import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {legacyContextConfigSchema,legacyContextJobSchema,legacyContextReceipt,legacyContextFrameBudgets,type LegacyContextConfig,type LegacyContextJob} from "./legacy-contextual-policy";
import {pdvModulePolicy} from "./module-policy";
import {pdvTemporalSequenceSchema,type PdvTemporalSequence} from "./temporal-sequence";
import {temporalVisualDigest} from "./temporal-session-executor";
import {parseStoredTemporalVisual} from "./temporal-storage";
import {authorizeTemporalIngestion} from "./temporal-ingestion";
import {loadContinuousCountingProfile,loadPdvMediaGeometry} from "./continuous-counting-profile";
import {resolveTemporalZone,sameTemporalZone,maskTemporalZoneImage} from "./temporal-zone";
import {readManifestFrames} from "./verified-storage-frames";
import {selectLegacyContextIndices} from "./counter-review-selection";
import {mapTemporalFramesBounded} from "./temporal-bounded-frames";
import {reviewV4WithReceipt} from "./local-pdv-v4-contextual-review";
import {contextualObservedCount} from "./local-pdv-v4-policy";
import {loadSequentialVisualResolution} from "./sequential-visual-review";

const hash=(bytes:Buffer|string)=>createHash("sha256").update(bytes).digest("hex");
const manifestSchema=z.array(z.object({evidenceId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),storagePath:z.string().max(250),byteSize:z.number().int().min(8).max(262144)}).strict()).min(2).max(64);
const now=()=>new Date().toISOString();
async function readReceipt(db:SupabaseClient,config:LegacyContextConfig,job:LegacyContextJob){
 const row=await db.from("agent_pdv_receipts").select("receipt,revision").eq("module_id",config.moduleId).eq("sale_id",job.saleId).eq("terminal_id",job.terminalId).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
 if(row.error||!row.data||row.data.revision!==job.revision)return null;
 return legacyContextReceipt(row.data.receipt,job,hash(JSON.stringify(row.data.receipt)));
}
async function stillEnabled(db:SupabaseClient,org:string,config:LegacyContextConfig){
 const row=await db.from("billing_accounts").select("metadata").eq("organization_id",org).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
 const found=legacyContextConfigSchema.safeParse(pdvModulePolicy(row.data?.metadata,config.moduleId,config.cameraId)?.pdvLegacyContextualReview);
 return !row.error&&found.success&&found.data.moduleId===config.moduleId&&found.data.cameraId===config.cameraId&&found.data.effectiveFrom===config.effectiveFrom;
}
/** One independent, irreversible paid permit per receipt. This pilot records
 * diagnostics only; it never rewrites either existing count or final verdict.
 * All original source hashes, scope and citations are checked before sending
 * masked evidence to the already approved contextual provider. */
async function runOne(db:SupabaseClient,org:string,config:LegacyContextConfig){
 const claim=await db.rpc("claim_legacy_pdv_contextual_review_v1",{p_org:org,p_module:config.moduleId,p_camera:config.cameraId,p_from:config.effectiveFrom}).abortSignal(AbortSignal.timeout(15000));
 if(claim.error)return "unavailable";
 if(!claim.data)return "idle";
 const parsed=legacyContextJobSchema.safeParse(claim.data);if(!parsed.success)return "unavailable";
 const job=parsed.data;
 let usage:unknown={providerCalls:0,status:"not_called"},observation:unknown=null,count:number|null=null,observed:number|null=null,reason:string|null="source_unavailable";
 let evidence:readonly {clipId:string;evidenceId:string;sourceSha256:string;maskedSha256:string;offsetMs:number}[]=[];
 try{
  const receipt=await readReceipt(db,config,job);if(!receipt)throw Error("receipt_invalid");
  const sources=await Promise.all(job.clips.map(async clip=>{
   const [t,c]=await Promise.all([
    db.from("pdv_temporal_sessions").select("sequence,frames,digest,visual,state,expires_at").eq("organization_id",org).eq("session_id",clip.id).eq("camera_id",config.cameraId).eq("state","done").gt("expires_at",now()).abortSignal(AbortSignal.timeout(4000)).maybeSingle(),
    db.from("pdv_sale_clips").select("content_sha256,analysis_state,zone_id,part_index,part_count").eq("organization_id",org).eq("id",clip.id).eq("local_module_id",config.moduleId).eq("camera_id",config.cameraId).eq("sale_id",job.saleId).eq("branch_code",job.branchCode).eq("terminal_id",job.terminalId).eq("status","ready").gt("expires_at",now()).abortSignal(AbortSignal.timeout(4000)).maybeSingle()
   ]);
   if(t.error||c.error||!t.data||!c.data||t.data.digest!==clip.digest||c.data.content_sha256!==clip.hash||c.data.zone_id!==clip.zoneId||c.data.part_index!==clip.part||c.data.part_count!==job.clips.length||c.data.analysis_state!=="analyzed")throw Error("scope");
   const seq=pdvTemporalSequenceSchema.parse(t.data.sequence),visual=parseStoredTemporalVisual(t.data.visual),frames=manifestSchema.parse(t.data.frames);
   if(seq.organizationId!==org||seq.cameraId!==config.cameraId||seq.sessionId!==clip.id||seq.localReceipt?.moduleId!==config.moduleId||seq.localReceipt?.saleId!==job.saleId||seq.zoneId!==clip.zoneId||seq.branchId!==job.branchCode||seq.terminalId!==job.terminalId||visual.digest!==clip.digest||temporalVisualDigest(seq)!==clip.digest||temporalVisualDigest(visual.sequence)!==clip.digest)throw Error("scope");
   if(!await authorizeTemporalIngestion(db,seq)||!await loadContinuousCountingProfile(db,seq))throw Error("authorization");
   const zone=await resolveTemporalZone(db,seq,{expectedContext:visual.zoneContext});
   if(!zone||!sameTemporalZone(zone.context,visual.zoneContext)||zone.additionalPolygons?.length)throw Error("zone");
   if(frames.length!==seq.frames.length||frames.reduce((n,f)=>n+f.byteSize,0)>2500*1024||frames.some((f,i)=>f.evidenceId!==seq.frames[i]?.evidenceId||f.storagePath!==org+"/"+clip.id+"/"+f.evidenceId+"/"+f.sha256+".jpg"))throw Error("manifest");
   const obs=visual.analysis.result;
   const scores=new Map<string,number>();
   for(const snap of obs?.possibleProductSnapshots??[])scores.set(snap.evidenceId,10+snap.possibleItems);
   for(const snap of obs?.counterSnapshots??[])scores.set(snap.evidenceId,Math.max(scores.get(snap.evidenceId)??0,10+snap.visibleItems));
   for(const tr of obs?.tracks??[])for(const move of tr.movements)for(const id of move.evidenceIds)scores.set(id,(scores.get(id)??0)+1);
   const samples=frames.map((f,i)=>({...f,offsetMs:seq.frames[i]!.offsetMs,score:scores.get(f.evidenceId)??0}));
   return {clip,seq,zone,geometry:await loadPdvMediaGeometry(db,seq),samples};
  }));
  // A complete receipt may have several clips; preserve order and refuse a
  // discontinuous/mismatched zone. Each part contributes to a single request.
  if(sources.some((s,i)=>i>0&&(Math.abs(Date.parse(s.seq.startedAt)-Date.parse(sources[i-1]!.seq.endedAt))>1000||!sameTemporalZone(s.zone.context,sources[0]!.zone.context))))throw Error("parts");
  const budgets=legacyContextFrameBudgets(sources.length).map(n=>n*2);
  const selected=sources.flatMap((source,i)=>selectLegacyContextIndices(source.samples,budgets[i]!).map(j=>({source,frame:source.samples[j]!})));
  const downloaded=await readManifestFrames(db,selected.map(x=>({...x.frame,source:x.source})));
  const prepared=await mapTemporalFramesBounded(downloaded,4,AbortSignal.timeout(25000),async(frame,_i,signal)=>{
   const source=frame.source;
   const masked=await maskTemporalZoneImage(frame.bytes,source.zone,signal,192*1024,true,true,source.geometry,Boolean(source.zone.attendedPolygon));
   return {clipId:source.clip.id,evidenceId:frame.evidenceId,sourceSha256:frame.sha256,maskedSha256:hash(masked),offsetMs:frame.offsetMs,dataUrl:"data:image/png;base64,"+masked.toString("base64")};
  });
  const hashes=new Set<string>();
  const images=prepared.filter(f=>{if(hashes.has(f.maskedSha256))return false;hashes.add(f.maskedSha256);return true;});
  if(images.length<2||images.length>24||sources.some(s=>images.filter(i=>i.clipId===s.clip.id).length<2))throw Error("insufficient_frames");
  evidence=images.map(({dataUrl,...ref})=>ref);
  const authorized=async()=>await stillEnabled(db,org,config)&&
    (await Promise.all(sources.map(async s=>{
      if(!await authorizeTemporalIngestion(db,s.seq)||!await loadContinuousCountingProfile(db,s.seq))return false;
      const zone=await resolveTemporalZone(db,s.seq,{expectedContext:s.zone.context});
      const clip=await db.from("pdv_sale_clips").select("content_sha256").eq("organization_id",org).eq("id",s.clip.id).eq("status","ready").gt("expires_at",now()).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
      return !clip.error&&clip.data?.content_sha256===s.clip.hash&&sameTemporalZone(zone?.context,s.zone.context);
    }))).every(Boolean);
  if(!await authorized()||(await readReceipt(db,config,job))?.fiscal.revision!==receipt.fiscal.revision)throw Error("changed");
  const decision=await loadSequentialVisualResolution(db,org,config.moduleId,job.terminalId,job.saleId);
  if(decision?.matched){reason="quantity_already_matched";throw Error(reason);}
  // Contextual JSON and citations remain mandatory. A prior counter reservation
  // for this sale prevents a second Decisions request.
  const first=sources[0]!,start=Date.parse(first.seq.startedAt);
  const trial=decision?await tryDecision(db,{org,camera:config.cameraId,clip:first.clip.id,hash:first.clip.hash,flow:"context",
   prior:decision.possibleItems,fiscal:receipt.fiscal,images,complete:false,duration:Date.parse(sources.at(-1)!.seq.endedAt)-start,
   frames:images.map(f=>({offsetMs:f.offsetMs+Date.parse(sources.find(s=>s.clip.id===f.clipId)!.seq.startedAt)-start}))}):null;
  if(trial&&(!trial.active||!await authorized()||(await readReceipt(db,config,job))?.fiscal.revision!==receipt.fiscal.revision))throw Error("changed");
  const result=await reviewV4WithReceipt(images,receipt,"attended_legacy");
  await trial?.compare(null,result.count);
  usage=result.usage;
  if(!await authorized()||(await readReceipt(db,config,job))?.fiscal.revision!==receipt.fiscal.revision){reason="scope_or_receipt_changed";}
  else{count=result.count;observation=result.observation;observed=contextualObservedCount(result.observation,images.length,24);reason=result.reason;}
 }catch{/* No retry or fabricated count; a lost permit remains consumed. */}
 // The audit result is diagnostic and contains no fiscal names or raw frames.
 // Model group descriptions are deliberately not persisted here, only counts,
 // uncertainty and frame citations needed to audit the proposed quantity.
 const checked=z.object({visibility:z.string(),uncertainty:z.string(),zeroObserved:z.boolean(),zeroEvidenceFrames:z.array(z.number()),distinctGroups:z.array(z.object({quantity:z.number(),frameNumbers:z.array(z.number())}))}).safeParse(observation);
 const saved=await db.from("audit_logs").insert({organization_id:org,actor_user_id:null,action:"pdv_legacy_contextual_result_v1",entity_type:"pdv_sale",entity_id:job.key,metadata:{permit:job.permit,revision:job.revision,clips:job.clips,evidence,count,observed,observation:checked.success?checked.data:null,reason,usage,mode:"diagnostic"}}).abortSignal(AbortSignal.timeout(12000));
 return saved.error?"unavailable":count===null?"inconclusive":"done";
}
export async function runLegacyContextualCycle(){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true"||process.env.PDV_TEMPORAL_API_ENABLED!=="true"||process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||!process.env.OPENAI_API_KEY?.trim())return {status:"off"};
 const db=createAdminClient();
 const accounts=await db.rpc("pdv_scoped_review_candidates",{p_kind:"pdvLegacyContextualReview",p_limit:10}).abortSignal(AbortSignal.timeout(5000));
 if(accounts.error)return {status:"unavailable"};
 for(const a of accounts.data??[]){
  const config=legacyContextConfigSchema.safeParse(a.profile);
  if(!config.success||config.data.moduleId!==a.module_id||config.data.cameraId!==a.camera_id)continue;
  const status=await runOne(db,a.organization_id,config.data);
  if(status!=="idle")return {status};
 }
 return {status:"idle"};
}

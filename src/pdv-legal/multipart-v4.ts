import {tryDecision} from "./decisions";
import "server-only";
import {createHash,randomUUID} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import {multipartEnabled,multipartManifest,multipartSamplesCover,type MultipartClip} from "./multipart-v4-policy";
import {clipMatchesLocalCheckout,type LocalCheckoutScope} from "./local-checkout-scope-policy";
import {readV4Receipt} from "./local-pdv-v4-receipt";
import {finalizeV4Sale,requiresContextualReview,matchesPaidFiscalCount,contextualObservedCount} from "./local-pdv-v4-policy";
import {analyzePdvTemporalSequence} from "../vision/pdv-temporal-provider";
import {countProbablePdvItems} from "./sale-visual-comparison";
import {estimateSimultaneouslyVisibleItems} from "./counter-visible-estimate";
import {overdueLunaEnabled,allPartsOverdue} from "./luna-overdue-policy";
import {reviewV4WithReceipt} from "./local-pdv-v4-contextual-review";

const uuid=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const sample=z.object({partIndex:z.number().int().min(0).max(7),offsetMs:z.number().int().min(0).max(1200000)}).strict();
const jobScope={anchorId:uuid,leaseId:uuid,manifestSha256:sha,zoneSha256:sha};
export const multipartNext=z.object({action:z.literal("multipart-next")}).strict();
export const multipartComplete=z.object({action:z.literal("multipart-complete"),...jobScope,
 qwen:z.object({count:z.number().int().min(1).max(100).nullable(),limited:z.boolean(),samples:z.array(sample).max(6),elapsedSeconds:z.number().min(0).max(900)}).strict()}).strict();
export const multipartReview=z.object({action:z.literal("multipart-review"),...jobScope,
 frames:z.array(sample.extend({jpeg:z.string().max(180000).regex(/^[A-Za-z0-9+/]+={0,2}$/)})).min(2).max(12)}).strict();
export const multipartFail=z.object({action:z.literal("multipart-fail"),...jobScope}).strict();
type Input=z.infer<typeof multipartNext>|z.infer<typeof multipartComplete>|z.infer<typeof multipartReview>|z.infer<typeof multipartFail>;
export type MultipartScope={org:string;agent:string;camera:string;scopes:readonly LocalCheckoutScope[];zones:ReadonlyMap<string,{polygon:number[][];zoneHash:string;profileId:string}>;enabled:boolean};
const columns="id,organization_id,camera_id,agent_id,zone_id,branch_code,terminal_id,sale_id,part_index,part_count,status,visual_submitted,local_module_id,expires_at,content_sha256,byte_size,actual_duration_seconds,requested_start_at,requested_end_at,ready_at";
const ok=(body:Record<string,unknown>)=>({status:200,body:{ok:true,...body}});
const fail=(error:string,status=409)=>({status,body:{ok:false,error}});
const scoped=(db:SupabaseClient,s:MultipartScope)=>db.from("pdv_v4_multipart_results").select("*").eq("organization_id",s.org).eq("agent_id",s.agent).eq("camera_id",s.camera);
export async function loadMultipartV4Manifest(db:SupabaseClient,s:MultipartScope,anchorId:string){
 const anchor=await db.from("pdv_sale_clips").select(columns).eq("id",anchorId).eq("organization_id",s.org).eq("agent_id",s.agent).eq("camera_id",s.camera).is("local_module_id",null).eq("part_index",0).maybeSingle();
 if(anchor.error||!anchor.data||!clipMatchesLocalCheckout(s.scopes,anchor.data))return null;
 const a=anchor.data,zone=s.zones.get(a.zone_id);if(!zone)return null;
 const rows=await db.from("pdv_sale_clips").select(columns).eq("organization_id",s.org).eq("branch_code",a.branch_code).eq("terminal_id",a.terminal_id).eq("sale_id",a.sale_id).is("local_module_id",null).eq("agent_id",s.agent).eq("camera_id",s.camera).eq("zone_id",a.zone_id).order("part_index").limit(9);
 if(rows.error||!rows.data)return null;
 const manifest=multipartManifest(rows.data as MultipartClip[]);if(!manifest||manifest.anchorId!==anchorId)return null;
 return {a,zone,...manifest,rows:rows.data as (MultipartClip&{ready_at:string|null})[]};
}
export async function runMultipartV4(db:SupabaseClient,s:MultipartScope,input:Input){
 if(!s.enabled||!multipartEnabled(s.org))return input.action==="multipart-next"?ok({enabled:false,job:null}):fail("multipart_disabled",403);
 const now=new Date().toISOString();
 if(input.action==="multipart-next"){
  const expired=await db.from("pdv_v4_multipart_results").update({status:"failed",updated_at:now})
   .eq("organization_id",s.org).eq("agent_id",s.agent).eq("camera_id",s.camera).in("status",["claimed","review_pending","reviewing"]).lte("lease_until",now);
  if(expired.error)return fail("unavailable",503);
  let busyQuery=scoped(db,s).in("status",["claimed","review_pending","reviewing"]).gt("lease_until",now);
  if(overdueLunaEnabled(s.org))busyQuery=busyQuery.or("qwen_report.is.null,qwen_report->>routing.is.null,qwen_report->>routing.neq.luna_after_30_minutes");
  const busy=await busyQuery.limit(1);
  if(busy.error)return fail("unavailable",503);
  if(busy.data?.length)return ok({enabled:true,job:null});
  const candidates=await db.rpc("pdv_v4_multipart_candidates",{p_org:s.org,p_agent:s.agent,p_camera:s.camera,p_limit:overdueLunaEnabled(s.org)?60:24});
  if(candidates.error)return fail("unavailable",503);
  for(const row of candidates.data??[]){
   const m=await loadMultipartV4Manifest(db,s,row.anchor_id);if(!m)continue;
   if(overdueLunaEnabled(s.org)&&allPartsOverdue(m.rows))continue;
   const profile=await db.from("camera_profiles").select("version,environment_description").eq("id",m.zone.profileId).eq("camera_id",s.camera).eq("organization_id",s.org).maybeSingle();
   if(profile.error||!profile.data)continue;
   const parts=[];
   for(const p of m.manifest){
    const signed=await db.storage.from("pdv-sale-clips").createSignedUrl(s.org+"/"+s.camera+"/"+p.clipId+".mp4",600);
    if(signed.error||!signed.data?.signedUrl)break;
    parts.push({...p,url:signed.data.signedUrl});
   }
   if(parts.length!==m.manifest.length)continue;
   if(overdueLunaEnabled(s.org)&&allPartsOverdue(m.rows))continue;
   const leaseId=randomUUID(),leaseUntil=new Date(Date.now()+20*60000).toISOString();
   const claimed=await db.from("pdv_v4_multipart_results").insert({anchor_id:m.anchorId,organization_id:s.org,agent_id:s.agent,camera_id:s.camera,zone_id:m.a.zone_id,manifest:m.manifest,manifest_sha256:m.manifestSha256,zone_sha256:m.zone.zoneHash,lease_id:leaseId,lease_until:leaseUntil,status:"claimed"}).select("anchor_id").maybeSingle();
   if(claimed.error||!claimed.data)continue;
   return ok({enabled:true,job:{anchorId:m.anchorId,leaseId,manifestSha256:m.manifestSha256,zoneSha256:m.zone.zoneHash,polygon:m.zone.polygon,parts,
    profileContext:{version:profile.data.version,environment:String(profile.data.environment_description??"").slice(0,700),checkout:"Uma única venda; somente a zona autorizada, não conte reaparições entre partes."}}});
  }
  return ok({enabled:true,job:null});
 }
 const row=await scoped(db,s).eq("anchor_id",input.anchorId).eq("lease_id",input.leaseId).eq("manifest_sha256",input.manifestSha256).eq("zone_sha256",input.zoneSha256).gt("lease_until",now).maybeSingle();
 if(row.error||!row.data)return fail("lease_changed");
 const m=await loadMultipartV4Manifest(db,s,input.anchorId);
 if(!m||m.manifestSha256!==input.manifestSha256||m.zone.zoneHash!==input.zoneSha256||row.data.zone_id!==m.a.zone_id)return fail("source_changed");
 const update=async(from:string,values:Record<string,unknown>)=>db.from("pdv_v4_multipart_results").update({...values,updated_at:new Date().toISOString()})
  .eq("anchor_id",input.anchorId).eq("organization_id",s.org).eq("agent_id",s.agent).eq("camera_id",s.camera)
  .eq("lease_id",input.leaseId).eq("manifest_sha256",input.manifestSha256).eq("zone_sha256",input.zoneSha256).eq("status",from).gt("lease_until",new Date().toISOString()).select("anchor_id").maybeSingle();
 const receiptScope={organizationId:s.org,branchCode:m.a.branch_code,terminalId:m.a.terminal_id,saleId:m.a.sale_id};
 if(input.action==="multipart-fail"){
  if(!["claimed","review_pending"].includes(row.data.status))return fail("state_changed");
  const written=await update(row.data.status,{status:"failed"});return written.error||!written.data?fail("state_changed"):ok({status:"failed"});
 }
 if(input.action==="multipart-complete"){
  if(row.data.status!=="claimed")return fail("state_changed");
  const cover=multipartSamplesCover(m.manifest,input.qwen.samples,6);
  const receipt=await readV4Receipt(db,receiptScope);
  const count=cover?input.qwen.count:null;
  const match=receipt&&matchesPaidFiscalCount(receipt.fiscal,count);
  const final=match?finalizeV4Sale({fiscal:receipt.fiscal,independentCount:count,contextualRequired:false,contextualCount:null,receiptUnchanged:true,completeVideo:true}):null;
  const status=final?"completed":receipt?"review_pending":"failed";
  const written=await update("claimed",{status,qwen_report:{...input.qwen,allPartsSampled:cover},final});
  return written.error||!written.data?fail("state_changed"):ok({status,needsReview:status==="review_pending"});
 }
 if(row.data.status!=="review_pending")return fail("state_changed");
 if(!process.env.OPENAI_API_KEY?.trim())return fail("review_unavailable",503);
 if(!multipartSamplesCover(m.manifest,input.frames,12))return fail("frame_coverage",400);
 const sharp=(await import("sharp")).default;
 const images:{evidenceId:string;dataUrl:string;offsetMs:number;partIndex:number}[]=[],frames:{evidenceId:string;sequence:number;offsetMs:number}[]=[];
 const accepted:{partIndex:number;offsetMs:number}[]=[],hashes=new Set<string>();let total=0;
 for(const f of input.frames){
  const raw=Buffer.from(f.jpeg,"base64");total+=raw.length;
  if(raw.length<100||raw.length>135000||total>900000||raw[0]!==255||raw[1]!==216||raw[2]!==255)return fail("invalid_frame",400);
  const image=sharp(raw,{limitInputPixels:2000000}),meta=await image.metadata();
  if(meta.format!=="jpeg"||!meta.width||!meta.height||meta.width>1600||meta.height>1200)return fail("invalid_frame",400);
  const clean=await image.resize({width:960,height:960,fit:"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
  const hash=createHash("sha256").update(clean).digest("hex");
  // Identical images are not independent corroboration.
  if(hashes.has(hash))continue;
  hashes.add(hash);const evidenceId=randomUUID();
  images.push({evidenceId,dataUrl:"data:image/jpeg;base64,"+clean.toString("base64"),offsetMs:f.offsetMs,partIndex:f.partIndex});
  frames.push({evidenceId,sequence:frames.length,offsetMs:f.offsetMs});accepted.push({partIndex:f.partIndex,offsetMs:f.offsetMs});
 }
 if(!multipartSamplesCover(m.manifest,accepted,12))return fail("frame_coverage",400);
 const receipt=await readV4Receipt(db,receiptScope);
 if(!receipt)return fail("receipt_unavailable");
 // Atomic state transition is the one-use permit for this sale. Never retry an external call after an ambiguous transport failure.
 const running=await update("review_pending",{status:"reviewing"});
 if(running.error||!running.data)return fail("state_changed");
 try{
  const duration=Date.parse(m.endedAt)-Date.parse(m.startedAt);
  const gap=Math.max(1,frames[0]!.offsetMs,duration-frames.at(-1)!.offsetMs,...frames.slice(1).map((f,i)=>f.offsetMs-frames[i]!.offsetMs));
  const coverage={sessionComplete:false,maximumGapMs:gap};
  const qwen=row.data.qwen_report?.allPartsSampled===true?row.data.qwen_report.count??null:null;
  const overdue=row.data.qwen_report?.routing==="luna_after_30_minutes";
  const decide=()=>tryDecision(db,{org:s.org,camera:s.camera,clip:m.anchorId,hash:m.a.content_sha256!,flow:overdue?"multipart_overdue":"multipart",
   prior:qwen,fiscal:receipt.fiscal,images,frames,duration,complete:m.manifest.every(p=>p.durationMs>=p.endMs-p.startMs&&accepted.filter(f=>f.partIndex===p.partIndex).length>=2)});
  let trial=overdue?null:await decide();
  if(trial&&!trial.active)throw Error("review_revoked");
  const independent=trial?.accepted?null:await analyzePdvTemporalSequence({version:1,organizationId:s.org,cameraId:s.camera,sessionId:m.anchorId,zoneId:m.a.zone_id,branchId:m.a.branch_code,terminalId:m.a.terminal_id,
   startedAt:m.startedAt,endedAt:m.endedAt,clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage,frames},images,{timeoutMs:40000,maxOutputTokens:4096}).catch(()=>null);
  const observation=independent?.result??null;
  const first=observation?countProbablePdvItems(observation,coverage):null;
  const luna=first&&first.possibleItems>0?first.possibleItems:null;
  const snapshot=observation?estimateSimultaneouslyVisibleItems(observation,frames.map(f=>f.evidenceId)):null;
  const needsContext=requiresContextualReview({fiscal:receipt.fiscal,qwen,qwenLimited:row.data.qwen_report?.limited!==false,luna,lunaLimited:independent?.status!=="completed"||first?.uncertainTracks!==0,simultaneous:snapshot});
  // Without a Qwen pass the original temporal analysis remains mandatory.
  if(overdue&&needsContext)trial=await decide();
  if(trial&&!trial.active)throw Error("review_revoked");
  const confirmed=trial?.accepted??null;
  const contextualRequired=!confirmed&&needsContext;
  const contextual=contextualRequired?await reviewV4WithReceipt(images,receipt,"primary",s.scopes.some(x=>x.terminalId!==m.a.terminal_id),true):null;
  const fresh=await readV4Receipt(db,receiptScope),latest=await loadMultipartV4Manifest(db,s,m.anchorId);
  if(!latest||latest.manifestSha256!==m.manifestSha256||latest.zone.zoneHash!==m.zone.zoneHash){await update("reviewing",{status:"failed"});return fail("source_changed");}
  const independentCount=confirmed??(matchesPaidFiscalCount(receipt.fiscal,qwen)?qwen:matchesPaidFiscalCount(receipt.fiscal,luna)?luna:matchesPaidFiscalCount(receipt.fiscal,snapshot)?snapshot:luna);
  const final=finalizeV4Sale({fiscal:receipt.fiscal,independentCount,contextualRequired,contextualCount:contextual?.count??null,
   observedCount:contextualObservedCount(contextual?.observation,images.length)??luna??qwen,receiptUnchanged:fresh?.fiscal.revision===receipt.fiscal.revision,completeVideo:true});
  const written=await update("reviewing",{status:"completed",final,review_report:{...(confirmed?{decisionSnapshots:trial?.snapshots}:{}),luna,snapshot,contextualRequired,independentObservation:observation,contextualObservation:contextual?.observation??null,
   samples:accepted,providerCalls:confirmed&&!overdue?0:1+(contextual?.usage.providerCalls??0),independentUsage:independent?.usage??null,contextualUsage:contextual?.usage??null}});
  await trial?.compare(luna,contextual?.count??null,!written.error&&written.data&&final.state==="compatible"?final.found:null);
  return written.error||!written.data?fail("state_changed"):ok({status:"completed",final:final.state});
 }catch{
  await update("reviewing",{status:"failed"});return fail("review_failed",503);
 }
}

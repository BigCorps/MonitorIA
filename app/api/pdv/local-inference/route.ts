import {decisionsEnabled,tryDecision} from "@/src/pdv-legal/decisions";
import {createHash,randomUUID} from "node:crypto";
import {NextResponse,type NextRequest} from "next/server";
import {z} from "zod";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadLocalCheckoutScopes,clipMatchesLocalCheckout} from "@/src/pdv-legal/local-checkout-scope";
import {loadIntegrationAssignmentGroups} from "@/src/pdv-legal/integration-assignment";
import {consumeRateLimit} from "@/src/lib/rate-limit";
import {describeLocalPdvCandidate,summarizePdvTemporalObservation} from "@/src/pdv-legal/sale-evidence-presentation";
import {reviewLocalLunaCounter} from "@/src/pdv-legal/local-luna-independent-counter";
import {analyzePdvTemporalSequence} from "@/src/vision/pdv-temporal-provider";
import {countProbablePdvItems} from "@/src/pdv-legal/sale-visual-comparison";
import {readV4Receipt} from "@/src/pdv-legal/local-pdv-v4-receipt";
import {requiresContextualReview,finalizeV4Sale,contextualObservedCount,matchesPaidFiscalCount} from "@/src/pdv-legal/local-pdv-v4-policy";
import {expandedCheckout} from "@/src/pdv-legal/expanded-checkout-policy";
import {prepareExpandedCheckout,exclusiveCheckoutWindow} from "@/src/pdv-legal/expanded-checkout-review";
import {reviewV4WithReceipt} from "@/src/pdv-legal/local-pdv-v4-contextual-review";
import {estimateSimultaneouslyVisibleItems} from "@/src/pdv-legal/counter-visible-estimate";
import {overdueLunaEnabled,overdueCutoff,isOverdue} from "@/src/pdv-legal/luna-overdue-policy";
import {multipartNext,multipartComplete,multipartReview,multipartFail,runMultipartV4} from "@/src/pdv-legal/multipart-v4";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
const uuid=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/);
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const count=z.number().int().min(1).max(100).nullable();
const pass=z.object({status:z.enum(["candidate","inconclusive","not_run"]),candidateCount:count,elapsedSeconds:z.number().min(0).max(900).optional()}).passthrough();
const revision=z.enum(["qwen-v1","hybrid-v1","hybrid-v2","hybrid-v3","hybrid-v4"]);
const reportSchema=z.object({engineRevision:revision.optional(),method:z.literal("pdv_local_qualification_v1"),production:z.literal(false),externalApiCalls:z.literal(0),video:z.object({duration:z.number().positive().max(200),width:z.number().int().positive(),height:z.number().int().positive(),decodedFrames:z.number().int().min(2).max(400)}).passthrough(),tracks:pass,snapshots:pass,reviewRouting:z.object({needsComplement:z.boolean()}).passthrough().optional(),qualityMode:z.string().optional()}).passthrough();
const reviewScope={clipId:uuid,leaseId:uuid,videoSha256:sha,zoneSha256:sha};
const reviewFrame=z.object({offsetMs:z.number().int().min(0).max(200000),jpeg:z.string().max(180000).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).strict();
const requestSchema=z.discriminatedUnion("action",[
 multipartNext,multipartComplete,multipartReview,multipartFail,
 z.object({action:z.literal("review-permit"),...reviewScope}).strict(),
 z.object({action:z.literal("review"),...reviewScope,permitId:uuid,frames:z.array(reviewFrame).min(2).max(12)}).strict(),
 z.object({action:z.literal("next"),engineRevision:revision.optional()}).strict(),
 z.object({action:z.literal("complete"),clipId:uuid,leaseId:uuid,videoSha256:sha,zoneSha256:sha,report:reportSchema}).strict()
]);

/** Private pull-only pilot. Worker credential is scoped to one existing
 * installation and camera, not an organization-wide Storage or database key.
 * Candidates deliberately do not overwrite the two production counts. */
export async function POST(request:NextRequest){
 const bearer=request.headers.get("authorization")??"";
 if(!/^Bearer [A-Za-z0-9_-]{43}$/.test(bearer))return reply({ok:false,error:"unauthorized"},401);
 const digest=createHash("sha256").update(bearer.slice(7)).digest("hex");
 const admin=createAdminClient();
 try{
  const worker=await admin.from("pdv_local_inference_workers").select("agent_id,organization_id,camera_id,luna_enabled,luna_review_percent,v4_enabled,v4_started_at")
   .eq("token_sha256",digest).eq("enabled",true).maybeSingle();
  if(worker.error||!worker.data)return reply({ok:false,error:"unauthorized"},401);
  const w=worker.data,org=w.organization_id,camera=w.camera_id,agent=w.agent_id;
  const rate=await consumeRateLimit({scope:"pdv-local-inference",subject:agent,limit:12,windowSeconds:60});
  if(!rate.allowed)return reply({ok:false,error:"rate_limited"},429);
  const [a,link,cam]=await Promise.all([
   admin.from("agents").select("site_id,platform,status").eq("id",agent).eq("organization_id",org).maybeSingle(),
   admin.from("agent_cameras").select("camera_id").eq("agent_id",agent).eq("camera_id",camera).eq("enabled",true).maybeSingle(),
   admin.from("cameras").select("site_id,pairing_status").eq("id",camera).eq("organization_id",org).maybeSingle(),
  ]);
  if(a.error||link.error||cam.error||!a.data||!link.data||!cam.data||a.data.platform!=="linux"||a.data.status==="disabled"||a.data.site_id!==cam.data.site_id||cam.data.pairing_status!=="paired")return reply({ok:false,error:"scope_changed"},403);
  const groups=await loadIntegrationAssignmentGroups(admin,org,[camera]);
  const grants=groups[camera]??[];
  const scopes=await loadLocalCheckoutScopes(admin,org,camera,cam.data.site_id,grants);
  if(!scopes.length)return reply({ok:false,error:"scope_changed"},403);
  const zoneIds=[...new Set(scopes.flatMap(s=>s.zoneIds))];
  const zones=await admin.from("camera_zones").select("id,polygon,camera_profile_id").eq("organization_id",org).in("id",zoneIds).eq("zone_type","service");
  if(zones.error||!zones.data)return reply({ok:false,error:"scope_changed"},403);
  const frozenZones=new Map<string,{polygon:number[][];zoneHash:string;profileId:string}>();
  for(const zone of zones.data??[]){
   const parsed=z.array(z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)})).min(3).max(24).safeParse(zone.polygon);
   if(!parsed.success)continue;
   const polygon=parsed.data.map(p=>[p.x,p.y]);
   frozenZones.set(zone.id,{polygon,profileId:zone.camera_profile_id,zoneHash:createHash("sha256").update(JSON.stringify({profile:zone.camera_profile_id,polygon})).digest("hex")});
  }
  if(!scopes.every(s=>frozenZones.has(s.zoneIds[0]!)))return reply({ok:false,error:"scope_changed"},403);
  const now=new Date().toISOString();
  const v4Enabled=w.v4_enabled===true&&w.luna_enabled===true&&w.luna_review_percent===100&&typeof w.v4_started_at==="string"&&Number.isFinite(Date.parse(w.v4_started_at));
  const v4Allowed=(clip:{part_count:number;ready_at:string|null})=>v4Enabled&&clip.part_count===1&&typeof clip.ready_at==="string"&&Date.parse(clip.ready_at)>=Date.parse(w.v4_started_at);
  const source=()=>admin.from("pdv_sale_clips").select("id,zone_id,content_sha256,byte_size,expires_at,actual_duration_seconds,requested_start_at,requested_end_at,ready_at,part_count,sale_id,branch_code,terminal_id,prior_result:pdv_local_inference_results!pdv_local_inference_results_clip_id_fkey(clip_id)")
   .eq("organization_id",org).eq("camera_id",camera).eq("agent_id",agent).is("local_module_id",null).in("zone_id",[...frozenZones.keys()])
   .or(scopes.flatMap(s=>s.zoneIds.map(z=>`and(branch_code.eq.${s.branchId},terminal_id.eq.${s.terminalId},zone_id.eq.${z})`)).join(",")).eq("status","ready").eq("visual_submitted",false).gt("expires_at",now);
  // Bounded authenticated JSON. Only the review action accepts masked JPEGs.
  const chunks:Uint8Array[]=[];let bytes=0;
  if(!request.body)return reply({ok:false,error:"invalid_request"},400);
  const reader=request.body.getReader();
  while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>1500000){await reader.cancel();return reply({ok:false,error:"body_limit"},413);}chunks.push(part.value);}
  const parsed=requestSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if(!parsed.success)return reply({ok:false,error:"invalid_request"},400);
  const input=parsed.data;
  if(input.action==="multipart-next"||input.action==="multipart-complete"||input.action==="multipart-review"||input.action==="multipart-fail"){
   const output=await runMultipartV4(admin,{org,agent,camera,scopes,zones:frozenZones,enabled:v4Enabled},input);
   return reply(output.body,output.status);
  }
  if(input.action==="review-permit"||input.action==="review"){
   if(!w.luna_enabled||!process.env.OPENAI_API_KEY?.trim())return reply({ok:true,permitId:null});
   const clip=await source().eq("id",input.clipId).maybeSingle();
   const zoneHash=clip.data?frozenZones.get(clip.data.zone_id)?.zoneHash:undefined;
   if(clip.error||!clip.data||!clipMatchesLocalCheckout(scopes,clip.data)||!zoneHash||clip.data.content_sha256!==input.videoSha256||input.zoneSha256!==zoneHash)return reply({ok:false,error:"source_changed"},409);
   const result=await admin.from("pdv_local_inference_results").select("status,engine_revision,report")
     .eq("clip_id",input.clipId).eq("agent_id",agent).eq("organization_id",org).eq("lease_id",input.leaseId)
     .eq("video_sha256",input.videoSha256).eq("zone_sha256",zoneHash).maybeSingle();
   if(result.error||!result.data||!["hybrid-v2","hybrid-v3","hybrid-v4"].includes(result.data.engine_revision)||result.data.status==="claimed"||result.data.report?.reviewRouting?.needsComplement!==true)return reply({ok:false,error:"review_denied"},403);
   const v4=result.data.engine_revision==="hybrid-v4";
   if(v4&&!v4Allowed(clip.data))return reply({ok:false,error:"v4_not_enabled"},403);
   if(input.action==="review-permit"){
    if(v4){
     const fiscal=await readV4Receipt(admin,{organizationId:org,branchCode:clip.data.branch_code,terminalId:clip.data.terminal_id,saleId:clip.data.sale_id});
     const local=result.data.report?.tracks;
     if(local?.status==="candidate"&&matchesPaidFiscalCount(fiscal?.fiscal,local.candidateCount))return reply({ok:true,permitId:null});
    }
    const permit=await admin.rpc("reserve_pdv_local_luna",{p_agent:agent,p_org:org,p_clip:input.clipId,p_lease:input.leaseId,p_video:input.videoSha256,p_zone:zoneHash});
    return permit.error?reply({ok:false,error:"review_unavailable"},503):reply({ok:true,permitId:permit.data??null});
   }
   const duration=Math.round(Number(clip.data.actual_duration_seconds)*1000);
   const started=Date.parse(clip.data.requested_start_at);
   if(!Number.isFinite(started)||!Number.isSafeInteger(duration)||duration<1||duration>200000)return reply({ok:false,error:"media_geometry"},409);
   const images: {evidenceId:string;dataUrl:string}[]=[];
   const frames:{evidenceId:string;sequence:number;offsetMs:number}[]=[];
   const hashes=new Set<string>();let total=0,last=-1;
   // Frames originate only from the scoped, authorized worker's checksum-verified
   // MP4 and masked checkout crop. They are not independent server-side proofs.
   // Normalize JPEGs to remove metadata; do not store raw frames in the DB.
   const sharp=(await import("sharp")).default;
   for(const f of input.frames){
    const raw=Buffer.from(f.jpeg,"base64");total+=raw.length;
    if(raw.length<100||raw.length>135000||total>900000||raw[0]!==255||raw[1]!==216||raw[2]!==255||f.offsetMs<=last||f.offsetMs>duration)return reply({ok:false,error:"review_frame_invalid"},400);
    const image=sharp(raw,{limitInputPixels:2_000_000});const meta=await image.metadata();
    if(meta.format!=="jpeg"||!meta.width||!meta.height||meta.width>1600||meta.height>1200)return reply({ok:false,error:"review_frame_invalid"},400);
    const clean=await image.resize({width:960,height:960,fit:"inside",withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
    const hash=createHash("sha256").update(clean).digest("hex");
    if(hashes.has(hash))continue;
    hashes.add(hash);last=f.offsetMs;
    const evidenceId=randomUUID();frames.push({evidenceId,sequence:frames.length,offsetMs:f.offsetMs});
    images.push({evidenceId,dataUrl:"data:image/jpeg;base64,"+clean.toString("base64")});
   }
   if(frames.length<2)return reply({ok:false,error:"review_frame_invalid"},400);
   const gap=Math.max(1,frames[0]!.offsetMs,duration-frames.at(-1)!.offsetMs,...frames.slice(1).map((f,i)=>f.offsetMs-frames[i]!.offsetMs));
   const running=await admin.from("pdv_local_luna_reviews").update({status:"running"}).eq("clip_id",input.clipId).eq("agent_id",agent).eq("organization_id",org)
     .eq("permit_id",input.permitId).eq("video_sha256",input.videoSha256).eq("zone_sha256",zoneHash).eq("status","reserved").gt("expires_at",now).select("clip_id").maybeSingle();
   if(running.error||!running.data)return reply({ok:false,error:"permit_changed"},409);
   let recordComparison:((saved:boolean)=>Promise<boolean>)|undefined;
   let diagnostic:Record<string,unknown>={status:"inconclusive",reason:"review_failed",providerCalls:1};
   try{
    const coverage={sessionComplete:false,maximumGapMs:gap};
    // Prepare only local CPU work in parallel with the blind review. It never
    // sends wider frames or calls a model unless the existing third pass is needed.
    // Fiscal exclusivity cannot exclude a second customer handling products before opening a receipt.
    // Keep the third review inside its authorized terminal mask. Do not widen to adjacent POS.
    const expanded=v4&&process.env.PDV_V4_SHARED_CHECKOUT_EXPANSION_ENABLED==="true"?expandedCheckout(scopes,frozenZones,clip.data):null;
    const expandedSamples=expanded?prepareExpandedCheckout(admin,org,camera,clip.data,expanded):Promise.resolve(null);
    const local=result.data.report?.tracks;
    const qwen=local?.status==="candidate"&&Number.isSafeInteger(local.candidateCount)?Number(local.candidateCount):null;
    const scope={organizationId:org,branchCode:clip.data.branch_code,terminalId:clip.data.terminal_id,saleId:clip.data.sale_id};
    const before=v4&&decisionsEnabled()&&["candidate","inconclusive"].includes(local?.status)?await readV4Receipt(admin,scope).catch(()=>null):null;
    const trial=before?await tryDecision(admin,{org,camera,clip:input.clipId,hash:input.videoSha256,flow:"v4",prior:qwen,fiscal:before.fiscal,
      images,frames,duration,complete:duration>=Date.parse(clip.data.requested_end_at)-started}):null;
    if(trial&&!trial.active){diagnostic.providerCalls=0;throw Error("review_revoked");}
    const firstRequest=trial?.accepted?Promise.resolve(null):analyzePdvTemporalSequence({version:1,organizationId:org,cameraId:camera,sessionId:input.clipId,zoneId:clip.data.zone_id,branchId:clip.data.branch_code,terminalId:clip.data.terminal_id,
      startedAt:new Date(started).toISOString(),endedAt:new Date(started+duration).toISOString(),clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage,frames},images,{timeoutMs:v4?40000:75000,maxOutputTokens:4096});
    const independent=result.data.engine_revision==="hybrid-v3"?reviewLocalLunaCounter(images,frames):Promise.resolve(null);
    const [reviewResult,counterResult]=await Promise.allSettled([firstRequest,independent]);
    const counter=counterResult.status==="fulfilled"?counterResult.value:null;
    if(v4){
     // The independent call above has received no fiscal context or local counts.
     const review=reviewResult.status==="fulfilled"?reviewResult.value:null;
     const observation=review?.result??null;
     const first=observation?countProbablePdvItems(observation,coverage):null;
     const sameCallSnapshot=observation?estimateSimultaneouslyVisibleItems(observation,frames.map(f=>f.evidenceId)):null;
     const luna=first&&first.possibleItems>0?first.possibleItems:null;
     const receipt=await readV4Receipt(admin,scope);
     const confirmed=trial?.accepted??null;
     const contextualRequired=!confirmed&&requiresContextualReview({fiscal:receipt?.fiscal??null,qwen,qwenLimited:local?.countLimited!==false||!Array.isArray(local?.uncertainties)||local.uncertainties.length!==0,
       luna,lunaLimited:review?.status!=="completed"||first?.uncertainTracks!==0||!observation||observation.uncertainties.length>0,simultaneous:sameCallSnapshot});
     const prepared=receipt&&contextualRequired?await expandedSamples:null;
     const wide=prepared&&expanded&&await exclusiveCheckoutWindow(admin,org,clip.data,expanded)?prepared:null;
     const contextualImages=wide?.images??images;
     const contextual=receipt&&contextualRequired?await reviewV4WithReceipt(contextualImages,receipt,wide?"expanded_checkout":"primary",scopes.some(s=>s.terminalId!==scope.terminalId)):null;
     const fresh=receipt?await readV4Receipt(admin,scope):null;
     // A newly synchronized competing receipt invalidates expanded attribution.
     const wideStillExclusive=!wide||!!expanded&&await exclusiveCheckoutWindow(admin,org,clip.data,expanded);
     const observed=(wideStillExclusive?contextualObservedCount(contextual?.observation,contextualImages.length):null)??luna??qwen;
     const final=receipt?finalizeV4Sale({fiscal:receipt.fiscal,independentCount:confirmed??(matchesPaidFiscalCount(receipt.fiscal,qwen)?qwen:matchesPaidFiscalCount(receipt.fiscal,luna)?luna:matchesPaidFiscalCount(receipt.fiscal,sameCallSnapshot)?sameCallSnapshot:luna),contextualRequired,contextualCount:wideStillExclusive?contextual?.count??null:null,observedCount:observed,receiptUnchanged:(!confirmed||before?.fiscal.revision===receipt.fiscal.revision)&&fresh?.fiscal.revision===receipt.fiscal.revision,completeVideo:clip.data.part_count===1}):null;
     const firstCost=review?.usage?.estimatedCostUsd??null,contextCost=contextual?.usage.estimatedCostUsd??null;
     const usage={providerCalls:confirmed?0:1+(contextual?.usage.providerCalls??0),estimatedCostUsd:confirmed?0:firstCost===null||(contextual&&contextCost===null)?null:firstCost+(contextCost??0),independent:review?.usage??null,contextual:contextual?.usage??null};
     if(trial)recordComparison=saved=>trial.compare(luna,contextual?.count??null,saved&&final?.state==="compatible"?final.found:null);
     diagnostic={...(confirmed?{decisionSnapshots:trial?.snapshots}:{}),status:final&&final.state!=="unverified"?"completed":"inconclusive",reason:final?null:"receipt_unavailable",firstCount:luna,secondCount:contextual?.count??null,usage,
       qwenCount:qwen,sameCallSnapshot,independentObservation:observation,contextualRequired,contextualObservation:contextual?.observation??null,contextualReason:!wideStillExclusive?"competing_receipt":contextual?.reason??null,contextualScope:contextual?(wide?"expanded_checkout":"primary"):null,expandedCheckout:wide&&expanded?{profileId:expanded.profileId,zoneIds:expanded.zoneIds,polygon:expanded.polygon,frameOffsets:wide.offsets,exclusiveFiscalWindow:wideStillExclusive}:null,final,
       frameOffsets:frames.map(f=>({evidenceId:f.evidenceId,offsetMs:f.offsetMs})),preliminary:!final||final.state==="unverified"};
    }else{
    if(reviewResult.status!=="fulfilled"||!reviewResult.value){
     diagnostic={...diagnostic,secondCount:counter?.count??null,independentCounter:counter,providerCalls:result.data.engine_revision==="hybrid-v3"?2:1};
     throw Error("first_reference_failed");
    }
    const review=reviewResult.value;
    const observation=review.result;
    const first=observation?countProbablePdvItems(observation,coverage):null;
    const sameCallSnapshot=observation?estimateSimultaneouslyVisibleItems(observation,frames.map(f=>f.evidenceId)):null;
    const second=result.data.engine_revision==="hybrid-v3"?counter?.count??null:sameCallSnapshot;
    const firstCost=review.usage?.estimatedCostUsd??null,secondCost=counter?.usage.estimatedCostUsd??null;
    const usage=result.data.engine_revision==="hybrid-v3"?{...review.usage,providerCalls:2,estimatedCostUsd:firstCost!==null&&secondCost!==null?firstCost+secondCost:null,firstCostUsd:firstCost,independentCostUsd:secondCost}:review.usage;
    diagnostic={status:review.status,reason:review.reason??null,usage,firstCount:first?.possibleItems||null,secondCount:second,independentCounter:counter,sameCallSnapshot,
      description:observation?summarizePdvTemporalObservation(observation)?.description:null,observation,frameOffsets:frames.map(f=>({evidenceId:f.evidenceId,offsetMs:f.offsetMs})),preliminary:true};
    }
   }catch{}
   const saved=await admin.from("pdv_local_luna_reviews").update({status:diagnostic.status==="completed"?"completed":"inconclusive",report:diagnostic})
    .eq("clip_id",input.clipId).eq("agent_id",agent).eq("organization_id",org).eq("permit_id",input.permitId).eq("status","running").select("clip_id").maybeSingle();
   await recordComparison?.(!saved.error&&!!saved.data);
   return saved.error||!saved.data?reply({ok:false,error:"review_save_failed"},503):reply({ok:true,status:diagnostic.status});
  }
  if(input.action==="complete"){
   if(bytes>32768)return reply({ok:false,error:"body_limit"},413);
   const clip=await source().eq("id",input.clipId).maybeSingle();
   const zoneHash=clip.data?frozenZones.get(clip.data.zone_id)?.zoneHash:undefined;
   if(clip.error||!clip.data||!clipMatchesLocalCheckout(scopes,clip.data)||!zoneHash||clip.data.content_sha256!==input.videoSha256||input.zoneSha256!==zoneHash||
     Math.abs(Number(clip.data.actual_duration_seconds)-input.report.video.duration)>2)return reply({ok:false,error:"source_changed"},409);
   const v4=input.report.engineRevision==="hybrid-v4";
   if(v4&&(!v4Allowed(clip.data)||input.report.snapshots.status!=="not_run"||input.report.reviewRouting?.needsComplement!==true||input.report.qualityMode!=="single_pass_pilot"))return reply({ok:false,error:"v4_contract"},409);
   // Store only a bounded diagnostic. The final V4 result is a separate scoped review.
   const status=input.report.tracks.status==="candidate"&&(v4||input.report.snapshots.status==="candidate")?"candidate":"inconclusive";
   const updated=await admin.from("pdv_local_inference_results").update({status,report:{...input.report,presentation:{description:describeLocalPdvCandidate(input.report),preliminary:true}},updated_at:now})
    .eq("clip_id",input.clipId).eq("agent_id",agent).eq("organization_id",org).eq("lease_id",input.leaseId)
    .eq("video_sha256",input.videoSha256).eq("zone_sha256",zoneHash).eq("engine_revision",input.report.engineRevision??"qwen-v1").eq("status","claimed").gt("lease_until",now).select("clip_id").maybeSingle();
   return updated.error||!updated.data?reply({ok:false,error:"lease_changed"},409):reply({ok:true,status});
  }
  const expired=await admin.from("pdv_local_inference_results").update({status:"inconclusive",updated_at:now})
   .eq("agent_id",agent).eq("organization_id",org).eq("status","claimed").lte("lease_until",now);
  if(expired.error)return reply({ok:false,error:"unavailable"},503);
  const busy=await admin.from("pdv_local_inference_results").select("clip_id").eq("agent_id",agent).eq("status","claimed").gt("lease_until",now).limit(1);
  if(busy.error)return reply({ok:false,error:"unavailable"},503);
  if(busy.data?.length)return reply({ok:true,job:null});
  const engine=input.engineRevision??"qwen-v1";
  if(engine==="hybrid-v4"&&!v4Enabled)return reply({ok:false,error:"v4_not_enabled"},403);
  let candidates=source();
  if(engine==="hybrid-v4")candidates=candidates.gte("ready_at",w.v4_started_at).eq("part_count",1).is("prior_result",null);
  if(engine==="hybrid-v4"&&overdueLunaEnabled(org))candidates=candidates.gt("ready_at",overdueCutoff(Date.parse(now)));
  // V4 workers already run V4 first, then V3 as their multipart fallback.
  // Scope that fallback to new multipart clips and exclude existing results
  // BEFORE limiting. Do not replay single-part V4 or historical results.
  const multipartFallback=engine==="hybrid-v3"&&v4Enabled;
  if(multipartFallback&&overdueLunaEnabled(org))return reply({ok:true,job:null}); // never analyze individual parts of a consolidated sale
  if(multipartFallback)candidates=candidates.gte("ready_at",w.v4_started_at).gt("part_count",1).is("prior_result",null);
  // Preserve the existing upgrade scan for installations using older engines.
  const clips=await candidates.order("ready_at",{ascending:engine==="hybrid-v4"||multipartFallback}).order("id",{ascending:true}).limit(30);
  if(clips.error)return reply({ok:false,error:"unavailable"},503);
  for(const clip of clips.data??[]){
   if(!clipMatchesLocalCheckout(scopes,clip)||engine==="hybrid-v4"&&!v4Allowed(clip))continue;
   const frozen=frozenZones.get(clip.zone_id);if(!frozen)continue;
   const {polygon,zoneHash}=frozen;
   if(!sha.safeParse(clip.content_sha256).success||!Number.isSafeInteger(Number(clip.byte_size))||Number(clip.byte_size)<10000||Number(clip.byte_size)>100*1024*1024)continue;
   const prior=await admin.from("pdv_local_inference_results").select("status,lease_id,lease_until,engine_revision,previous_report,hybrid_v1_report,hybrid_v2_report,report,video_sha256,zone_sha256,updated_at").eq("clip_id",clip.id).eq("agent_id",agent).eq("organization_id",org).maybeSingle();
   if(prior.error)continue;
   // A single upgrade may re-evaluate prior Qwen-only results. Never
   // erase the earlier report or steal a running lease, and never downgrade.
   const fromQwen=prior.data?.engine_revision==="qwen-v1"&&(engine==="hybrid-v1"||engine==="hybrid-v2")&&prior.data.previous_report===null;
   const fromHybrid=prior.data?.engine_revision==="hybrid-v1"&&engine==="hybrid-v2"&&prior.data.hybrid_v1_report===null;
   const fromV2=prior.data?.engine_revision==="hybrid-v2"&&engine==="hybrid-v3"&&prior.data.hybrid_v2_report===null;
   const archive=fromV2?"hybrid_v2_report":fromHybrid?"hybrid_v1_report":"previous_report";
   const upgrade=prior.data&&prior.data.status!=="claimed"&&(fromQwen||fromHybrid||fromV2);
   if(prior.data&&!upgrade)continue;
   let profileContext:Record<string,unknown>|undefined;
   if(engine==="hybrid-v3"||engine==="hybrid-v4"){
    const [profile,profileZones]=await Promise.all([
     admin.from("camera_profiles").select("id,version,environment_description,monitoring_goals,ignore_instructions").eq("id",frozen.profileId).eq("camera_id",camera).eq("organization_id",org).maybeSingle(),
     admin.from("camera_zones").select("id,name,zone_type,description").eq("camera_profile_id",frozen.profileId).eq("organization_id",org).limit(24)
    ]);
    if(profile.error||!profile.data||profileZones.error||!profileZones.data?.some(z=>z.id===clip.zone_id))continue;
    profileContext={version:profile.data.version,environment:String(profile.data.environment_description??"").slice(0,800),
     goals:profile.data.monitoring_goals,ignore:profile.data.ignore_instructions,
     zones:profileZones.data.map(z=>({name:String(z.name??"").slice(0,100),type:z.zone_type,description:String(z.description??"").slice(0,300),checkout:z.id===clip.zone_id}))};
   }
   if(engine==="hybrid-v4"&&overdueLunaEnabled(org)&&isOverdue(clip.ready_at))continue;
   const lease=randomUUID(),until=new Date(Date.now()+15*60000).toISOString();
   const values={clip_id:clip.id,agent_id:agent,organization_id:org,video_sha256:clip.content_sha256,zone_sha256:zoneHash,lease_id:lease,lease_until:until,status:"claimed",updated_at:now,engine_revision:engine,report:null};
   const signed=await admin.storage.from("pdv-sale-clips").createSignedUrl(org+"/"+camera+"/"+clip.id+".mp4",120);
   if(signed.error||!signed.data?.signedUrl)continue;
   const claimed=prior.data?await admin.from("pdv_local_inference_results").update({
      ...values,[archive]:{engineRevision:prior.data.engine_revision,status:prior.data.status,
       report:prior.data.report,videoSha256:prior.data.video_sha256,zoneSha256:prior.data.zone_sha256,updatedAt:prior.data.updated_at}
     }).eq("clip_id",clip.id).eq("agent_id",agent).eq("organization_id",org)
     .eq("status",prior.data.status).eq("lease_id",prior.data.lease_id).eq("engine_revision",prior.data.engine_revision).is(archive,null).select("clip_id").maybeSingle():
    await admin.from("pdv_local_inference_results").insert(values).select("clip_id").maybeSingle();
   if(claimed.error||!claimed.data)continue;
   return reply({ok:true,job:{clipId:clip.id,leaseId:lease,videoSha256:clip.content_sha256,zoneSha256:zoneHash,polygon,...(profileContext?{profileContext}:{}),byteSize:Number(clip.byte_size),url:signed.data.signedUrl}});
  }
  return reply({ok:true,job:null});
 }catch{return reply({ok:false,error:"unavailable"},503);}
}

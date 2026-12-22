import {BOM_PRECO_COUNTER_SCOPE,attendedSyndata} from "./syndata-counter-scope";
import {decisionsEnabled,tryDecision} from "./decisions";
import {legacyContextReceipt} from "./legacy-contextual-policy";
import OpenAI from "openai";
import {z} from "zod";
import {zodResponseFormat} from "openai/helpers/zod";
import {createHash} from "node:crypto";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {PDV_OPENAI_VISION_MODEL,estimatePdvOpenAiCostUsd} from "../vision/pdv-temporal-provider";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";
import {temporalVisualDigest} from "./temporal-session-executor";
import {parseStoredTemporalVisual} from "./temporal-storage";
import {authorizeTemporalIngestion,PDV_TEMPORAL_BUCKET} from "./temporal-ingestion";
import {resolveTemporalZone,sameTemporalZone,maskTemporalZoneImage} from "./temporal-zone";
import {mapTemporalFramesBounded} from "./temporal-bounded-frames";
import {loadContinuousCountingProfile,loadPdvMediaGeometry} from "./continuous-counting-profile";
import {loadSequentialVisualResolution} from "./sequential-visual-review";
import {describeUncorroborated,counterFailureReason,selectCounterReviewIndices,selectContinuousCounterReviewIndices,corroborateCounterReview,type CounterReviewSample} from "./counter-review-selection";

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
const jobSchema=z.object({clip_id:uuid,is_test:z.boolean(),source_digest:hash,source_video_sha256:hash,test_previous_zone_hash:hash});
const frameSchema=z.object({evidenceId:uuid,sha256:hash,storagePath:z.string().max(250),byteSize:z.number().int().min(8).max(262144)}).strict();
const makeOutput=(maxFrames:number)=>z.object({snapshots:z.array(z.object({frameNumber:z.number().int().min(1).max(maxFrames),visibleItems:z.number().int().min(1).max(100),confidence:z.number().min(0).max(1),groups:z.array(z.object({kind:maxFrames>12?z.enum(["packaged_item","bottle_or_can","produce","other_merchandise"]):z.enum(["packaged_item","bottle_or_can","produce"]),count:z.number().int().min(1).max(100)}).strict()).min(1).max(20)}).strict()).max(12)}).strict();
const output=makeOutput(12),continuousOutput=makeOutput(32);
export const COUNTER_REVIEW_PROMPT="Você é um contador visual de mercadorias. Cada imagem é um RECORTE INDEPENDENTE da superfície autorizada de um balcão. As áreas pretas mascaradas não são parte do balcão. Examine cada imagem separadamente em detalhe. Conte individualmente cada produto físico visível, inclusive produtos idênticos encostados. Para latas vistas de cima, conte UMA unidade para cada tampa de uma lata distinta; separe grupos por posição/aparência, por exemplo tampas de cores diferentes. Não agrupe objetos só porque são iguais. Conte também embalagens, garrafas e hortifrúti distintos visíveis. Não conte mãos, pessoas, celulares, cartões, chaves, sacolas vazias, recibos, terminais, equipamento fixo, sombras, reflexos, produto oculto ou fora do balcão. Não deduza quantidade da venda; você não recebe cupom. Não acompanhe trajetórias e não some imagens. Para cada quadro com mercadorias nítidas, informe frameNumber, grupos de unidades físicas que NÃO se sobrepõem (kind e count), total visibleItems igual à soma dos grupos e confiança. Prefira quadros com muitos produtos totalmente visíveis, conte da esquerda para direita e de cima para baixo, verificando cada tampa/embalagem; informe as contagens de todos os quadros claros, incluindo dois ou mais quadros que corroboram a maior quantidade, se realmente mostrarem essa quantidade. Não force concordância; omita quadros ambíguos. Não confunda contagem visível com produtos pagos/entregues. Retorne apenas o objeto estruturado.";
type Crop=CounterReviewSample&{dataUrl:string;pixels:Buffer};
const now=()=>new Date().toISOString();
const ONII_COUNTER_SCOPE={
 organizationId:"cfb8a0b6-795b-4e52-a655-e3650a0ac1be",
 moduleId:"c37e71aa-8dcb-4755-addf-34ca22230a9a",
 cameraId:"9c599c12-f640-42db-b39c-5d92df26a285",
 agentId:"e740cb61-1a45-4f06-b8ed-03fcea12b52f",
} as const;
/** Explicitly authorized pilots keep separate durable one-call permits.
 * Preserve the PDV Legal environment selection; no Agent or fiscal changes. */
export async function runPdvCounterReviewCycle(){
 const original=process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
 const [legacy,pilot,onii]=await Promise.all([
   (original===BOM_PRECO_COUNTER_SCOPE.organizationId||original===ONII_COUNTER_SCOPE.organizationId)?Promise.resolve({status:"off"}):runCounterReviewForOrganization(original).catch(()=>({status:"unavailable"})),
   runCounterReviewForOrganization(BOM_PRECO_COUNTER_SCOPE.organizationId).catch(()=>({status:"unavailable"})),
   runCounterReviewForOrganization(ONII_COUNTER_SCOPE.organizationId).catch(()=>({status:"unavailable"})),
 ]);
 return {status:original===ONII_COUNTER_SCOPE.organizationId?onii.status:original&&original!==BOM_PRECO_COUNTER_SCOPE.organizationId?legacy.status:pilot.status,bomPrecoStatus:pilot.status,oniiStatus:onii.status};
}
async function runCounterReviewForOrganization(org:string|undefined){
 if(!org||!uuid.safeParse(org).success||process.env.PDV_SALE_CLIPS_ENABLED!=="true"||process.env.PDV_TEMPORAL_API_ENABLED!=="true"||!process.env.OPENAI_API_KEY?.trim())return {status:"off"};
 const admin=createAdminClient();
 const claim=await admin.rpc("claim_pdv_counter_review",{p_org:org}).abortSignal(AbortSignal.timeout(15000));
 if(claim.error){console.warn("pdv_counter_claim_unavailable");return {status:"unavailable"};}
 if(!Array.isArray(claim.data)||!claim.data.length)return {status:"idle"};
 const parsedJob=jobSchema.safeParse(claim.data[0]);if(!parsedJob.success)return {status:"unavailable"};
 let stage="source";
 const job=parsedJob.data;let zoneHash:string|null=null,usage:Record<string,unknown>|null=null;
 const finish=async(count:number|null,snapshots:unknown[],reason:string|null)=>{
  const args={p_org:org,p_clip:job.clip_id,p_digest:job.source_digest,p_zone_hash:zoneHash,p_count:count,p_snapshots:snapshots,p_usage:usage,p_reason:reason};
  // A lost HTTP response must not trigger another model call. Re-send only
  // the already computed result, then verify the immutable source identity.
  for(let attempt=0;attempt<2;attempt++){
   const r=await admin.rpc("finish_pdv_counter_review",args).abortSignal(AbortSignal.timeout(12000));
   if(!r.error&&r.data===true)return true;
   if(!r.error)break;
  }
  const saved=await admin.from("pdv_counter_review_runs").select("state,finished_at,visible_items,reason,source_digest,source_video_sha256").eq("organization_id",org).eq("clip_id",job.clip_id).abortSignal(AbortSignal.timeout(8000)).maybeSingle();
  const row=saved.data;
  const confirmed=!saved.error&&!!row&&row.state!=="running"&&!!row.finished_at&&row.visible_items===count&&row.reason===reason&&row.source_digest===job.source_digest&&row.source_video_sha256===job.source_video_sha256;
  if(!confirmed)console.warn("pdv_counter_result_unavailable");
  return confirmed;
 };
 try{
  const [t,c]=await Promise.all([
   admin.from("pdv_temporal_sessions").select("sequence,frames,digest,visual,expires_at,state").eq("organization_id",org).eq("session_id",job.clip_id).eq("state","done").gt("expires_at",now()).abortSignal(AbortSignal.timeout(12000)).maybeSingle(),
   admin.from("pdv_sale_clips").select("id,camera_id,zone_id,branch_code,terminal_id,content_sha256,local_module_id,agent_id,sale_id,part_count,actual_duration_seconds").eq("organization_id",org).eq("id",job.clip_id).eq("status","ready").gt("expires_at",now()).abortSignal(AbortSignal.timeout(12000)).maybeSingle(),
  ]);
  if(t.error||c.error||!t.data||!c.data||t.data.digest!==job.source_digest||c.data.content_sha256!==job.source_video_sha256)throw new Error("counter_source_unavailable");
  const seq=pdvTemporalSequenceSchema.parse(t.data.sequence),visual=parseStoredTemporalVisual(t.data.visual);
  if(seq.sessionId!==job.clip_id||seq.organizationId!==org||seq.cameraId!==c.data.camera_id||seq.zoneId!==c.data.zone_id||seq.branchId!==c.data.branch_code||seq.terminalId!==String(c.data.terminal_id).toUpperCase()||temporalVisualDigest(seq)!==job.source_digest||visual.digest!==job.source_digest)throw new Error("counter_scope_mismatch");
  if(org===BOM_PRECO_COUNTER_SCOPE.organizationId&&(
   !attendedSyndata(org,c.data)||seq.localReceipt?.provider!=="syndata"||
   seq.localReceipt.moduleId!==c.data.local_module_id||seq.localReceipt.saleId!==c.data.sale_id
  ))throw new Error("counter_syndata_scope_mismatch");
  if(org===ONII_COUNTER_SCOPE.organizationId&&(
   c.data.camera_id!==ONII_COUNTER_SCOPE.cameraId||
   c.data.agent_id!==ONII_COUNTER_SCOPE.agentId||
   c.data.local_module_id!==ONII_COUNTER_SCOPE.moduleId||
   seq.localReceipt?.moduleId!==ONII_COUNTER_SCOPE.moduleId||seq.localReceipt?.provider!=="onii"||seq.localReceipt.saleId!==c.data.sale_id
  ))throw new Error("counter_onii_scope_mismatch");
  if(!await authorizeTemporalIngestion(admin,seq))throw new Error("counter_denied");
  const continuous=await loadContinuousCountingProfile(admin,seq);
  const mediaGeometry=continuous?await loadPdvMediaGeometry(admin,seq):undefined;
  stage="zone";
  const zone=await resolveTemporalZone(admin,seq,{expectedContext:visual.zoneContext});if(!zone)throw new Error("counter_zone_unavailable");
  zoneHash=zone.context.polygonHash;
  if(!sameTemporalZone(visual.zoneContext,zone.context)&&!(org!==BOM_PRECO_COUNTER_SCOPE.organizationId&&org!==ONII_COUNTER_SCOPE.organizationId&&job.is_test&&visual.zoneContext?.polygonHash===job.test_previous_zone_hash&&visual.zoneContext.profileId===zone.context.profileId&&visual.zoneContext.zoneId===zone.context.zoneId))throw new Error("counter_zone_changed");
  stage="frames";
  const manifest=z.array(frameSchema).min(2).max(64).parse(t.data.frames);
  if(manifest.length!==seq.frames.length||manifest.some((f,i)=>f.evidenceId!==seq.frames[i]!.evidenceId||f.storagePath!==org+"/"+job.clip_id+"/"+f.evidenceId+"/"+f.sha256+".jpg")||manifest.reduce((n,f)=>n+f.byteSize,0)>2500*1024)throw new Error("counter_manifest_invalid");
  const sharp=(await import("sharp")).default;
  const signal=AbortSignal.timeout(25000);
  const crops=await mapTemporalFramesBounded(manifest,6,signal,async(f,i,s)=>{
   const signed=await admin.storage.from(PDV_TEMPORAL_BUCKET).createSignedUrl(f.storagePath,60);
   if(signed.error||!signed.data)throw new Error("counter_storage_unavailable");
   const url=new URL(signed.data.signedUrl),base=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
   if(base.protocol!=="https:"||url.origin!==base.origin||!url.pathname.startsWith("/storage/v1/object/sign/"+PDV_TEMPORAL_BUCKET+"/"))throw new Error("counter_storage_scope");
   const response=await fetch(url,{signal:s,redirect:"error"});if(!response.ok||!response.body)throw new Error("counter_download_failed");
   const chunks:Buffer[]=[];let size=0;for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){size+=chunk.length;if(size>f.byteSize)throw new Error("counter_frame_size");chunks.push(Buffer.from(chunk));}
   const raw=Buffer.concat(chunks);
   if(raw.length!==f.byteSize||createHash("sha256").update(raw).digest("hex")!==f.sha256)throw new Error("counter_frame_digest");
   // Apply the same high-resolution authorized ROI as the first count.
   // Avoid JPEG re-encoding of the enlarged ROI in the continuous profile.
   if(continuous){
    const focused=await maskTemporalZoneImage(raw,zone,s,96*1024,true,true,mediaGeometry);
    const pixels=await sharp(focused).resize(32,32,{fit:"fill"}).removeAlpha().toColourspace("srgb").raw().toBuffer();
    if(s.aborted||pixels.length!==32*32*3)throw new Error("counter_crop_size");
    return {evidenceId:f.evidenceId,offsetMs:seq.frames[i]!.offsetMs,sha256:f.sha256,score:0,dataUrl:"data:image/png;base64,"+focused.toString("base64"),pixels} as Crop;
   }
   // Never send unmasked people, shelves or the other till. Crop AFTER masking.
   const masked=await maskTemporalZoneImage(raw,zone,s,262144),meta=await sharp(masked).metadata();
   const w=meta.width??0,h=meta.height??0;
   const bounds=[...zone.polygon,...(zone.additionalPolygons??[]).flat()];
   const x=Math.max(0,Math.floor(Math.min(...bounds.map(v=>v.x))*w)),y=Math.max(0,Math.floor(Math.min(...bounds.map(v=>v.y))*h));
   const right=Math.min(w,Math.ceil(Math.max(...bounds.map(v=>v.x))*w)),bottom=Math.min(h,Math.ceil(Math.max(...bounds.map(v=>v.y))*h));
   if(right-x<8||bottom-y<8)throw new Error("counter_crop_invalid");
   const cropped=await sharp(masked).extract({left:x,top:y,width:right-x,height:bottom-y}).png().toBuffer();
   const [pixels,jpeg]=await Promise.all([
    sharp(cropped).resize(32,32,{fit:"fill"}).removeAlpha().toColourspace("srgb").raw().toBuffer(),
    sharp(cropped).resize({width:640,height:640,fit:"inside"}).jpeg({quality:88}).toBuffer()
   ]);
   if(jpeg.length>262144||pixels.length!==32*32*3)throw new Error("counter_crop_size");
   return {evidenceId:f.evidenceId,offsetMs:seq.frames[i]!.offsetMs,sha256:f.sha256,score:0,dataUrl:"data:image/jpeg;base64,"+jpeg.toString("base64"),pixels} as Crop;
  });
  // The score only selects evidence, never estimates merchandise. Prefer
  // changes from the opening view that remain stable in a neighboring frame.
  stage="selection";
  const diff=(a:Buffer,b:Buffer)=>{let n=0;for(let i=0;i<a.length;i+=3){const d=Math.max(Math.abs(a[i]!-b[i]!),Math.abs(a[i+1]!-b[i+1]!),Math.abs(a[i+2]!-b[i+2]!));if(d>24)n+=Math.min(d,100);}return n;};
  const scored=crops.map((f,i)=>({...f,score:diff(f.pixels,crops[0]!.pixels)-0.7*Math.min(diff(f.pixels,crops[Math.max(0,i-1)]!.pixels),diff(f.pixels,crops[Math.min(crops.length-1,i+1)]!.pixels))}));
  const selected=(continuous?selectContinuousCounterReviewIndices(scored,32):selectCounterReviewIndices(scored,12)).map(i=>scored[i]!);
  if(!await authorizeTemporalIngestion(admin,seq)||!sameTemporalZone((await resolveTemporalZone(admin,seq,{expectedContext:visual.zoneContext}))?.context,zone.context))throw new Error("counter_zone_changed");
  stage="decision";
  let trial:Awaited<ReturnType<typeof tryDecision>>=null;
  if(!job.is_test&&c.data.local_module_id){
   const decision=await loadSequentialVisualResolution(admin,org,c.data.local_module_id,c.data.terminal_id,c.data.sale_id);
   if(decision?.matched){usage={providerCalls:0,status:"not_called"};await finish(null,[],"quantity_already_matched");return {status:"done"};}
   if(decisionsEnabled()&&decision&&!decision.matched&&continuous&&c.data.part_count===1&&seq.localReceipt?.saleId===c.data.sale_id){
    const scope={branchCode:seq.branchId,terminalId:seq.terminalId,saleId:c.data.sale_id};
    const moduleId=c.data.local_module_id;
    const receipt=async()=>{
     try{
      const r=await admin.from("agent_pdv_receipts").select("receipt,revision").eq("module_id",moduleId).eq("terminal_id",scope.terminalId)
       .eq("sale_id",scope.saleId).abortSignal(AbortSignal.timeout(1500)).maybeSingle();
      return r.error||!r.data?null:legacyContextReceipt(r.data.receipt,scope,createHash("sha256").update(JSON.stringify(r.data)).digest("hex"));
     }catch{return null;}
    };
    const before=await receipt();
    const duration=Date.parse(seq.endedAt)-Date.parse(seq.startedAt);
    if(before)trial=await tryDecision(admin,{org,camera:seq.cameraId,clip:job.clip_id,hash:job.source_video_sha256,flow:"counter",
     fiscal:before.fiscal,prior:decision.possibleItems,images:selected,frames:selected,duration,complete:Number(c.data.actual_duration_seconds)*1000>=duration});
    if(trial){
     if(!trial.active||!await authorizeTemporalIngestion(admin,seq)||!sameTemporalZone((await resolveTemporalZone(admin,seq,{expectedContext:visual.zoneContext}))?.context,zone.context))throw Error("counter_zone_changed");
     if(trial.accepted){
      if((await receipt())?.fiscal.revision!==before?.fiscal.revision)throw Error("counter_receipt_changed");
      usage={providerCalls:0,status:"not_called",source:"decisions_v1"};
      const saved=await finish(trial.accepted,trial.snapshots,null);
      // finish can acknowledge a stored review without publishing it to the sale.
      if(saved){
       const publication=await admin.from("pdv_counter_review_runs").select("published_at,visible_items")
        .eq("organization_id",org).eq("clip_id",job.clip_id).eq("source_digest",job.source_digest)
        .eq("source_video_sha256",job.source_video_sha256).eq("state","done")
        .abortSignal(AbortSignal.timeout(1200)).maybeSingle().then(r=>r.error?null:r.data,()=>null);
       await trial.compare(null,null,publication?.published_at?publication.visible_items:null);
      }
      return {status:saved?"done":"unavailable"};
     }
    }
   }
  }
  stage="provider";
  const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY,maxRetries:0,timeout:45000});
  const parts:OpenAI.Chat.Completions.ChatCompletionContentPart[]=selected.flatMap((f,i)=>[{type:"text" as const,text:"Quadro "+(i+1)},{type:"image_url" as const,image_url:{url:f.dataUrl,detail:"high" as const}}]);
  usage={provider:"openai",model:PDV_OPENAI_VISION_MODEL,providerCalls:1,status:"unknown"};
  const started=performance.now();
  const result=await client.chat.completions.create({model:PDV_OPENAI_VISION_MODEL,reasoning_effort:"low",max_completion_tokens:4096,stream:false,response_format:zodResponseFormat(continuous?continuousOutput:output,"pdv_independent_counter_review"),messages:[{role:"system",content:COUNTER_REVIEW_PROMPT+(continuous?" Em atendimento de passagem contínua, procure primeiro volumes separados pela posição, base, contorno e tampa, inclusive recipientes transparentes no balcão branco. Não confunda reflexos com mercadoria adicional. Conte um volume fechado ou conjunto embalado como um, e produtos parados já apresentados mesmo que não haja movimento entre quadros. Não inclua objetos preexistentes sem vínculo com atendimento. Não exija marca legível nem trajetória para contar o volume simultaneamente visível. Examine também os breves momentos em que cada mercadoria aparece antes de sair do balcão. Procure utensílios, copos, canecas, bacias, brinquedos, roupas e demais volumes comerciais sem embalagem, classificados como other_merchandise somente quando claramente vinculados à compra e sobre o balcão. Diferencie mercadorias de equipamentos fixos e objetos pessoais. Procure pares próximos de quadros distintos em que a mesma quantidade esteja claramente visível. Priorize até 12 quadros mais claros, incluindo pares; não force concordância. Não some produtos em momentos diferentes; esta conferência continua sendo apenas simultânea.":"")},{role:"user",content:parts}]},{timeout:45000,maxRetries:0});
  stage="result";
  const u=result.usage;
  usage={...usage,status:u?"known":"unknown",inputTokens:u?.prompt_tokens??null,outputTokens:u?.completion_tokens??null,cachedInputTokens:u?.prompt_tokens_details?.cached_tokens??null,estimatedCostUsd:u?estimatePdvOpenAiCostUsd(u.prompt_tokens,u.prompt_tokens_details?.cached_tokens??0,u.completion_tokens):null,latencyMs:Math.round(performance.now()-started),sampledFrames:selected.length};
  const answer=result.choices[0];let wire:unknown=null;try{if(answer?.finish_reason==="stop"&&answer.message.content)wire=JSON.parse(answer.message.content);}catch{}
  const checked=(continuous?continuousOutput:output).safeParse(wire);
  if(!checked.success){await trial?.compare(null);await finish(null,[],"provider_inconclusive");return {status:"inconclusive"};}
  const verified=corroborateCounterReview(checked.data.snapshots,selected,continuous);
  if(!await authorizeTemporalIngestion(admin,seq)||!sameTemporalZone((await resolveTemporalZone(admin,seq,{expectedContext:visual.zoneContext}))?.context,zone.context))throw new Error("counter_zone_changed");
  if(verified.count===null)usage={...usage,diagnosticsV1:describeUncorroborated(checked.data.snapshots,verified.snapshots.length)};
  await trial?.compare(verified.count);
  const saved=await finish(verified.count,verified.snapshots,verified.count===null?"no_corroboration":null);
  return {status:saved?(verified.count===null?"inconclusive":"done"):"unavailable"};
 }catch(error){
  await finish(null,[],counterFailureReason(error,stage)).catch(()=>false);
  return {status:"unavailable"};
 }
}

/** Existing independent attended-counter pass, now also callable for an
 * already authorized chronological sale-wide set. No fiscal data is supplied. */
export async function reviewContinuousSaleCounter(selected:readonly (CounterReviewSample&{dataUrl:string})[]){
 if(selected.length<2||selected.length>32)throw Error("counter_review_frame_limit");
 const client=new OpenAI({apiKey:process.env.OPENAI_API_KEY,maxRetries:0,timeout:45000});
 const parts:OpenAI.Chat.Completions.ChatCompletionContentPart[]=selected.flatMap((f,i)=>[{type:"text" as const,text:"Quadro "+(i+1)+", segundo "+(f.offsetMs/1000).toFixed(2)},{type:"image_url" as const,image_url:{url:f.dataUrl,detail:"high" as const}}]);
 const started=performance.now();
 try{
 const result=await client.chat.completions.create({model:PDV_OPENAI_VISION_MODEL,reasoning_effort:"low",max_completion_tokens:4096,stream:false,response_format:zodResponseFormat(continuousOutput,"pdv_independent_counter_review"),messages:[{role:"system",content:COUNTER_REVIEW_PROMPT+" Em atendimento de passagem contínua, procure primeiro volumes separados pela posição, base, contorno e tampa, inclusive recipientes transparentes no balcão branco. Não confunda reflexos com mercadoria adicional. Conte um volume fechado ou conjunto embalado como um, e produtos parados já apresentados mesmo que não haja movimento entre quadros. Não inclua objetos preexistentes sem vínculo com atendimento. Não exija marca legível nem trajetória para contar o volume simultaneamente visível. Examine também os breves momentos em que cada mercadoria aparece antes de sair do balcão. Procure utensílios, copos, canecas, bacias, brinquedos, roupas e demais volumes comerciais sem embalagem, classificados como other_merchandise somente quando claramente vinculados à compra e sobre o balcão. Diferencie mercadorias de equipamentos fixos e objetos pessoais. Procure pares próximos de quadros distintos em que a mesma quantidade esteja claramente visível. Priorize até 12 quadros mais claros, incluindo pares; não force concordância. Não some produtos em momentos diferentes; esta conferência continua sendo apenas simultânea."},{role:"user",content:parts}]},{timeout:45000,maxRetries:0});
 const u=result.usage,usage={provider:"openai",model:PDV_OPENAI_VISION_MODEL,providerCalls:1,status:u?"known":"unknown",inputTokens:u?.prompt_tokens??null,outputTokens:u?.completion_tokens??null,cachedInputTokens:u?.prompt_tokens_details?.cached_tokens??null,estimatedCostUsd:u?estimatePdvOpenAiCostUsd(u.prompt_tokens,u.prompt_tokens_details?.cached_tokens??0,u.completion_tokens):null,latencyMs:Math.round(performance.now()-started),sampledFrames:selected.length};
 const answer=result.choices[0];let wire:unknown=null;try{if(answer?.finish_reason==="stop"&&answer.message.content)wire=JSON.parse(answer.message.content);}catch{}
 const checked=continuousOutput.safeParse(wire);
 const verified=checked.success?corroborateCounterReview(checked.data.snapshots,selected,true):{count:null,snapshots:[]};
 return {count:verified.count,observation:verified.snapshots,usage};
 }catch{return {count:null,observation:null,usage:{providerCalls:1,status:"unknown",estimatedCostUsd:null,latencyMs:Math.round(performance.now()-started)}};}
}

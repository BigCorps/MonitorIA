import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
import {loadLocalCheckoutScopes,clipMatchesLocalCheckout,type LocalCheckoutScope} from "./local-checkout-scope";
import {loadIntegrationAssignmentGroups} from "./integration-assignment";
import {readV4Receipt} from "./local-pdv-v4-receipt";
import {v4FinalSchema,finalizeV4Sale,matchesPaidFiscalCount,type V4Final} from "./local-pdv-v4-policy";
import {describeLocalPdvCandidate} from "./sale-evidence-presentation";
import {multipartEnabled,multipartManifest,type MultipartClip} from "./multipart-v4-policy";

const count=z.number().int().min(1).max(100).nullable();
const pass=z.object({candidateCount:count,status:z.enum(["candidate","inconclusive","not_run"]),excludedObjects:z.unknown().optional()});
const report=z.object({tracks:pass,snapshots:pass,reviewRouting:z.object({needsComplement:z.boolean()}).optional()});
const lunaReport=z.object({firstCount:count,secondCount:count,description:z.string().max(5000).nullable().optional()});
export type LocalPdvPreview=Readonly<{
 status:"pending"|"candidate"|"inconclusive";
 multipart?:true;
 first:number|null;second:number|null;description:string;needsReview:boolean;
 luna?:{first:number|null;second:number|null};
 final?:V4Final;
}>;
type Clip=MultipartClip&Readonly<{ready_at:string|null}>;
/** Only sanitized preliminary values from the exact authorized clip.
 * Never substitute these for persisted official counts or trigger alerts. */
export async function loadLocalPdvPreviews(db:SupabaseClient,org:string,clips:readonly Clip[]):Promise<Map<string,LocalPdvPreview>>{
 const result=new Map<string,LocalPdvPreview>();
 try {
 const eligible=clips.filter(c=>c.status==="ready"&&!c.visual_submitted&&/^[a-f0-9]{64}$/.test(c.content_sha256??""));
 if(!eligible.length)return result;
 const workers=await db.from("pdv_local_inference_workers").select("agent_id,camera_id,luna_enabled,luna_review_percent,v4_enabled,v4_started_at")
  .eq("organization_id",org).eq("enabled",true).eq("dashboard_preview_enabled",true).in("camera_id",[...new Set(eligible.map(c=>c.camera_id))]);
 if(workers.error||!workers.data?.length)return result;
 const allowed=eligible.filter(c=>workers.data.some(w=>w.agent_id===c.agent_id&&w.camera_id===c.camera_id));
 if(!allowed.length)return result;
 // Reuse the exact active capture authorization, including legacy-shaped
 // bindings of official branches whose optional onboarding target is null.
 const groups=await loadIntegrationAssignmentGroups(db,org,[...new Set(allowed.map(c=>c.camera_id))]);
 const cameras=await db.from("cameras").select("id,site_id").eq("organization_id",org).in("id",[...new Set(allowed.map(c=>c.camera_id))]);
 if(cameras.error||!cameras.data)return result;
 const scopes=new Map<string,LocalCheckoutScope[]>();
 await Promise.all(cameras.data.map(async c=>{
  scopes.set(c.id,await loadLocalCheckoutScopes(db,org,c.id,c.site_id,groups[c.id]??[]));
 }));
 const scoped=allowed.filter(c=>clipMatchesLocalCheckout(scopes.get(c.camera_id)??[],c));
 if(!scoped.length)return result;
 const zones=await db.from("camera_zones").select("id,polygon,camera_profile_id").eq("organization_id",org).eq("zone_type","service").in("id",[...new Set(scoped.map(c=>c.zone_id))]);
 if(zones.error||!zones.data)return result;
 const hashes=new Map<string,string>();
 for(const zone of zones.data){
  const polygon=z.array(z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)})).min(3).max(24).safeParse(zone.polygon);
  if(polygon.success)hashes.set(zone.id,createHash("sha256").update(JSON.stringify({profile:zone.camera_profile_id,polygon:polygon.data.map(p=>[p.x,p.y])})).digest("hex"));
 }
 const multipart=new Map<string,ReturnType<typeof multipartManifest>>();
 for(const anchor of scoped.filter(c=>c.part_count>1&&c.part_index===0)){
  const parts=scoped.filter(c=>c.camera_id===anchor.camera_id&&c.branch_code===anchor.branch_code&&c.terminal_id===anchor.terminal_id&&c.sale_id===anchor.sale_id);
  const manifest=multipartManifest(parts);
  if(manifest)multipart.set(anchor.id,manifest);
 }
 const ids=scoped.map(c=>c.id);
 for(let i=0;i<ids.length;i+=60){
  const chunk=ids.slice(i,i+60);
  const [local,reviews]=await Promise.all([
   db.from("pdv_local_inference_results").select("clip_id,agent_id,video_sha256,zone_sha256,engine_revision,status,report,lease_until").eq("organization_id",org).in("clip_id",chunk),
   db.from("pdv_local_luna_reviews").select("clip_id,agent_id,video_sha256,zone_sha256,engine_revision,status,report,expires_at").eq("organization_id",org).in("clip_id",chunk)
  ]);
  if(local.error||!local.data)continue;
  const fiscal=new Map<string,Awaited<ReturnType<typeof readV4Receipt>>>();
  await Promise.all(scoped.filter(c=>chunk.includes(c.id)&&local.data?.some(r=>r.clip_id===c.id&&r.engine_revision==="hybrid-v4")&&workers.data?.some(w=>w.agent_id===c.agent_id&&w.camera_id===c.camera_id&&w.v4_enabled===true)).map(async c=>{
   fiscal.set(c.id,await readV4Receipt(db,{organizationId:org,branchCode:c.branch_code,terminalId:c.terminal_id,saleId:c.sale_id}));
  }));
  for(const clip of scoped.filter(c=>chunk.includes(c.id))){
   const zoneHash=hashes.get(clip.zone_id);if(!zoneHash)continue;
   const row=local.data.find(r=>r.clip_id===clip.id&&r.agent_id===clip.agent_id&&r.video_sha256===clip.content_sha256&&r.zone_sha256===zoneHash);
   const worker=workers.data.find(w=>w.agent_id===clip.agent_id&&w.camera_id===clip.camera_id);
   const eligibleNow=Date.parse(clip.expires_at)>Date.now()&&(!worker?.v4_enabled||
    (typeof clip.ready_at==="string"&&typeof worker.v4_started_at==="string"&&Date.parse(clip.ready_at)>=Date.parse(worker.v4_started_at)));
   if(!row||row.status==="claimed"){
    const waiting=eligibleNow&&(!row||Date.parse(row.lease_until??"")>Date.now());
    result.set(clip.id,{status:waiting?"pending":"inconclusive",first:null,second:null,
      description:waiting?"A análise das imagens está sendo preparada.":"A conferência não foi concluída. Confira o vídeo.",needsReview:!waiting});continue;
   }
   // Do not publish obsolete experimental revisions, even as current estimates.
   if(!["hybrid-v2","hybrid-v3","hybrid-v4"].includes(row.engine_revision)){
    result.set(clip.id,{status:"pending",first:null,second:null,description:"A venda aguarda a nova análise das imagens.",needsReview:false});continue;
   }
   const parsed=report.safeParse(row.report);
   if(!parsed.success){result.set(clip.id,{status:"inconclusive",first:null,second:null,description:"Não foi possível concluir a análise. Confira o vídeo.",needsReview:true});continue;}
   const first=parsed.data.tracks.status==="candidate"?parsed.data.tracks.candidateCount:null;
   const second=parsed.data.snapshots.status==="candidate"?parsed.data.snapshots.candidateCount:null;
   const review=(!reviews.error?reviews.data??[]:[]).find(r=>r.clip_id===clip.id&&r.agent_id===clip.agent_id&&r.video_sha256===clip.content_sha256&&r.zone_sha256===zoneHash&&r.engine_revision===row.engine_revision);
   const currentFiscal=fiscal.get(clip.id)?.fiscal;
   if(row.engine_revision==="hybrid-v4"&&worker?.v4_enabled===true&&currentFiscal&&matchesPaidFiscalCount(currentFiscal,first)){
    const final=finalizeV4Sale({fiscal:currentFiscal,independentCount:first,contextualRequired:false,contextualCount:null,receiptUnchanged:true,completeVideo:true});
    result.set(clip.id,{status:"candidate",first:null,second:null,description:final.summary,needsReview:false,final});continue;
   }
   const activeReview=review&&["reserved","running"].includes(review.status)&&Date.parse(review.expires_at)>Date.now();
   const waitingForReview=!review&&worker?.luna_enabled===true&&parsed.data.reviewRouting?.needsComplement===true&&Date.parse(row.lease_until??"")>Date.now();
   if(activeReview||waitingForReview){
    result.set(clip.id,{status:"pending",first:null,second:null,description:"A análise das imagens está sendo preparada.",needsReview:false});continue;
   }
   if(row.engine_revision==="hybrid-v4"){
    const final=v4FinalSchema.safeParse(review?.report?.final);
    if(worker?.v4_enabled===true&&final.success&&["completed","inconclusive"].includes(review?.status??"")&&fiscal.get(clip.id)?.fiscal.revision===final.data.fiscal.revision){
     result.set(clip.id,{status:final.data.state==="unverified"?"inconclusive":"candidate",first:null,second:null,description:final.data.summary,needsReview:final.data.state!=="compatible",final:final.data});continue;
    }
    result.set(clip.id,{status:"inconclusive",first:null,second:null,description:"A conferência final não está disponível. Confira o vídeo.",needsReview:true});continue;
   }
   const lr=lunaReport.safeParse(review?.status==="completed"?review.report:undefined);
   const luna=lr.success?{first:lr.data.firstCount,second:lr.data.secondCount}:undefined;
   result.set(clip.id,{status:first!==null&&second!==null?"candidate":"inconclusive",first,second,
    description:describeLocalPdvCandidate({engineRevision:row.engine_revision,tracks:{candidateCount:first,excludedObjects:parsed.data.tracks.excludedObjects},snapshots:{candidateCount:second,excludedObjects:parsed.data.snapshots.excludedObjects}})+(row.engine_revision==="hybrid-v3"&&lr.success&&lr.data.description?" Conferência de referência: "+lr.data.description:""),
    needsReview:first===null||second===null||first!==second||parsed.data.reviewRouting?.needsComplement===true||!!(luna&&(luna.first!==first||luna.second!==second)),...(luna?{luna}:{})});
  }
 }
 // Publish one final only for the complete, still-identical, authorized manifest.
 const anchors=[...multipart.keys()];
 for(let offset=0;offset<anchors.length;offset+=60){
  const chunk=anchors.slice(offset,offset+60);
  const rows=await db.from("pdv_v4_multipart_results").select("anchor_id,agent_id,camera_id,zone_id,manifest_sha256,zone_sha256,status,lease_until,final").eq("organization_id",org).in("anchor_id",chunk);
  if(rows.error||!rows.data)continue;
  for(const anchor of scoped.filter(c=>chunk.includes(c.id))){
   const manifest=multipart.get(anchor.id);if(!manifest)continue;
   const worker=workers.data.find(w=>w.agent_id===anchor.agent_id&&w.camera_id===anchor.camera_id);
   const row=rows.data.find(r=>r.anchor_id===anchor.id&&r.agent_id===anchor.agent_id&&r.camera_id===anchor.camera_id&&r.zone_id===anchor.zone_id&&r.manifest_sha256===manifest.manifestSha256&&r.zone_sha256===hashes.get(anchor.zone_id));
   const enabled=multipartEnabled(org)&&worker?.v4_enabled===true&&worker.luna_enabled===true&&worker.luna_review_percent===100;
   if(!row){
    const stale=rows.data.some(r=>r.anchor_id===anchor.id);
    if(enabled||stale)result.set(anchor.id,{multipart:true,status:enabled&&!stale?"pending":"inconclusive",first:null,second:null,
     description:enabled&&!stale?"Todos os vídeos estão disponíveis. Aguardando a análise conjunta da venda.":"A evidência da venda mudou; confira os vídeos.",needsReview:stale});
    continue;
   }
   const waiting=enabled&&["claimed","review_pending","reviewing"].includes(row.status)&&Date.parse(row.lease_until)>Date.now();
   const final=v4FinalSchema.safeParse(row.final);
   if(row.status==="completed"&&final.success){
    const fiscal=await readV4Receipt(db,{organizationId:org,branchCode:anchor.branch_code,terminalId:anchor.terminal_id,saleId:anchor.sale_id});
    if(fiscal?.fiscal.revision===final.data.fiscal.revision){
     result.set(anchor.id,{multipart:true,status:final.data.state==="unverified"?"inconclusive":"candidate",first:null,second:null,description:final.data.summary,needsReview:final.data.state!=="compatible",final:final.data});continue;
    }
   }
   result.set(anchor.id,{multipart:true,status:waiting?"pending":"inconclusive",first:null,second:null,
    description:waiting?"A análise conjunta de todos os trechos está em andamento.":"A conferência conjunta não foi concluída. Confira os vídeos.",needsReview:!waiting});
  }
 }
 }catch{/* Preview failure must never hide the fiscal record or video. */}
 return result;
}

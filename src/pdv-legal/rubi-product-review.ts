import {createHash} from "node:crypto";
import {z} from "zod";
import {uniqueKeys,type ObservationStore} from "./rubi-observation-wire";
import {reviewObservation,type ReviewScope,type ReviewEvent,type ReviewIngestion} from "./rubi-observation-review";

export const PRODUCT_MAX=4096;
export const PRODUCT_START=Date.parse("2026-12-30T00:00:00-03:00");
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const time=z.string().max(40).datetime({offset:true});
const anchor=z.object({
 agentEventId:z.string().uuid(),captureSessionId:z.string().uuid(),profileRevision:digest,
 frameId:z.string().min(1).max(200),frameDigest:digest,capturedAt:time,
}).strict();
const probe=z.object({version:z.literal(1),anchor,probe:z.literal(true)}).strict();
const frame=z.object({
 at:time,digest,confidence:z.number().finite().min(0).max(1),
 units:z.number().int().min(1).max(12).nullable(),
}).strict();
const angle=z.array(frame).length(3);
const wire=z.object({version:z.literal(1),anchor,frames:z.object({general:angle,checkout:angle}).strict()}).strict();
export type ProductSample=Readonly<{atMs:number;hands:number|null;counter:number|null;generalRead:boolean;checkoutRead:boolean}>;

export function productRequest(raw:string){
 try{
  if(!raw||Buffer.byteLength(raw)>PRODUCT_MAX||!uniqueKeys(raw))return null;
  const result=z.union([probe,wire]).safeParse(JSON.parse(raw));
  return result.success?result.data:null;
 }catch{return null;}
}

// Call with an authorized original and exact canonical event, never a client key.
// A new parent, scope, canonical event or session cannot inherit this result.
export function productContext(parent:string,s:ReviewScope,e:ReviewEvent,i:ReviewIngestion,session:string,now=Date.now()){
 if(e.profileVersion!==6||!(Date.parse(e.startedAt)>=PRODUCT_START)||!z.string().uuid().safeParse(session).success||
    !reviewObservation(parent,s,e,i,now))return null;
 const native=JSON.parse(parent) as {sourceRevision:string;samples:[string,string,string,string,string[],boolean][]};
 const ref=sha(["rubi-visual-v1",s.scopeDigest,session,e.id,e.analysisJobId,native.sourceRevision].join(":"));
 return {key:"visitas/produtos/v1/"+s.scopeDigest+"/"+ref+".json",i,native,from:Date.parse(e.startedAt),until:Date.parse(e.endedAt)};
}
type Bound=NonNullable<ReturnType<typeof productContext>>;

export function matchesProductAnchor(a:z.infer<typeof anchor>,c:Bound){
 const t=Date.parse(a.capturedAt),{i}=c;
 return a.agentEventId===i.agentEventId&&a.captureSessionId===i.captureSessionId&&a.profileRevision===i.profileRevision&&
  c.from<=t-1000&&t+1000<=c.until&&
  c.native.samples.some(([id,d,time,state])=>id===a.frameId&&d===a.frameDigest&&time===a.capturedAt&&state==="one_usable_zone_sample");
}

// Minimum visible support is two independent frames within one view. The
// station also requires matching categories, masks, clarity and context.
// No aggregation between cameras, events or segments and no exit inference.
export function productSample(raw:string,c:Bound):ProductSample|null{
 return productReading(raw,c)?.sample??null;
}
// Server-only frame provenance for this read. The persisted wire is unchanged.
export function productReading(raw:string,c:Bound){
 const input=productRequest(raw);
 if(!input||"probe" in input)return null;
 const {anchor:a,frames:{general,checkout}}=input;
 if(!matchesProductAnchor(a,c))return null;
 const atMs=Date.parse(a.capturedAt),frames=[...general,...checkout];
 if(!frames.length||new Set(frames.map(f=>f.digest)).size!==frames.length||
   [general,checkout].some(batch=>batch.some((f,j)=>{
     const t=Date.parse(f.at);
     return !(c.from<=t&&t<=c.until&&Math.abs(t-(atMs+(j-1)*1000))<=2);
   })))return null;
 const supported=(batch:typeof general)=>{
  const good=batch.filter(f=>f.confidence>=0.8&&f.units!==null);
  return good.find(x=>good.some(y=>x!==y&&x.units===y.units))?.units??null;
 };
 return {frames:input.frames,sample:{atMs,hands:supported(general),counter:supported(checkout),generalRead:!!general.length,checkoutRead:!!checkout.length}};
}

export async function persistProduct(raw:string,c:Bound,store:ObservationStore,authorize:()=>Promise<boolean>,signal:AbortSignal){
 if(!productSample(raw,c)||signal.aborted||!await authorize()||signal.aborted)return null;
 let found=await store.read(c.key,signal);
 if(!found){
  if(signal.aborted||!await authorize()||signal.aborted)return null;
  await store.cas(c.key,null,raw,signal);
  found=await store.read(c.key,signal);
 }
 if(found?.body!==raw||signal.aborted||!await authorize()||signal.aborted)return null;
 return {ok:true,kind:"product_review_only",receipt:sha(raw),sourceRelease:false};
}

// The second window belongs to one exact first reading, never just an event.
export function doorProductContext(ctx:Bound,primary:string):Bound{
 const ref=sha(["rubi-door-v1",ctx.key,sha(primary)].join("\0"));
 return {...ctx,key:ctx.key.slice(0,ctx.key.lastIndexOf("/")+1)+ref+".json"};
}

export function hasDistinctFrames(primary:string,follow:string){
 const a=productRequest(primary),b=productRequest(follow);
 if(!a||!b||"probe" in a||"probe" in b)return false;
 return new Set([...a.frames.general,...a.frames.checkout,...b.frames.general,...b.frames.checkout].map(f=>f.digest)).size===12;
}

export function sameProductAnchor(a:z.infer<typeof anchor>,b:z.infer<typeof anchor>){
 return a.frameId===b.frameId&&a.frameDigest===b.frameDigest&&a.capturedAt===b.capturedAt&&
  a.agentEventId===b.agentEventId&&a.captureSessionId===b.captureSessionId&&a.profileRevision===b.profileRevision;
}

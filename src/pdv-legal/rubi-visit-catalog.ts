/** Private catalog: one durable CAS slot per scope and visit, no implicit promotion,
 * no source-release receipt, no user-facing key. Authoritative inputs are obtained
 * from trusted server code, never an Agent payload or request body. */
import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import {visitObjectBinding,type ExpectedVisit,type VisitScope} from "./rubi-visit-r2-contract";
import type {AuthorizePlayback,IndexedClip,RubiPlaybackTarget} from "./rubi-visit-r2-playback";
const SHA=/^[a-f0-9]{64}$/, ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const BLOCK=65536,MAX=100*1024*1024,TTL=168*3600000;
const keys=["organization","unit","establishment","installation","camera","scope","repository"] as const;
const hash=(x:string)=>createHash("sha256").update(x,"utf8").digest("hex");
const valid=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&x.toLowerCase()!=="null";
const sha=(x:unknown):x is string=>typeof x==="string"&&SHA.test(x);
const check=(condition:unknown)=>{if(!condition)throw Error("rubi_catalog_unavailable");};
export type CatalogSlot=Readonly<{visitRef:string;viewVersion:string}>;
export type PublishAuthority=Readonly<{
 slot:CatalogSlot;revision:string;validUntilMs:number;kind:"verified_visit"|"approximate_window";
 // A server-held independently validated proof reference, not a closure journal hash.
 proofRef:string|null;expected:readonly [ExpectedVisit,ExpectedVisit];
}>;
export type ResolvePublication=(slot:CatalogSlot,signal:AbortSignal)=>Promise<PublishAuthority|null>;
export type ResolveRead=(target:RubiPlaybackTarget,signal:AbortSignal)=>Promise<
 Readonly<{principal:string;organization:string;slot:CatalogSlot;revision:string;proofRef:string;validUntilMs:number}>|null>;
export type ResolveApproximateRead=(target:RubiPlaybackTarget,signal:AbortSignal)=>Promise<
 Readonly<{principal:string;organization:string;slot:CatalogSlot;revision:string;proofRef:null;kind:"approximate_window";validUntilMs:number}>|null>;
export type ResolveRevocation=(slot:CatalogSlot,signal:AbortSignal)=>Promise<
 Readonly<{slot:CatalogSlot;revision:string}>|null>;
export type CatalogStore=Readonly<{
 // Null only for authoritative absence. Errors must throw; no cache or listing.
 read:(key:string,signal:AbortSignal)=>Promise<{etag:string;body:string}|null>;
 // Single object conditional creation/replacement. Never unconditional retry.
 cas:(key:string,previous:string|null,body:string,signal:AbortSignal)=>Promise<boolean>;
}>;
export type IndexObject=(e:ExpectedVisit,signal:AbortSignal)=>Promise<readonly string[]|null>;
type LiveRecord={
 v:1; state:"published"; slot:CatalogSlot; revision:string; kind:PublishAuthority["kind"];
 proofRef:string|null; pair:readonly [IndexedClip,IndexedClip]; publishedMs:number;
};
type Tombstone={v:1;state:"revoked";slot:CatalogSlot;revision:string;revokedMs:number;previousReceipt:string|null};
type RecordBody=LiveRecord|Tombstone;
type Receipt=Readonly<{state:RecordBody["state"];receipt:string;sourceRelease:false}>;
function slotValue(s:CatalogSlot):CatalogSlot{
 check(sha(s.visitRef)&&sha(s.viewVersion));return {visitRef:s.visitRef,viewVersion:s.viewVersion};
}
const sameSlot=(a:CatalogSlot,b:CatalogSlot)=>a.visitRef===b.visitRef&&a.viewVersion===b.viewVersion;
function scopesValue(scopes:readonly VisitScope[]){
 check(scopes.length===2&&scopes[0].camera!==scopes[1].camera);
 const clean=scopes.map(s=>{
  check(keys.every(k=>valid(s[k]))&&sha(s.scope));
  return {organization:s.organization,unit:s.unit,establishment:s.establishment,installation:s.installation,
   camera:s.camera,scope:s.scope,repository:s.repository};
 });
 check(["organization","unit","establishment","repository"].every(k=>clean[0][k as keyof VisitScope]===clean[1][k as keyof VisitScope]));
 return clean;
}
function expectedValue(e:ExpectedVisit,s:VisitScope,now:number):ExpectedVisit{
 const o=e.object;
 check(keys.every(k=>o[k]===s[k])&&valid(o.etag)&&sha(e.sha256)&&
  Number.isSafeInteger(e.byteSize)&&e.byteSize>0&&e.byteSize<=MAX&&
  [e.captureStartMs,e.captureEndMs,e.expiresMs,e.captureStartMs+TTL].every(Number.isSafeInteger)&&
  e.captureStartMs>0&&e.captureStartMs<e.captureEndMs&&e.captureEndMs<=now&&
  now<Math.min(e.expiresMs,e.captureStartMs+TTL));
 visitObjectBinding(o);
 return {object:{...s,visit:o.visit,object:o.object,generation:o.generation,etag:o.etag},
  sha256:e.sha256,byteSize:e.byteSize,captureStartMs:e.captureStartMs,captureEndMs:e.captureEndMs,expiresMs:e.expiresMs};
}
function authority(a:PublishAuthority,slot:CatalogSlot,scope:readonly VisitScope[],now:number){
 check(sameSlot(a.slot,slot)&&sha(a.revision)&&Number.isSafeInteger(a.validUntilMs)&&a.validUntilMs>now&&
  (a.kind==="verified_visit"?sha(a.proofRef):a.kind==="approximate_window"&&a.proofRef===null)&&a.expected.length===2);
 const x=expectedValue(a.expected[0],scope[0],now),y=expectedValue(a.expected[1],scope[1],now);
 check(x.object.visit===y.object.visit&&x.object.object!==y.object.object&&
   x.captureStartMs===y.captureStartMs&&x.captureEndMs===y.captureEndMs);
 return {slot,revision:a.revision,kind:a.kind,proofRef:a.proofRef,expected:[x,y] as const};
}
const fingerprint=(a:ReturnType<typeof authority>)=>JSON.stringify(a);
function makeClip(role:IndexedClip["role"],e:ExpectedVisit,blocks:readonly string[]):IndexedClip{
 check(Array.isArray(blocks)&&blocks.length===Math.ceil(e.byteSize/BLOCK)&&blocks.every(sha));
 return {role,expected:e,blocks:[...blocks]};
}
export function createRubiVisitCatalog(config:{enabled:boolean;scope:readonly VisitScope[];sealKey:Uint8Array},
 store:CatalogStore,index:IndexObject,clock:()=>number=Date.now){
 // The separately provisioned catalog seal key must never be an Agent/upload key.
 if(config.enabled!==true)return null;
 const scope=scopesValue(config.scope);
 check(config.sealKey instanceof Uint8Array&&config.sealKey.byteLength===32);
 const secret=Buffer.from(config.sealKey),prefix=hash("rubi-catalog-scope-v1\0"+JSON.stringify(scope));
 // Key does not contain user identifiers; one slot for visit, irrespective of view version.
 const keyFor=(s:CatalogSlot)=>"visitas/catalogo/v1/"+hash(prefix+"\0"+s.visitRef)+".json";
 const seal=(body:string)=>createHmac("sha256",secret).update("rubi-catalog-v1\0"+prefix+"\0"+body,"utf8").digest("hex");
 const encode=(r:RecordBody)=>{const body=JSON.stringify(r);return JSON.stringify({body,seal:seal(body)});};
 const receipt=(body:string)=>hash("rubi-catalog-receipt-v1\0"+body);
 const nowFn=()=>{let last=clock();return (signal:AbortSignal)=>{
   const n=clock();check(!signal.aborted&&Number.isSafeInteger(n)&&n>0&&n>=last);last=n;return n;
 };};
 async function read(slot:CatalogSlot,signal:AbortSignal){
  const v=await store.read(keyFor(slot),signal);if(!v)return null;
  check(/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/.test(v.etag)&&typeof v.body==="string"&&Buffer.byteLength(v.body)<=512*1024);
  const outer=JSON.parse(v.body);check(typeof outer.body==="string"&&sha(outer.seal));
  check(timingSafeEqual(Buffer.from(outer.seal,"hex"),Buffer.from(seal(outer.body),"hex")));
  const r=JSON.parse(outer.body) as RecordBody;
  check(r.v===1&&r.slot.visitRef===slot.visitRef&&sha(r.slot.viewVersion)&&sha(r.revision)&&
   (r.state==="published"||r.state==="revoked"));
  return {record:r,etag:v.etag,body:v.body,receipt:receipt(v.body)};
 }
 const output=(v:NonNullable<Awaited<ReturnType<typeof read>>>):Receipt=>
  ({state:v.record.state,receipt:v.receipt,sourceRelease:false});
 async function publish(slotInput:CatalogSlot,resolve:ResolvePublication,signal:AbortSignal):Promise<Receipt|null>{
  try{
   const slot=slotValue(slotInput),time=nowFn();
   const fresh=async()=>{time(signal);const a=await resolve(slot,signal);check(a);return authority(a!,slot,scope,time(signal));};
   const a=await fresh(),fp=fingerprint(a);
   const recheck=async()=>check(fingerprint(await fresh())===fp);
   const old=await read(slot,signal);
   if(old){
    const r=old.record;check(r.state==="published");
    if(r.state!=="published")return null;
    const t=time(signal);
    check(sameSlot(r.slot,slot)&&r.pair[0].role==="ordinary"&&r.pair[1].role==="onii"&&
      fingerprint({slot,revision:r.revision,kind:r.kind,proofRef:r.proofRef,
        expected:[expectedValue(r.pair[0].expected,scope[0],t),expectedValue(r.pair[1].expected,scope[1],t)] as const})===fp);
    makeClip("ordinary",r.pair[0].expected,r.pair[0].blocks);
    makeClip("onii",r.pair[1].expected,r.pair[1].blocks);
    await recheck();const again=await read(slot,signal);check(again?.body===old.body);await recheck();return output(old);
   }
   // Both clips are checked completely, from the same conditional reads that yield
   // the block index. No durable success exists after verification of only one angle.
   const first=await index(a.expected[0],signal);check(first);await recheck();
   const second=await index(a.expected[1],signal);check(second);await recheck();
   const r:LiveRecord={v:1,state:"published",slot,revision:a.revision,kind:a.kind,proofRef:a.proofRef,
    pair:[makeClip("ordinary",a.expected[0],first!),makeClip("onii",a.expected[1],second!)],publishedMs:time(signal)};
   const body=encode(r);
   check(Buffer.byteLength(body)<=512*1024);
   // Unknown outcome is intentionally not retried. Next invocation reads the slot.
   await store.cas(keyFor(slot),null,body,signal);
   const saved=await read(slot,signal);check(saved?.body===body);await recheck();
   return output(saved!);
  }catch{return null;}
 }
 async function revoke(slotInput:CatalogSlot,resolve:ResolveRevocation,signal:AbortSignal):Promise<Receipt|null>{
  try{
   const slot=slotValue(slotInput),time=nowFn();
   const fresh=async()=>{time(signal);const a=await resolve(slot,signal);time(signal);check(a&&sameSlot(a.slot,slot)&&sha(a.revision));return a!.revision;};
   const revision=await fresh(),old=await read(slot,signal);
   if(old){check(sameSlot(old.record.slot,slot));if(old.record.state==="revoked"){check(await fresh()===revision);return output(old);}}
   // Allow tombstone on absence: a concurrent obsolete publisher cannot recreate it.
   check(await fresh()===revision);
   const body=encode({v:1,state:"revoked",slot,revision,revokedMs:time(signal),previousReceipt:old?.receipt??null});
   await store.cas(keyFor(slot),old?.etag??null,body,signal);
   const saved=await read(slot,signal);check(saved?.body===body&&await fresh()===revision);
   return output(saved!);
  }catch{return null;}
 }
 /** This is the existing playback grant boundary. Approximate previews are
  * deliberately NOT issued as verified visits. No catalog row grants rights. */
 function authorizeKind(resolve:ResolveRead|ResolveApproximateRead,kind:PublishAuthority["kind"]):AuthorizePlayback{
  return async(target,signal)=>{
   try{
    const slot=slotValue(target),time=nowFn();
    const fresh=async()=>{time(signal);const a=await resolve(target,signal);const now=time(signal);
     check(a&&a.principal===target.principal&&a.organization===scope[0].organization&&sameSlot(a.slot,slot)&&
       sha(a.revision)&&(kind==="verified_visit"?sha(a.proofRef):a.proofRef===null&&"kind" in a&&a.kind==="approximate_window")&&Number.isSafeInteger(a.validUntilMs)&&a.validUntilMs>now);return a!;};
    const a=await fresh(),v=await read(slot,signal),r=v?.record;
    if(!r||r.state!=="published"||r.kind!==kind)return null;
    check(sameSlot(r.slot,slot)&&r.revision===a.revision&&r.proofRef===a.proofRef);
    check(r.pair.length===2&&r.pair[0].role==="ordinary"&&r.pair[1].role==="onii");
    const t=time(signal),pair=r.pair.map((c,i)=>makeClip(i===0?"ordinary":"onii",expectedValue(c.expected,scope[i],t),c.blocks)) as unknown as [IndexedClip,IndexedClip];
    const b=await fresh();check(b.revision===a.revision&&b.proofRef===a.proofRef);
    const next=await read(slot,signal);check(next?.body===v!.body);time(signal);
    return {principal:target.principal,...slot,revision:v!.receipt,validUntilMs:Math.min(a.validUntilMs,b.validUntilMs),pair};
   }catch{return null;}
  };
 }
 const authorizePlayback=(resolve:ResolveRead)=>authorizeKind(resolve,"verified_visit");
 // This is deliberately a separate authority entrypoint; it cannot promote
 // an approximate window to a verified visit.
 const authorizeApproximatePlayback=(resolve:ResolveApproximateRead,enabled:boolean):AuthorizePlayback=>
  enabled===true?authorizeKind(resolve,"approximate_window"):async()=>null;
 return {publish,revoke,authorizePlayback,authorizeApproximatePlayback};
}

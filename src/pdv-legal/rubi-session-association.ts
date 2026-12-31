/** Bind an independently verified pair to the existing operational session,
 * not a fabricated Onii sale. An operational session is only a review subject;
 * its status and timestamps alone NEVER certify a complete visit or payment. */
import {createHash,createPublicKey,verify} from "node:crypto";
import type {CatalogSlot,CatalogStore,ResolvePublication} from "./rubi-visit-catalog";
import type {RubiBindings} from "./rubi-visit-authority";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const domain="rubi-operational-session-association-v1\0";
const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const stamp=(v:unknown)=>typeof v==="string"&&/(?:Z|[+-]\d\d:\d\d)$/.test(v)?Date.parse(v):NaN;
const ttl=168*3600000;
export type SessionSnapshot=Readonly<{
 id:string;organizationId:string;siteId:string;cameraId:string;sessionType:string;status:string;
 startedAt:string;endedAt:string;chapterCount:number;probablePeopleCount:number;
 chapters:readonly Readonly<{chapterId:string;eventId:string;order:number;chapterType:string;profileId:string;
  profileVersion:number;startedAt:string;endedAt:string;eventType:string;humanVerdict:string|null}>[];
}>;
export type SessionAnchor=Readonly<{lookup:string;revision:string;fromMs:number;toMs:number}>;
export function rubiSessionAnchor(snapshot:SessionSnapshot,bindings:RubiBindings,entrance:string):SessionAnchor|null{
 try{
  const s=snapshot;
  if(![s.id,s.organizationId,s.siteId,s.cameraId].every(x=>typeof x==="string"&&UUID.test(x))||
   s.organizationId!==bindings.organizationId||s.siteId!==bindings.siteId||s.cameraId!==entrance||
   !["visitor_stay","customer_service"].includes(s.sessionType)||s.status!=="completed"||
   s.probablePeopleCount!==1||!Number.isSafeInteger(s.chapterCount)||s.chapterCount<1||s.chapterCount>128||
   s.chapters.length!==s.chapterCount)return null;
  const fromMs=stamp(s.startedAt),toMs=stamp(s.endedAt);
  if(![fromMs,toMs].every(Number.isSafeInteger)||fromMs<=0||toMs<=fromMs||toMs+ttl>8.64e15)return null;
  const ids=new Set<string>(),events=new Set<string>(),orders=new Set<number>();
  const rows=[...s.chapters].sort((a,b)=>a.order-b.order).map(c=>{
   const from=stamp(c.startedAt),to=stamp(c.endedAt);
   if(!UUID.test(c.chapterId)||!UUID.test(c.eventId)||ids.has(c.chapterId)||events.has(c.eventId)||
    !Number.isSafeInteger(c.order)||c.order<0||orders.has(c.order)||c.profileId!==bindings.cameras[0].profileId||
    !Number.isSafeInteger(c.profileVersion)||c.profileVersion<1||!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||
    from<fromMs||to>toMs||from>=to||c.humanVerdict==="irrelevant"||
    typeof c.chapterType!=="string"||!c.chapterType||c.chapterType.length>80||
    typeof c.eventType!=="string"||!c.eventType||c.eventType.length>80||
    c.humanVerdict!==null&&(typeof c.humanVerdict!=="string"||c.humanVerdict.length>80))throw Error("unavailable");
   ids.add(c.chapterId);events.add(c.eventId);orders.add(c.order);
   return [c.chapterId,c.eventId,c.order,c.chapterType,c.profileId,c.profileVersion,from,to,c.eventType,c.humanVerdict];
  });
  if(rows.some((row,i)=>row[5]!==rows[0]![5]||row[2]!==Number(rows[0]![2])+i))return null;
  const lookup=hash(domain+JSON.stringify([s.organizationId,s.siteId,entrance,s.id]));
  const revision=hash(domain+lookup+"\0"+JSON.stringify([s.sessionType,s.status,fromMs,toMs,s.chapterCount,rows]));
  return {lookup,revision,fromMs,toMs};
 }catch{return null;}
}
export type SessionAssociation=Readonly<{scopeDigest:string;lookup:string;sessionRevision:string;
 fromMs:number;toMs:number;slot:CatalogSlot;authorityRevision:string;issuedAtMs:number;untilMs:number;
 // No assertion about absence of a sale, app, loss or counts.
 subject:"operational_session"}>;
export function rubiSessionAssociationKey(scopeDigest:string,lookup:string){
 if(!SHA.test(scopeDigest)||!SHA.test(lookup))throw Error("rubi_association_unavailable");
 return "visitas/associacoes/v1/"+hash(domain+scopeDigest+"\0"+lookup)+".json";
}
export function readRubiSessionAssociation(wire:string,scopeDigest:string,anchor:SessionAnchor,keySpki:Uint8Array,now:number){
 try{
  if(!SHA.test(scopeDigest)||!SHA.test(anchor.lookup)||!SHA.test(anchor.revision)||keySpki.length!==44||
   Buffer.byteLength(wire)>8192||!Number.isSafeInteger(now))return null;
  const e=JSON.parse(wire);
  if(typeof e.body!=="string"||typeof e.signature!=="string"||!/^[a-f0-9]{128}$/.test(e.signature)||
   JSON.stringify({body:e.body,signature:e.signature})!==wire)return null;
  const key=createPublicKey({key:Buffer.from(keySpki),format:"der",type:"spki"});
  if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(domain+scopeDigest+"\0"+e.body),key,Buffer.from(e.signature,"hex")))return null;
  const a=JSON.parse(e.body) as SessionAssociation;
  if(JSON.stringify(a)!==e.body||Object.keys(a).length!==10||a.subject!=="operational_session"||
   a.scopeDigest!==scopeDigest||a.lookup!==anchor.lookup||a.sessionRevision!==anchor.revision||
   a.fromMs!==anchor.fromMs||a.toMs!==anchor.toMs||
   ![a.slot.visitRef,a.slot.viewVersion,a.authorityRevision].every(x=>typeof x==="string"&&SHA.test(x))||
   Object.keys(a.slot).length!==2||![a.fromMs,a.toMs,a.issuedAtMs,a.untilMs].every(Number.isSafeInteger)||
   a.fromMs<=0||a.toMs<=a.fromMs||a.issuedAtMs<a.toMs||a.issuedAtMs>now||a.untilMs<=now||a.untilMs>a.fromMs+ttl)return null;
  return {association:a,revision:hash(domain+e.body)};
 }catch{return null;}
}
/** Internal handoff for a signed, already qualified supplier. Exact original
 * interval in both cameras; same session key and explicit CAS, no overwrite of
 * a different signed relation. Session changes invalidate this revision. */
export async function commitRubiSessionAssociation(input:Readonly<{
 scopeDigest:string;anchor:SessionAnchor;wire:string;publicKeySpki:Uint8Array;
 previousAssociationRevision:string|null;
}>,store:CatalogStore,resolve:ResolvePublication,
 publish:(slot:CatalogSlot,resolve:ResolvePublication,signal:AbortSignal)=>Promise<{state:string;receipt:string;sourceRelease:false}|null>,
 recheck:(signal:AbortSignal)=>Promise<boolean>,signal:AbortSignal,clock=Date.now){
 try{
  let last=0;
  const now=()=>{const t=clock();if(signal.aborted||!Number.isSafeInteger(t)||t<=0||t<last)throw Error("unavailable");last=t;return t;};
  const {scopeDigest:sd,anchor,wire,publicKeySpki,previousAssociationRevision:previous}=input;
  if(previous!==null&&!SHA.test(previous))return null;
  const signed=readRubiSessionAssociation(wire,sd,anchor,publicKeySpki,now());if(!signed)return null;
  const a=signed.association,key=rubiSessionAssociationKey(sd,anchor.lookup);
  const live=async(active:AbortSignal)=>!active.aborted&&now()<a.untilMs&&await recheck(active)&&now()<a.untilMs;
  const read=async()=>{const row=await store.read(key,signal);
   if(row&&!/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/.test(row.etag))throw Error("unavailable");return row;};
  const same=(x:CatalogSlot,y:CatalogSlot)=>x.visitRef===y.visitRef&&x.viewVersion===y.viewVersion;
  const fresh:ResolvePublication=async(slot,active)=>{
   if(!same(slot,a.slot)||!await live(active))return null;
   const p=await resolve(slot,active);
   return p&&same(p.slot,a.slot)&&p.kind==="verified_visit"&&p.revision===a.authorityRevision&&
    typeof p.proofRef==="string"&&SHA.test(p.proofRef)&&p.validUntilMs>=a.untilMs&&p.expected.length===2&&
    p.expected.every(e=>e.object.visit===a.slot.visitRef&&e.captureStartMs===a.fromMs&&
      e.captureEndMs===a.toMs&&e.expiresMs>=a.untilMs)?p:null;
  };
  function acceptable(row:Awaited<ReturnType<typeof read>>){
   if(!row)return previous===null;
   if(row.body===wire)return true;
   if(previous===null)return false;
   // Decode only to supply the old anchor to the signature verifier. Never
   // authorize or trust fields from that unverified parse.
   const v=JSON.parse(JSON.parse(row.body).body) as SessionAssociation;
   const old=readRubiSessionAssociation(row.body,sd,{lookup:anchor.lookup,revision:v.sessionRevision,
     fromMs:v.fromMs,toMs:v.toMs},publicKeySpki,now());
   return !!old&&old.revision===previous&&a.issuedAtMs>old.association.issuedAtMs;
  }
  if(!await live(signal))return null;
  const before=await read();if(!acceptable(before)||!await fresh(a.slot,signal))return null;
  const receipt=await publish(a.slot,fresh,signal);
  if(!receipt||receipt.state!=="published"||!SHA.test(receipt.receipt)||receipt.sourceRelease!==false||!await fresh(a.slot,signal))return null;
  const current=await read();
  if(current?.etag!==before?.etag||current?.body!==before?.body||!acceptable(current))return null;
  if(current?.body!==wire&&!await store.cas(key,current?.etag??null,wire,signal))return null;
  const saved=await read();
  if(saved?.body!==wire||!await fresh(a.slot,signal))return null;
  return {kind:"verified_visit" as const,receipt:receipt.receipt,associationRevision:signed.revision,sourceRelease:false as const};
 }catch{return null;}
}

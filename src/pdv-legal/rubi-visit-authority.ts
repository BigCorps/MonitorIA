/** Independent authority for Rubi pairs. No private signing key, no minting from
 * a recorder journal, no request-supplied grant. Signed decisions are produced
 * only by the separately qualified authority, then imported into a CAS slot. */
import {createHash,createPublicKey,verify} from "node:crypto";
import {visitObjectBinding,type ExpectedVisit,type VisitScope} from "./rubi-visit-r2-contract";
import type {CatalogSlot,CatalogStore,PublishAuthority,ResolvePublication,ResolveRead,ResolveApproximateRead,ResolveRevocation} from "./rubi-visit-catalog";
const SHA=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/,TTL=168*3600000,MAX=64*1024;
const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const ok=(b:unknown)=>{if(!b)throw Error("rubi_authority_unavailable");};
const sha=(b:unknown):b is string=>typeof b==="string"&&SHA.test(b);
const valid=(b:unknown):b is string=>typeof b==="string"&&ID.test(b)&&b.toLowerCase()!=="null";
const int=(b:unknown):b is number=>Number.isSafeInteger(b);
const same=(a:CatalogSlot,b:CatalogSlot)=>a.visitRef===b.visitRef&&a.viewVersion===b.viewVersion;
export type RubiBindings=Readonly<{
 // Absent only on the legacy Onii pilot. Explicit profiles have a separate
 // signed namespace even for that same provider and module.
 provider?:string;
 organizationId:string;siteId:string;moduleId:string;branchCode:string;terminalId:string;zoneId:string;zonePolygonHash:string;
 cameras:readonly [Readonly<{agentId:string;profileId:string;planCode:string}>,Readonly<{agentId:string;profileId:string;planCode:"intensive"}>];
}>;
const fields=["organization","unit","establishment","installation","camera","scope","repository"] as const;
export function authorityScopeDigest(scope:readonly VisitScope[],bindings:RubiBindings){
 ok(scope.length===2&&scope[0].camera!==scope[1].camera&&scope.every(s=>fields.every(k=>valid(s[k]))&&sha(s.scope)&&UUID.test(s.camera)&&
  s.organization===bindings.organizationId)&&scope[0].unit===scope[1].unit&&scope[0].establishment===scope[1].establishment&&scope[0].repository===scope[1].repository);
 ok([bindings.organizationId,bindings.siteId,bindings.moduleId,bindings.zoneId].every(v=>UUID.test(v))&&sha(bindings.zonePolygonHash)&&
  /^[a-z0-9][a-z0-9_-]{0,29}$/.test(bindings.branchCode)&&/^[1-9]\d{0,9}$/.test(bindings.terminalId)&&
  bindings.cameras.length===2&&bindings.cameras.every(b=>UUID.test(b.agentId)&&UUID.test(b.profileId)&&valid(b.planCode))&&bindings.cameras[1].planCode==="intensive");
 const provider=bindings.provider;
 ok(provider===undefined||typeof provider==="string"&&/^[a-z][a-z0-9_-]{0,39}$/.test(provider));
 return hash("rubi-authority-scope-v1\0"+JSON.stringify([
  scope.map(s=>fields.map(k=>s[k])),bindings.organizationId,bindings.siteId,bindings.moduleId,bindings.branchCode,bindings.terminalId,bindings.zoneId,bindings.zonePolygonHash,
  bindings.cameras.map(c=>[c.agentId,c.profileId,c.planCode]),...(provider===undefined?[]:[provider])
 ]));
}
type ProofAngle=Readonly<{camera:string;clipBinding:string;sourceManifestSha256:string;frameEvidenceSha256:string;anchorSha256:string;
 firstMs:number;lastExclusiveMs:number;maxGapMs:number;maxClockErrorMs:number}>;
type CivilProof=Readonly<{kind:"civil_frame_chain_v1";visitIdentity:string;angles:readonly [ProofAngle,ProofAngle]}>;
type Base={v:1;scopeDigest:string;slot:CatalogSlot;issuedAtMs:number;previousRevision:string|null};
type Active=Base&{state:"active";kind:"verified_visit"|"approximate_window";validUntilMs:number;expected:readonly [ExpectedVisit,ExpectedVisit];civil:CivilProof|null};
type Revoked=Base&{state:"revoked"};
type Decision=Active|Revoked;
type Validated={decision:Decision;revision:string;proofRef:string|null;body:string};
export type CheckBinding=(a:PublishAuthority,signal:AbortSignal)=>Promise<number|null>;
export type CheckPrincipal=(principal:string,signal:AbortSignal)=>Promise<number|null>;
const domain="rubi-independent-authority-v1\0";
/** Wire format is exact canonical JSON text and detached Ed25519 signature.
 * Export only the digest, not keys or evidence, to consumers. */
export function createRubiVisitAuthority(config:{enabled:boolean;scope:readonly VisitScope[];bindings:RubiBindings;publicKeySpki:Uint8Array},
 store:CatalogStore,checkBinding:CheckBinding,checkPrincipal:CheckPrincipal,clock:()=>number=Date.now){
 if(config.enabled!==true)return null;
 const scope=structuredClone(config.scope),bindings=structuredClone(config.bindings);
 const sd=authorityScopeDigest(scope,bindings);
 ok(config.publicKeySpki instanceof Uint8Array&&config.publicKeySpki.byteLength===44);
 const key=createPublicKey({key:Buffer.from(config.publicKeySpki),format:"der",type:"spki"});
 ok(key.asymmetricKeyType==="ed25519");
 const slotValue=(s:CatalogSlot)=>{ok(sha(s.visitRef)&&sha(s.viewVersion));return {visitRef:s.visitRef,viewVersion:s.viewVersion};};
 const objectKey=(s:CatalogSlot)=>"visitas/autoridade/v1/"+hash(sd+"\0"+s.visitRef)+".json";
 function validateEnvelope(raw:string,slot:CatalogSlot,now:number):Validated{
  ok(typeof raw==="string"&&Buffer.byteLength(raw)<=MAX);
  const e=JSON.parse(raw);ok(typeof e.body==="string"&&typeof e.signature==="string"&&/^[a-f0-9]{128}$/.test(e.signature));
  ok(JSON.stringify({body:e.body,signature:e.signature})===raw);
  ok(verify(null,Buffer.from(domain+sd+"\0"+e.body),key,Buffer.from(e.signature,"hex")));
  const d=JSON.parse(e.body) as Decision;
  ok(JSON.stringify(d)===e.body&&d.v===1&&d.scopeDigest===sd&&same(d.slot,slot)&&int(d.issuedAtMs)&&d.issuedAtMs>0&&d.issuedAtMs<=now&&
   (d.previousRevision===null||sha(d.previousRevision)));
  const revision=hash(domain+sd+"\0"+e.body);
  if(d.state==="revoked"){ok(Object.keys(d).length===6);return {decision:d,revision,proofRef:null,body:raw};}
  ok(d.state==="active"&&d.previousRevision===null&&int(d.validUntilMs)&&d.validUntilMs>d.issuedAtMs&&d.expected.length===2);
  const pair=d.expected;
  for(let i=0;i<2;i++){
   const x=pair[i],s=scope[i],o=x.object;
   ok(fields.every(k=>o[k]===s[k])&&o.visit===slot.visitRef&&valid(o.etag)&&sha(x.sha256)&&int(x.byteSize)&&x.byteSize>0&&x.byteSize<=100*1024*1024&&
    [x.captureStartMs,x.captureEndMs,x.expiresMs,x.captureStartMs+TTL].every(int)&&x.captureStartMs>0&&x.captureEndMs>x.captureStartMs&&
    x.captureEndMs<=d.issuedAtMs&&x.expiresMs>x.captureEndMs&&d.validUntilMs<=Math.min(x.expiresMs,x.captureStartMs+TTL));
   visitObjectBinding(o);
  }
  ok(pair[0].object.object!==pair[1].object.object&&pair[0].captureStartMs===pair[1].captureStartMs&&pair[0].captureEndMs===pair[1].captureEndMs);
  let proofRef:string|null=null;
  if(d.kind==="approximate_window")ok(d.civil===null);
  else{
   const c=d.civil;
   ok(d.kind==="verified_visit"&&c?.kind==="civil_frame_chain_v1"&&c.visitIdentity===slot.visitRef&&c.angles.length===2);
   // The independent signer has to attest actual frame evidence and anchors;
   // never accept the previous observable-close journal as civil proof.
   for(let i=0;i<2;i++){
    const f=c!.angles[i],p=pair[i];
    ok(f.camera===p.object.camera&&f.clipBinding===visitObjectBinding(p.object)&&
     [f.sourceManifestSha256,f.frameEvidenceSha256,f.anchorSha256].every(sha)&&
     [f.firstMs,f.lastExclusiveMs,f.maxGapMs,f.maxClockErrorMs].every(int)&&
     f.firstMs===p.captureStartMs&&f.lastExclusiveMs===p.captureEndMs&&
     f.maxGapMs>=0&&f.maxGapMs<=500&&f.maxClockErrorMs>=0&&f.maxClockErrorMs<=500);
   }
   proofRef=hash("rubi-civil-proof-v1\0"+revision+"\0"+JSON.stringify(c));
  }
  return {decision:d,revision,proofRef,body:raw};
 }
 const timer=()=>{let prev=clock();return(s:AbortSignal)=>{const n=clock();ok(!s.aborted&&int(n)&&n>=prev&&n>0);prev=n;return n;};};
 async function read(slot:CatalogSlot,signal:AbortSignal,time:ReturnType<typeof timer>){
  time(signal);const row=await store.read(objectKey(slot),signal);const now=time(signal);
  if(!row)return null;
  ok(/^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/.test(row.etag));
  return {...validateEnvelope(row.body,slot,now),etag:row.etag};
 }
 function active(v:Validated|null,now:number):PublishAuthority|null{
  const d=v?.decision;if(!v||d?.state!=="active"||now>=d.validUntilMs)return null;
  return {slot:d.slot,revision:v.revision,kind:d.kind,proofRef:v.proofRef,validUntilMs:d.validUntilMs,expected:d.expected};
 }
 /** Internal signer-import path only. No signing operation, no public route,
  * no overwrite of an active decision. Revocation is irreversible here. */
 async function acceptSignedDecision(slotInput:CatalogSlot,wire:string,signal:AbortSignal){
  try{
   const slot=slotValue(slotInput),time=timer(),next=validateEnvelope(wire,slot,time(signal));
   const old=await read(slot,signal,time);
   if(old?.body===wire)return {revision:old.revision,state:old.decision.state};
   if(next.decision.state==="active"){
    ok(!old&&active(next,time(signal)));
   }else{
    ok(old?.decision.state!=="revoked"&&next.decision.previousRevision===(old?.revision??null)&&
     (!old||next.decision.issuedAtMs>=old.decision.issuedAtMs));
   }
   await store.cas(objectKey(slot),old?.etag??null,wire,signal);
   const saved=await read(slot,signal,time);ok(saved?.body===wire);
   return {revision:next.revision,state:next.decision.state};
  }catch{return null;}
 }
 /** Re-read the durable authority after live entitlement validation. Neither
  * the catalog nor storage possession creates permission. */
 async function resolve(slotInput:CatalogSlot,signal:AbortSignal,principal?:string):Promise<PublishAuthority|null>{
  try{
   const slot=slotValue(slotInput),time=timer(),first=await read(slot,signal,time);
   const a=active(first,time(signal));if(!a)return null;
   let userUntil=Number.MAX_SAFE_INTEGER;
   if(principal!==undefined){const u=await checkPrincipal(principal,signal);ok(int(u)&&u>time(signal));userUntil=u!;}
   const until=await checkBinding(a,signal);ok(int(until)&&until>time(signal));
   const again=await read(slot,signal,time);ok(again?.body===first?.body);
   const validUntilMs=Math.min(a.validUntilMs,until!,userUntil);
   ok(validUntilMs>time(signal));
   return {...a,validUntilMs};
  }catch{return null;}
 }
 const publication:ResolvePublication=(slot,signal)=>resolve(slot,signal);
 const reading:ResolveRead=async(target,signal)=>{
  const a=await resolve(target,signal,target.principal);
  return a?.kind==="verified_visit"&&a.proofRef?{principal:target.principal,organization:bindings.organizationId,
   slot:a.slot,revision:a.revision,proofRef:a.proofRef,validUntilMs:a.validUntilMs}:null;
 };
 const readingApproximate:ResolveApproximateRead=async(target,signal)=>{
  const a=await resolve(target,signal,target.principal);
  return a?.kind==="approximate_window"&&a.proofRef===null?{principal:target.principal,organization:bindings.organizationId,
   slot:a.slot,revision:a.revision,kind:"approximate_window",proofRef:null,validUntilMs:a.validUntilMs}:null;
 };
 const revocation:ResolveRevocation=async(slotInput,signal)=>{
  try{const slot=slotValue(slotInput),v=await read(slot,signal,timer());return v?.decision.state==="revoked"?{slot,revision:v.revision}:null;}catch{return null;}
 };
 return {acceptSignedDecision,publication,reading,readingApproximate,revocation};
}

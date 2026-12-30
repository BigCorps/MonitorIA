/** Conservative Onii preview projection. The existing recovery planner chooses
 * the interval. The fiscal row is already loaded under the authorized module.
 * Neither the fiscal ID nor this estimate becomes a proved visit. */
import {createHash,createPrivateKey,createPublicKey,sign,type KeyObject} from "node:crypto";
import {rubiFiscalAnchor,readRubiAssociation,rubiAssociationKey,type PanelAssociation} from "./rubi-panel-association";
import {visitObjectBinding,visitObjectKey,type ExpectedVisit,type VisitScope} from "./rubi-visit-r2-contract";
import type {RubiBindings} from "./rubi-visit-authority";
import type {PdvMonitoringSale} from "./monitoring-sales";
import type {CatalogSlot,CatalogStore,PublishAuthority} from "./rubi-visit-catalog";

const h=(v:unknown)=>createHash("sha256").update(JSON.stringify(v),"utf8").digest("hex");
const sha=/^[a-f0-9]{64}$/,etag=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const TTL=7*86400000;
type Window={saleId:string;start:string;end:string;contextOnly?:true};
export type PairClipInput={sha256:string;byteSize:number;durationSeconds:number;etag?:string};
type Projection={fiscal:NonNullable<ReturnType<typeof rubiFiscalAnchor>>;slot:CatalogSlot;expected:[ExpectedVisit,ExpectedVisit]};
export function projectRubiPreview(org:string,sale:PdvMonitoringSale,bindings:RubiBindings,scope:readonly VisitScope[],
 window:Window,clips:readonly PairClipInput[],now:number,complete:boolean):Projection|null{
 try{
  if(scope.length!==2||scope[0].camera===scope[1].camera||scope.some(s=>s.organization!==org)||clips.length!==2||clips[0].sha256===clips[1].sha256)return null;
  const f=rubiFiscalAnchor(org,sale,bindings,scope[1].camera);
  const start=Date.parse(window.start),end=Date.parse(window.end);
  if(!f||sale.localReceipt?.saleId!==window.saleId||!Number.isSafeInteger(now)||start!==f.atMs-130000||end!==f.atMs+10000||
   end>now||start+TTL<=now||clips.some(c=>!sha.test(c.sha256)||!Number.isSafeInteger(c.byteSize)||c.byteSize<10000||c.byteSize>100*1024*1024||
    !Number.isFinite(c.durationSeconds)||Math.abs(c.durationSeconds-140)>3||(complete?!c.etag||!etag.test(c.etag):c.etag!==undefined)))return null;
  const visitRef=h(["rubi-approximate-window-slot-v1",f.lookup,f.revision,start,end]);
  // A different generation cannot replace the committed slot by retrying.
  const viewVersion=h(["rubi-approximate-window-view-v1",visitRef,clips.map(c=>[c.sha256,c.byteSize])]);
  const expected=scope.map((s,i)=>({object:{...s,visit:visitRef,object:h(["rubi-pair-clip-v1",viewVersion,s.camera]),
   generation:h(["rubi-pair-generation-v1",viewVersion,s.camera,clips[i].sha256]),etag:clips[i].etag??"staging"},
   sha256:clips[i].sha256,byteSize:clips[i].byteSize,captureStartMs:start,captureEndMs:end,expiresMs:start+TTL})) as [ExpectedVisit,ExpectedVisit];
  return {fiscal:f,slot:{visitRef,viewVersion},expected};
 }catch{return null;}
}
export function rubiPreviewUploadPlan(p:Projection){
 return {kind:"approximate_window" as const,window:{startMs:p.expected[0].captureStartMs,endMs:p.expected[0].captureEndMs},
  clips:p.expected.map(e=>({key:visitObjectKey(e.object),binding:visitObjectBinding(e.object),generation:e.object.generation,sha256:e.sha256,byteSize:e.byteSize}))};
}
export function rubiPilotSigner(pkcs8Hex:string,publicKeySpki:Uint8Array):KeyObject|null{
 try{
  if(!/^[a-f0-9]{96}$/.test(pkcs8Hex))return null;
  const k=createPrivateKey({key:Buffer.from(pkcs8Hex,"hex"),format:"der",type:"pkcs8"});
  return k.asymmetricKeyType==="ed25519"&&createPublicKey(k).export({format:"der",type:"spki"}).equals(Buffer.from(publicKeySpki))?k:null;
 }catch{return null;}
}
function signed(domain:string,sd:string,body:unknown,key:KeyObject){
 const b=JSON.stringify(body);return JSON.stringify({body:b,signature:sign(null,Buffer.from(domain+"\0"+sd+"\0"+b),key).toString("hex")});
}
type AuthorityPort={
 publication:(s:CatalogSlot,signal:AbortSignal)=>Promise<PublishAuthority|null>;
 acceptSignedDecision:(s:CatalogSlot,wire:string,signal:AbortSignal)=>Promise<{revision:string;state:string}|null>;
};
type CatalogPort={publish:(slot:CatalogSlot,resolve:AuthorityPort["publication"],signal:AbortSignal)=>Promise<{state:string;receipt:string;sourceRelease:false}|null>};
/** Catalog publication and association CAS, not a source release. No signing
 * of verified_visit on this path. Authority replay must match both objects;
 * a partially published attempt may resume, never replace another revision. */
export async function publishRubiPreview(input:{projection:Projection;scopeDigest:string;key:KeyObject;publicKeySpki:Uint8Array},
 authority:AuthorityPort,catalog:CatalogPort,associations:CatalogStore,recheck:()=>Promise<boolean>,signal:AbortSignal,clock=Date.now){
 try{
  const {projection:p,scopeDigest:sd,key}=input;
  const now=clock(),until=p.expected[0].expiresMs;
  const valid=()=>!signal.aborted&&clock()<until;
  if(!valid()||!await recheck())return null;
  const associationKey=rubiAssociationKey(sd,p.fiscal.lookup);
  // A fiscal correction or different pair cannot create a second catalog
  // behind an occupied association. Leave it pending for explicit revocation.
  const pre=await associations.read(associationKey,signal);
  if(pre){
   const x=readRubiAssociation(pre.body,sd,p.fiscal.lookup,input.publicKeySpki,clock())?.association;
   if(!x||x.kind!=="approximate_window"||x.fiscalRevision!==p.fiscal.revision||x.atMs!==p.fiscal.atMs||
    x.slot.visitRef!==p.slot.visitRef||x.slot.viewVersion!==p.slot.viewVersion||x.untilMs!==until)return null;
  }
  const matches=(a:PublishAuthority|null)=>a?.kind==="approximate_window"&&a.proofRef===null&&
   a.slot.visitRef===p.slot.visitRef&&a.slot.viewVersion===p.slot.viewVersion&&JSON.stringify(a.expected)===JSON.stringify(p.expected);
  let a=await authority.publication(p.slot,signal);
  if(!a){
   const wire=signed("rubi-independent-authority-v1",sd,{v:1,scopeDigest:sd,slot:p.slot,issuedAtMs:now,previousRevision:null,state:"active",
     kind:"approximate_window",validUntilMs:until,expected:p.expected,civil:null},key);
   await authority.acceptSignedDecision(p.slot,wire,signal);
   a=await authority.publication(p.slot,signal);
  }
  if(!matches(a)||!a||!valid()||!await recheck())return null;
  const revision=a.revision;
  const receipt=await catalog.publish(p.slot,async(s,active)=>{
   const current=await authority.publication(s,active);
   return matches(current)&&current?.revision===revision?current:null;
  },signal);
  if(!receipt||receipt.state!=="published"||!sha.test(receipt.receipt)||receipt.sourceRelease!==false||!valid()||!await recheck())return null;
  const body:PanelAssociation={scopeDigest:sd,lookup:p.fiscal.lookup,fiscalRevision:p.fiscal.revision,atMs:p.fiscal.atMs,slot:p.slot,
   kind:"approximate_window",authorityRevision:revision,issuedAtMs:clock(),untilMs:until};
  const read=async()=>{
   const row=await associations.read(associationKey,signal);
   return {row,parsed:row?readRubiAssociation(row.body,sd,p.fiscal.lookup,input.publicKeySpki,clock()):null};
  };
  const same=(v:Awaited<ReturnType<typeof read>>)=>{
   const a=v.parsed?.association;
   return !!a&&a.fiscalRevision===body.fiscalRevision&&a.atMs===body.atMs&&a.slot.visitRef===body.slot.visitRef&&
    a.slot.viewVersion===body.slot.viewVersion&&a.kind===body.kind&&a.authorityRevision===revision&&a.untilMs===until;
  };
  const old=await read();
  if(old.row&&!same(old))return null; // no overwrite of conflicting or expired association
  if(!old.row)await associations.cas(associationKey,null,signed("rubi-panel-association-v1",sd,body,key),signal);
  const saved=await read(),latest=await authority.publication(p.slot,signal);
  if(!same(saved)||!matches(latest)||latest?.revision!==revision||!valid()||!await recheck())return null;
  return {kind:"approximate_window" as const,receipt:receipt.receipt,associationRevision:saved.parsed!.revision,sourceRelease:false as const};
 }catch{return null;}
}

/** Explicit contextual recording of a closed operational period, not proof of
 * a visit, its civil boundaries, a customer identity or fiscal outcome. */
import {createHash,createPublicKey,verify,sign,type KeyObject} from "node:crypto";
import type {RubiBindings} from "./rubi-visit-authority";
import type {CatalogSlot,CatalogStore,PublishAuthority} from "./rubi-visit-catalog";
import {visitObjectBinding,visitObjectKey,type ExpectedVisit,type VisitScope} from "./rubi-visit-r2-contract";
import type {PairClipInput} from "./rubi-pair-pilot";

const SHA=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ETAG=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const TTL=7*86400000;
export const PERIOD_REVIEW_MIN_MS=10000,PERIOD_REVIEW_MAX_MS=480000;
const domain="rubi-period-review-v1\0";
const h=(v:unknown)=>createHash("sha256").update(domain+JSON.stringify(v)).digest("hex");
export type PeriodReviewRow=Readonly<{id:string;organization_id:string;site_id:string;camera_id:string;session_type:string;status:string;started_at:string;ended_at:string|null;chapter_count:number}>;
export type PeriodReviewAnchor=Readonly<{id:string;lookup:string;revision:string;fromMs:number;toMs:number;parentFromMs?:number}>;
export function periodReviewAnchor(s:PeriodReviewRow,b:RubiBindings,camera:string,now=Date.now(),allowParts=false):PeriodReviewAnchor|null{
 try{
  if(!UUID.test(s.id)||s.organization_id!==b.organizationId||s.site_id!==b.siteId||s.camera_id!==camera||
   !["visitor_stay","customer_service"].includes(s.session_type)||!["closed_by_inactivity","completed"].includes(s.status)||
   !Number.isSafeInteger(s.chapter_count)||s.chapter_count<1||s.chapter_count>128||s.ended_at===null)return null;
  const fromMs=Date.parse(s.started_at),toMs=Date.parse(s.ended_at);
  if(![fromMs,toMs,now].every(Number.isSafeInteger)||fromMs<=0||toMs>now||fromMs+TTL<=now||
   toMs-fromMs<PERIOD_REVIEW_MIN_MS||toMs-fromMs>(allowParts?30*3600000:PERIOD_REVIEW_MAX_MS))return null;
  const lookup=h([s.organization_id,s.site_id,camera,s.id]);
  return {id:s.id,lookup,revision:h([lookup,s.session_type,s.status,fromMs,toMs,s.chapter_count]),fromMs,toMs};
 }catch{return null;}
}
// A part has a distinct signed association and immutable object namespace.
// Its lifetime is bounded by the parent. Time windows are half-open and
// calculated solely from the canonical row (including its current revision).
export function periodPartCount(parent:PeriodReviewAnchor){
 const ms=parent.toMs-parent.fromMs;
 return ms>PERIOD_REVIEW_MAX_MS?Math.ceil(ms/240000):1;
}
export function periodPart(parent:PeriodReviewAnchor,index?:number):PeriodReviewAnchor|null{
 const n=periodPartCount(parent),ms=parent.toMs-parent.fromMs;
 if(parent.parentFromMs!==undefined||!Number.isSafeInteger(ms)||ms<PERIOD_REVIEW_MIN_MS||n>450)return null;
 if(n===1)return index===undefined?parent:null;
 if(index===undefined||!Number.isSafeInteger(index)||index<0||index>=n)return null;
 const edge=(i:number)=>parent.fromMs+Math.floor(ms*i/n);
 return {id:parent.id,lookup:parent.lookup,revision:h(["part",parent.revision,index,n]),
  fromMs:edge(index),toMs:edge(index+1),parentFromMs:parent.fromMs};
}
const expires=(a:PeriodReviewAnchor)=>(a.parentFromMs??a.fromMs)+TTL;
export function periodMediaRef(revision:string,index:number){
 return index===0?revision:String(index)+"-"+revision;
}
export function parsePeriodMediaRef(value:string){
 const m=/^(?:([1-9][0-9]{0,2})-)?([0-9a-f]{64})$/.exec(value);
 if(!m||Number(m[1]??0)>=450)return null;
 return {index:Number(m[1]??0),revision:m[2]};
}
export type PeriodReviewProjection={anchor:PeriodReviewAnchor;slot:CatalogSlot;expected:[ExpectedVisit,ExpectedVisit]};
export function projectPeriodReview(a:PeriodReviewAnchor,org:string,scope:readonly VisitScope[],clips:readonly PairClipInput[],now:number,complete:boolean):PeriodReviewProjection|null{
 try{
  const duration=(a.toMs-a.fromMs)/1000;
  if(!SHA.test(a.lookup)||!SHA.test(a.revision)||scope.length!==2||scope[0].camera===scope[1].camera||scope.some(s=>s.organization!==org)||
   ![a.fromMs,a.toMs,now].every(Number.isSafeInteger)||a.fromMs<=0||a.toMs>now||!Number.isSafeInteger(expires(a))||expires(a)>a.fromMs+TTL||expires(a)<=now||
   duration<PERIOD_REVIEW_MIN_MS/1000||duration>PERIOD_REVIEW_MAX_MS/1000||clips.length!==2||clips[0].sha256===clips[1].sha256||
   clips.some(c=>!SHA.test(c.sha256)||!Number.isSafeInteger(c.byteSize)||c.byteSize<10000||c.byteSize>68*1024*1024||
    !Number.isFinite(c.durationSeconds)||Math.abs(c.durationSeconds-duration)>3||(complete?!c.etag||!ETAG.test(c.etag):c.etag!==undefined)))return null;
  const visitRef=h(["window",a.lookup,a.revision,a.fromMs,a.toMs]),viewVersion=h(["view",visitRef,clips.map(c=>[c.sha256,c.byteSize])]);
  const expected=scope.map((s,i)=>({object:{...s,visit:visitRef,object:h(["clip",viewVersion,s.camera]),
   generation:h(["generation",viewVersion,s.camera,clips[i].sha256]),etag:clips[i].etag??"staging"},sha256:clips[i].sha256,
   byteSize:clips[i].byteSize,captureStartMs:a.fromMs,captureEndMs:a.toMs,expiresMs:expires(a)})) as [ExpectedVisit,ExpectedVisit];
  return {anchor:a,slot:{visitRef,viewVersion},expected};
 }catch{return null;}
}
export function periodReviewUploadPlan(p:PeriodReviewProjection){
 return {kind:"approximate_window" as const,window:{startMs:p.anchor.fromMs,endMs:p.anchor.toMs},
  clips:p.expected.map(e=>({key:visitObjectKey(e.object),binding:visitObjectBinding(e.object),generation:e.object.generation,sha256:e.sha256,byteSize:e.byteSize}))};
}
export const periodReviewKey=(sd:string,a:PeriodReviewAnchor)=>"visitas/associacoes/v1/"+h([sd,a.lookup,a.revision])+".json";
type Association=Readonly<{subject:"period_review";scopeDigest:string;lookup:string;periodRevision:string;fromMs:number;toMs:number;slot:CatalogSlot;authorityRevision:string;issuedAtMs:number;untilMs:number}>;
const signature=(d:string,sd:string,body:unknown,key:KeyObject)=>{
 const b=JSON.stringify(body);return JSON.stringify({body:b,signature:sign(null,Buffer.from(d+sd+"\0"+b),key).toString("hex")});
};
export function readPeriodReview(raw:string,sd:string,a:PeriodReviewAnchor,spki:Uint8Array,now:number){
 try{
  if(!SHA.test(sd)||Buffer.byteLength(raw)>8192||spki.length!==44)return null;
  const e=JSON.parse(raw);
  if(typeof e.body!=="string"||typeof e.signature!=="string"||!/^[a-f0-9]{128}$/.test(e.signature)||JSON.stringify({body:e.body,signature:e.signature})!==raw)return null;
  const key=createPublicKey({key:Buffer.from(spki),format:"der",type:"spki"});
  if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(domain+sd+"\0"+e.body),key,Buffer.from(e.signature,"hex")))return null;
  const v=JSON.parse(e.body) as Association;
  if(JSON.stringify(v)!==e.body||Object.keys(v).length!==10||v.subject!=="period_review"||v.scopeDigest!==sd||v.lookup!==a.lookup||
   v.periodRevision!==a.revision||v.fromMs!==a.fromMs||v.toMs!==a.toMs||!v.slot||Object.keys(v.slot).length!==2||
   ![v.slot.visitRef,v.slot.viewVersion,v.authorityRevision].every(x=>typeof x==="string"&&SHA.test(x))||
   ![v.issuedAtMs,v.untilMs,now].every(Number.isSafeInteger)||v.issuedAtMs<a.toMs||v.issuedAtMs>now||v.untilMs<=now||v.untilMs!==expires(a))return null;
  return {association:v,revision:h(["association",e.body])};
 }catch{return null;}
}
type AuthorityPort={publication:(s:CatalogSlot,signal:AbortSignal)=>Promise<PublishAuthority|null>;acceptSignedDecision:(s:CatalogSlot,wire:string,signal:AbortSignal)=>Promise<{revision:string;state:string}|null>};
type CatalogPort={publish:(slot:CatalogSlot,resolve:AuthorityPort["publication"],signal:AbortSignal)=>Promise<{state:string;receipt:string;sourceRelease:false}|null>};
/** Same private authority and catalog as fiscal pair, distinct subject and
 * immutable association key. Never publish verified_visit from this path. */
export async function publishPeriodReview(p:PeriodReviewProjection,sd:string,key:KeyObject,spki:Uint8Array,authority:AuthorityPort,catalog:CatalogPort,
 associations:CatalogStore,recheck:()=>Promise<boolean>,signal:AbortSignal,clock=Date.now){
 try{
  const until=p.expected[0].expiresMs,a=p.anchor,at=clock(),k=periodReviewKey(sd,a);
  const live=()=>!signal.aborted&&clock()<until;
  if(!live()||!await recheck())return null;
  const read=async()=>{const row=await associations.read(k,signal);return {row,entry:row?readPeriodReview(row.body,sd,a,spki,clock()):null};};
  const same=(v:Association|undefined,revision?:string)=>!!v&&v.slot.visitRef===p.slot.visitRef&&v.slot.viewVersion===p.slot.viewVersion&&(!revision||v.authorityRevision===revision);
  const before=await read();if(before.row&&!same(before.entry?.association))return null;
  const matches=(v:PublishAuthority|null)=>v?.kind==="approximate_window"&&v.proofRef===null&&v.slot.visitRef===p.slot.visitRef&&v.slot.viewVersion===p.slot.viewVersion&&JSON.stringify(v.expected)===JSON.stringify(p.expected);
  let proof=await authority.publication(p.slot,signal);
  if(!proof){
   await authority.acceptSignedDecision(p.slot,signature("rubi-independent-authority-v1\0",sd,{v:1,scopeDigest:sd,slot:p.slot,issuedAtMs:at,previousRevision:null,state:"active",kind:"approximate_window",validUntilMs:until,expected:p.expected,civil:null},key),signal);
   proof=await authority.publication(p.slot,signal);
  }
  if(!proof||!matches(proof)||!live()||!await recheck())return null;
  const revision=proof.revision;
  const receipt=await catalog.publish(p.slot,async(s,active)=>{
   const latest=await authority.publication(s,active);return matches(latest)&&latest?.revision===revision?latest:null;
  },signal);
  if(!receipt||receipt.state!=="published"||!SHA.test(receipt.receipt)||receipt.sourceRelease!==false||!live()||!await recheck())return null;
  const old=await read();if(old.row&&!same(old.entry?.association,revision))return null;
  const body:Association={subject:"period_review",scopeDigest:sd,lookup:a.lookup,periodRevision:a.revision,fromMs:a.fromMs,toMs:a.toMs,slot:p.slot,authorityRevision:revision,issuedAtMs:clock(),untilMs:until};
  if(!old.row)await associations.cas(k,null,signature(domain,sd,body,key),signal);
  const saved=await read(),latest=await authority.publication(p.slot,signal);
  if(!same(saved.entry?.association,revision)||!matches(latest)||latest?.revision!==revision||!live()||!await recheck())return null;
  return {kind:"approximate_window" as const,receipt:receipt.receipt,associationRevision:saved.entry!.revision,sourceRelease:false as const};
 }catch{return null;}
}

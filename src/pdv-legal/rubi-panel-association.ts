/** Explicit signed relation between an authorized fiscal snapshot and a
 * separately identified catalog slot. Never infer visit identity from a sale. */
import {createHash,createPublicKey,verify} from "node:crypto";
import type {PdvMonitoringSale} from "./monitoring-sales";
import type {RubiBindings} from "./rubi-visit-authority";
import type {CatalogSlot} from "./rubi-visit-catalog";
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9-]{36}$/;
const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const domain="rubi-panel-association-v1\0";
const finite=(v:unknown)=>v===null||typeof v==="number"&&Number.isFinite(v);
function canonical(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonical);
 if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)]));
 return v;
}
export type FiscalAnchor=Readonly<{lookup:string;revision:string;atMs:number}>;
export function rubiFiscalAnchor(org:string,sale:PdvMonitoringSale,b:RubiBindings,checkout:string):FiscalAnchor|null{
 try{
  const r=sale.localReceipt,legacy=b.provider===undefined;
  if(!legacy&&(typeof sale.localRevision!=="number"||!Number.isSafeInteger(sale.localRevision)||sale.localRevision<1))return null;
  if(org!==b.organizationId||!UUID.test(org)||!r||r.provider!==(legacy?"onii":b.provider)||r.moduleId!==b.moduleId||
   !(legacy?/^[0-9a-f]{24}$/:/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/).test(r.saleId)||
   sale.key!==[r.provider,r.moduleId,r.saleId].map(encodeURIComponent).join(":")||
   sale.cameraId!==checkout||sale.zoneId!==b.zoneId||sale.branchCode!==b.branchCode||sale.terminalId!==b.terminalId)return null;
  const atMs=Date.parse(sale.receivedAt);
  if(!Number.isSafeInteger(atMs)||atMs<=0||![sale.registeredUnits,sale.cancelledUnits,sale.totalAmount].every(finite))return null;
  const lookup=hash(domain+JSON.stringify([org,b.siteId,r.moduleId,b.branchCode,b.terminalId,r.saleId,...(legacy?[]:[r.provider])]));
  // Bind the fiscal revision, not the visit identity; a corrected report must
  // obtain a newly signed mapping. Never serialize the underlying details.
  const encoded=JSON.stringify(canonical([sale.receivedAt,sale.openedAt,sale.registeredUnits,sale.cancelledUnits,
   sale.totalAmount,sale.hasItemCancellation,sale.hasPaymentRecord??null,sale.isReversed??null,sale.fiscalDetails??null,...(legacy?[]:[sale.localRevision])]));
  if(Buffer.byteLength(encoded)>512*1024)return null;
  return {lookup,revision:hash(domain+lookup+"\0"+encoded),atMs};
 }catch{return null;}
}
export type PanelAssociation=Readonly<{scopeDigest:string;lookup:string;fiscalRevision:string;atMs:number;
 slot:CatalogSlot;kind:"verified_visit"|"approximate_window";authorityRevision:string;issuedAtMs:number;untilMs:number}>;
export function rubiAssociationKey(scopeDigest:string,lookup:string){
 if(!SHA.test(scopeDigest)||!SHA.test(lookup))throw Error("rubi_association_unavailable");
 return "visitas/associacoes/v1/"+hash(domain+scopeDigest+"\0"+lookup)+".json";
}
export function readRubiAssociation(wire:string,scopeDigest:string,lookup:string,keySpki:Uint8Array,now:number){
 try{
  if(!SHA.test(scopeDigest)||!SHA.test(lookup)||Buffer.byteLength(wire)>8192||keySpki.length!==44)return null;
  const e=JSON.parse(wire);
  if(typeof e.body!=="string"||typeof e.signature!=="string"||!/^[a-f0-9]{128}$/.test(e.signature)||
   JSON.stringify({body:e.body,signature:e.signature})!==wire)return null;
  const key=createPublicKey({key:Buffer.from(keySpki),format:"der",type:"spki"});
  if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(domain+scopeDigest+"\0"+e.body),key,Buffer.from(e.signature,"hex")))return null;
  const a=JSON.parse(e.body) as PanelAssociation;
  if(JSON.stringify(a)!==e.body||Object.keys(a).length!==9||a.scopeDigest!==scopeDigest||a.lookup!==lookup||
   ![a.fiscalRevision,a.slot.visitRef,a.slot.viewVersion,a.authorityRevision].every(v=>typeof v==="string"&&SHA.test(v))||
   Object.keys(a.slot).length!==2||![a.atMs,a.issuedAtMs,a.untilMs,now].every(Number.isSafeInteger)||
   a.atMs<=0||a.issuedAtMs<a.atMs||a.issuedAtMs>now||a.untilMs<=now||a.untilMs>a.atMs+168*3600000||
   !["verified_visit","approximate_window"].includes(a.kind))return null;
  return {association:a,revision:hash(domain+e.body)};
 }catch{return null;}
}

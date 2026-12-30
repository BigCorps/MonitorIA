import "server-only";
import {rubiPanelConfig} from "./rubi-panel-config";
import {rubiPilotSigner,projectRubiPreview,rubiPreviewUploadPlan,publishRubiPreview,type PairClipInput} from "./rubi-pair-pilot";
import {createRubiVisitAuthority} from "./rubi-visit-authority";
import {createRubiVisitCatalog} from "./rubi-visit-catalog";
import {openRubiCatalogStore,openRubiAuthorityStore,openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {rubiLiveBinding} from "./rubi-visit-live-scope";
import {indexRubiVisitStorage} from "./rubi-visit-r2";
import {loadRecentModuleSales} from "@/src/lib/pdv-module-sales-data";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import type {PublishAuthority} from "./rubi-visit-catalog";

type Grant={organizationId:string;moduleId:string;agentId:string;cameraId:string;zoneId:string;branchCode:string;terminalId:string};
type Window={saleId:string;start:string;end:string;contextOnly?:true};
/** Reuse the existing daily archive capability/grant, scope is derived server
 * side, no new token or client-selected tenant/URL/key. */
export function rubiPublicationConfig(grant:Grant){
 if(process.env.MONITORIA_RUBI_PAIR_PUBLICATION_ENABLED!=="true")return null;
 const c=rubiPanelConfig();if(!c||!c.preview)return null;
 const {config}=c,b=config.bindings;
 if(grant.organizationId!==b.organizationId||grant.moduleId!==b.moduleId||grant.agentId!==b.cameras[1].agentId||
  grant.cameraId!==config.scope[1].camera||grant.zoneId!==b.zoneId||grant.branchCode!==b.branchCode||grant.terminalId!==b.terminalId)return null;
 try{
  const raw=process.env.MONITORIA_RUBI_PAIR_PUBLICATION_PROFILE;
  if(!raw||Buffer.byteLength(raw)>16384)return null;
  const v=JSON.parse(raw);
  const key=typeof v.authorityPrivateKeyPkcs8Hex==="string"?rubiPilotSigner(v.authorityPrivateKeyPkcs8Hex,config.authorityPublicKeySpki):null;
  if(!key)return null;
  const profile=(p:unknown)=>{
   if(!p||typeof p!=="object")throw Error("disabled");
   const q=p as Record<string,unknown>;
   if(q.accountId!==config.media.accountId||q.bucket!==config.media.bucket||
    typeof q.accessKeyId!=="string"||!(/^[A-Za-z0-9]{16,128}$/).test(q.accessKeyId)||
    typeof q.secretAccessKey!=="string"||!(/^[A-Za-z0-9+/=]{32,256}$/).test(q.secretAccessKey))throw Error("disabled");
   return {enabled:true,accountId:config.media.accountId,bucket:config.media.bucket,accessKeyId:q.accessKeyId,secretAccessKey:q.secretAccessKey};
  };
  const catalog=profile(v.catalogWriter),authority=profile(v.authorityWriter);
  if(new Set([config.media.accessKeyId,config.catalog.accessKeyId,config.authority.accessKeyId,catalog.accessKeyId,authority.accessKeyId]).size!==5)return null;
  return {...c,key,catalog,authority};
 }catch{return null;}
}
export async function handleRubiPairPublication(grant:Grant,window:Window,clips:readonly PairClipInput[],complete:boolean,outer:AbortSignal){
 const c=rubiPublicationConfig(grant);if(!c)return null;
 const {config}=c,at=Date.parse(window.end)-10000;
 if(!Number.isSafeInteger(at)||at<=0)return null;
 const signal=AbortSignal.any([outer,AbortSignal.timeout(80000)]);
 async function load(){
  const data=await loadRecentModuleSales({organizationId:grant.organizationId,cameraIds:[grant.cameraId],
   from:new Date(at-120000).toISOString(),to:new Date(at+120001).toISOString()});
  if(signal.aborted||data.limited)return null;
  const found=data.sales.flatMap(s=>{
   const p=localMonitoringSale(s,"Caixa");
   return p?.localReceipt?.saleId===window.saleId&&Date.parse(p.receivedAt)===at?[p]:[];
  });
  return found.length===1?projectRubiPreview(grant.organizationId,found[0],config.bindings,config.scope,window,clips,Date.now(),complete):null;
 }
 const p=await load();if(!p)return null;
 const live=rubiLiveBinding(config.scope,config.bindings);
 const a:PublishAuthority={slot:p.slot,revision:p.slot.viewVersion,kind:"approximate_window",proofRef:null,validUntilMs:p.expected[0].expiresMs,expected:p.expected};
 const recheck=async()=>{
  if(signal.aborted||!await live(a,signal))return false;
  const current=await load();return current?.fiscal.revision===p.fiscal.revision&&current.slot.viewVersion===p.slot.viewVersion;
 };
 if(!await recheck())return null;
 if(!complete)return rubiPreviewUploadPlan(p);
 const au=openRubiAuthorityStore(c.authority,signal,true),cat=openRubiCatalogStore(c.catalog,signal,true),
  assoc=openRubiAssociationStore(c.authority,signal,true);
 try{
  if(!au||!cat||!assoc)return null;
  const authority=createRubiVisitAuthority({enabled:true,scope:config.scope,bindings:config.bindings,publicKeySpki:config.authorityPublicKeySpki},
    au.store,live,async()=>null);
  const catalog=createRubiVisitCatalog(config,cat.store,(e,s)=>indexRubiVisitStorage(config.media,e,s));
  if(!authority||!catalog)return null;
  return await publishRubiPreview({projection:p,scopeDigest:c.scopeDigest,key:c.key,publicKeySpki:config.authorityPublicKeySpki},
   authority,catalog,assoc.store,recheck,signal);
 }catch{return null;}finally{au?.close();cat?.close();assoc?.close();}
}

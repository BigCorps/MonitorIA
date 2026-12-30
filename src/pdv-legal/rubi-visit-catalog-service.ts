import "server-only";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {createRubiVisitCatalog,type CatalogSlot} from "./rubi-visit-catalog";
import {openRubiCatalogStore,openRubiAuthorityStore} from "./rubi-visit-r2-catalog-store";
import {indexRubiVisitStorage,serveRubiVisitPlayback} from "./rubi-visit-r2";
import type {AuthorizePlayback,RubiPlaybackTarget} from "./rubi-visit-r2-playback";
import {createRubiVisitAuthority,type RubiBindings} from "./rubi-visit-authority";
import {rubiLiveBinding,rubiLivePrincipal} from "./rubi-visit-live-scope";
import type {VisitScope} from "./rubi-visit-r2-contract";
type Profile=Parameters<typeof indexRubiVisitStorage>[0];
export type RubiCatalogConfig={enabled:boolean;scope:readonly VisitScope[];sealKey:Uint8Array;media:Profile;catalog:Parameters<typeof openRubiCatalogStore>[0];
 authority:Parameters<typeof openRubiAuthorityStore>[0];authorityPublicKeySpki:Uint8Array;bindings:RubiBindings};

/** Server-only assembly. Explicit scope, separate catalog write profile and
 * independent authority required. No callers/route enabled by default.
 * The independent signed authority is read on each authorization; no
 * server caller can supply a replacement resolver. */
function context(config:RubiCatalogConfig,signal:AbortSignal,write=false){
 if(config.enabled!==true||config.media.enabled!==true||config.catalog.enabled!==true||
   config.catalog.accountId!==config.media.accountId||config.catalog.bucket!==config.media.bucket||
   config.authority.enabled!==true||config.authority.accountId!==config.catalog.accountId||config.authority.bucket!==config.catalog.bucket||
   new Set([config.media.accessKeyId,config.catalog.accessKeyId,config.authority.accessKeyId]).size!==3||
   JSON.stringify(config.media.scope)!==JSON.stringify(config.scope))return null;
 const storage=openRubiCatalogStore(config.catalog,signal,write);if(!storage)return null;
 const authorityStorage=openRubiAuthorityStore(config.authority,signal);
 if(!authorityStorage){storage.close();return null;}
 const close=()=>{try{storage.close();}finally{authorityStorage.close();}};
 try{
  const catalog=createRubiVisitCatalog(config,storage.store,(e,s)=>indexRubiVisitStorage(config.media,e,s));
  const authority=createRubiVisitAuthority({enabled:config.enabled,scope:config.scope,bindings:config.bindings,publicKeySpki:config.authorityPublicKeySpki},
   authorityStorage.store,rubiLiveBinding(config.scope,config.bindings),rubiLivePrincipal(config.bindings.organizationId));
  if(!catalog||!authority){close();return null;}
  return {catalog,authority,close};
 }catch{close();return null;}
}
export async function publishRubiPair(config:RubiCatalogConfig,slot:CatalogSlot,signal:AbortSignal){
 const c=context(config,signal,true);if(!c)return null;
 try{return await c.catalog.publish(slot,c.authority.publication,signal);}finally{c.close();}
}
export async function revokeRubiPair(config:RubiCatalogConfig,slot:CatalogSlot,signal:AbortSignal){
 const c=context(config,signal,true);if(!c)return null;
 try{return await c.catalog.revoke(slot,c.authority.revocation,signal);}finally{c.close();}
}
/** Current session and selected organization are revalidated by the resolver
 * inside the existing private Range responder. No object URL leaves server. */
export async function serveCatalogRubiPair(config:RubiCatalogConfig,target:Omit<RubiPlaybackTarget,"principal">,request:Request){
 const gone=rubiPanelUnavailable;
 let c:ReturnType<typeof context>=null;
 try{
  c=context(config,request.signal);if(!c)return gone();
  const user=await getAuthenticatedUser();if(!user)return gone();
  return await serveRubiVisitPlayback(config.media,{...target,principal:user.id},request,c.catalog.authorizePlayback(c.authority.reading));
 }catch{return gone();}finally{c?.close();}
}
/** Only an authenticated, separately authorized internal operator/worker may call
 * this adapter with the verified signer's exact wire bytes. It never signs or
 * generates proof, and the normal web read profile cannot perform a write. */
export async function importRubiSignedAuthority(config:RubiCatalogConfig,writer:Parameters<typeof openRubiAuthorityStore>[0],slot:CatalogSlot,wire:string,signal:AbortSignal){
 if(config.enabled!==true||writer.enabled!==true||config.authority.enabled!==true||
  writer.accountId!==config.authority.accountId||writer.bucket!==config.authority.bucket||
  [config.authority.accessKeyId,config.catalog.accessKeyId,config.media.accessKeyId].includes(writer.accessKeyId))return null;
 const storage=openRubiAuthorityStore(writer,signal,true);if(!storage)return null;
 try{
  const a=createRubiVisitAuthority({enabled:true,scope:config.scope,bindings:config.bindings,publicKeySpki:config.authorityPublicKeySpki},
   storage.store,rubiLiveBinding(config.scope,config.bindings),rubiLivePrincipal(config.bindings.organizationId));
  return a?await a.acceptSignedDecision(slot,wire,signal):null;
 }catch{return null;}finally{storage.close();}
}

export const rubiPanelUnavailable=()=>new Response(null,{status:404,headers:{
 "Cache-Control":"private, no-store, max-age=0","Vary":"Authorization, Cookie","Content-Length":"0",
 "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});
type PanelKind="verified_visit"|"approximate_window";
// Panel-only, scope fixed server side. An association is revalidated before
// each underlying authorization; no grant, object or signed URL is serialized.
export async function withRubiPanelPlayback<T>(config:RubiCatalogConfig,kind:PanelKind,previewEnabled:boolean,
 expectedAuthorityRevision:string,associationUntilMs:number,checkAssociation:(signal:AbortSignal)=>Promise<boolean>,signal:AbortSignal,
 run:(authorize:AuthorizePlayback)=>Promise<T>):Promise<T|null>{
 if(kind==="approximate_window"&&previewEnabled!==true)return null;
 const c=context(config,signal);if(!c)return null;
 try{
  const authorize=kind==="verified_visit"?c.catalog.authorizePlayback(async(t,s)=>{
    const a=await c.authority.reading(t,s);return a?.revision===expectedAuthorityRevision?a:null;
   }):c.catalog.authorizeApproximatePlayback(async(t,s)=>{
    const a=await c.authority.readingApproximate(t,s);return a?.revision===expectedAuthorityRevision?a:null;
   },previewEnabled);
  return await run(async(target,s)=>{
   if(!await checkAssociation(s))return null;
   const result=await authorize(target,s);
   return result&&associationUntilMs>Date.now()&&await checkAssociation(s)?{...result,validUntilMs:Math.min(result.validUntilMs,associationUntilMs)}:null;
  });
 }catch{return null;}finally{c.close();}
}

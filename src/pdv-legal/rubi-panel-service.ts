import "server-only";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {loadRecentModuleSales} from "@/src/lib/pdv-module-sales-data";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import type {PdvMonitoringSale} from "./monitoring-sales";
import {rubiPanelConfig} from "./rubi-panel-config";
import {rubiAssociationKey,readRubiAssociation,rubiFiscalAnchor,type FiscalAnchor} from "./rubi-panel-association";
import {openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {rubiLivePrincipal} from "./rubi-visit-live-scope";
import {rubiPanelUnavailable,withRubiPanelPlayback} from "./rubi-visit-catalog-service";
import {serveRubiVisitPlayback} from "./rubi-visit-r2";
type Config=NonNullable<ReturnType<typeof rubiPanelConfig>>;
type Role="ordinary"|"onii";
const SHA=/^[a-f0-9]{64}$/;
const path=(lookup:string,revision:string,role:Role)=>"/api/pdv/rubi-pair/"+lookup+"/"+revision+"/"+role;
export type RubiPanelPair=Readonly<{kind:"verified_visit"|"approximate_window";startMs:number;endMs:number;
 generalPath:string;checkoutPath:string}>;
function anchor(c:Config,org:string,sale:PdvMonitoringSale){return rubiFiscalAnchor(org,sale,c.config.bindings,c.config.scope[1].camera);}
const matches=(a:FiscalAnchor|null,b:{lookup:string;fiscalRevision:string;atMs:number})=>
 a!==null&&a.lookup===b.lookup&&a.revision===b.fiscalRevision&&a.atMs===b.atMs;
async function withAssociation<T>(c:Config,lookup:string,signal:AbortSignal,
 fn:(entry:NonNullable<ReturnType<typeof readRubiAssociation>>,fresh:(s:AbortSignal)=>Promise<boolean>)=>Promise<T>){
 const s=openRubiAssociationStore(c.config.authority,signal);if(!s)return null;
 try{
  const key=rubiAssociationKey(c.scopeDigest,lookup);
  const read=async(active:AbortSignal)=>{
   if(active.aborted)return null;
   const row=await s.store.read(key,active);
   return row?readRubiAssociation(row.body,c.scopeDigest,lookup,c.config.authorityPublicKeySpki,Date.now()):null;
  };
  const entry=await read(signal);
  if(!entry||entry.association.kind==="approximate_window"&&!c.preview)return null;
  return await fn(entry,async active=>(await read(active))?.revision===entry.revision&&!active.aborted);
 }catch{return null;}finally{s.close();}
}
/** Called only for the exact existing authorized fiscal detail, not on list
 * cards. No extra reads for disabled config, other orgs or other providers. */
export async function loadRubiPanelPair(principal:string,org:string,sale:PdvMonitoringSale):Promise<RubiPanelPair|{kind:"unavailable"}|null>{
 try{
  const r=sale.localReceipt;if(!r)return null;
  const c=rubiPanelConfig({organizationId:org,moduleId:r.moduleId,provider:r.provider,terminalId:sale.terminalId});
  if(!c||org!==c.config.bindings.organizationId)return null;
  const fiscal=anchor(c,org,sale);if(!fiscal)return null;
  const signal=AbortSignal.timeout(9000);
  if(!await rubiLivePrincipal(org)(principal,signal))return null;
  const pair=await withAssociation(c,fiscal.lookup,signal,async({association:a,revision},fresh)=>{
   if(!matches(fiscal,a))return null;
   return withRubiPanelPlayback(c.config,a.kind,c.preview,a.authorityRevision,a.untilMs,fresh,signal,async authorize=>{
    const g=await authorize({...a.slot,principal,role:"ordinary"},signal);if(!g)return null;
    const e=g.pair[0].expected;
    // Only the time interval and same-origin opaque route are returned.
    const lookup=c.config.bindings.provider===undefined?a.lookup:c.scopeDigest+"."+a.lookup;
    return {kind:a.kind,startMs:e.captureStartMs,endMs:e.captureEndMs,
     generalPath:path(lookup,revision,"ordinary"),checkoutPath:path(lookup,revision,"onii")};
   });
  });
  if(pair)return pair;
  // No exposed scope or media details for an incomplete signed association.
  // Keep legacy behavior unchanged when the pilot has no published window.
  return c.config.bindings.provider!==undefined?{kind:"unavailable"}:null;
 }catch{return null;}
}
/** Private GET/HEAD handler. An opaque UI URL is not an authorization token.
 * Revalidate fiscal revision once per request, and the signed association,
 * authority, catalog and live permissions through the existing Range gate. */
export async function serveRubiPanelPair(request:Request,params:{lookup:string;revision:string;role:string}):Promise<Response>{
 try{
  const {revision,role}=params;
  const parts=params.lookup.split("."),lookup=parts.at(-1)!;
  if(parts.length>2||!parts.every(part=>SHA.test(part))||!SHA.test(revision)||(role!=="ordinary"&&role!=="onii")||
   (request.method!=="GET"&&request.method!=="HEAD")||new URL(request.url).search||
   request.headers.get("sec-fetch-site")==="cross-site")return rubiPanelUnavailable();
  const c=rubiPanelConfig(parts.length===2?{scopeDigest:parts[0]}:undefined);
  if(!c||parts.length===2&&c.scopeDigest!==parts[0])return rubiPanelUnavailable();
  const user=await getAuthenticatedUser();if(!user)return rubiPanelUnavailable();
  const org=await getCurrentOrganization(user.id);
  if(org?.id!==c.config.bindings.organizationId)return rubiPanelUnavailable();
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(9000)]);
  if(!await rubiLivePrincipal(org.id)(user.id,signal))return rubiPanelUnavailable();
  const result=await withAssociation(c,lookup,signal,async(entry,fresh)=>{
   const a=entry.association;
   if(entry.revision!==revision||a.atMs>Date.now()||signal.aborted)return null;
   const snap=await loadRecentModuleSales({organizationId:org.id,cameraIds:[c.config.scope[1].camera],
    from:new Date(a.atMs-120000).toISOString(),to:new Date(a.atMs+120001).toISOString()});
   if(signal.aborted||snap.limited)return null;
   const found=snap.sales.flatMap(s=>{
    const sale=localMonitoringSale(s,"Caixa");
    return sale&&matches(anchor(c,org.id,sale),a)?[sale]:[];
   });
   if(found.length!==1||!await fresh(signal))return null;
   const internal=new Request(request,{signal});
   return withRubiPanelPlayback(c.config,a.kind,c.preview,a.authorityRevision,a.untilMs,fresh,signal,
    authorize=>serveRubiVisitPlayback(c.config.media,{...a.slot,principal:user.id,role},internal,authorize));
  });
  return result??rubiPanelUnavailable();
 }catch{return rubiPanelUnavailable();}
}

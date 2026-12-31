import "server-only";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {getOperationalSessionEvidenceSnapshot} from "@/src/lib/operational-session-data";
import {rubiSessionAnchor,rubiSessionAssociationKey,readRubiSessionAssociation,type SessionAnchor} from "./rubi-session-association";
import {loadRecentModuleSales} from "@/src/lib/pdv-module-sales-data";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import type {PdvMonitoringSale} from "./monitoring-sales";
import {periodPart,periodPartCount,periodMediaRef,parsePeriodMediaRef} from "./rubi-period-review";
import {getRubiPeriodReviewAnchor,withPeriodReviewAssociation,periodReviewEnabled} from "./rubi-period-review-service";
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
export async function loadRubiPanelPair(principal:string,org:string,sale:PdvMonitoringSale):Promise<RubiPanelPair|null>{
 try{
  const c=rubiPanelConfig();if(!c||org!==c.config.bindings.organizationId)return null;
  const fiscal=anchor(c,org,sale);if(!fiscal)return null;
  const signal=AbortSignal.timeout(9000);
  if(!await rubiLivePrincipal(org)(principal,signal))return null;
  return await withAssociation(c,fiscal.lookup,signal,async({association:a,revision},fresh)=>{
   if(!matches(fiscal,a))return null;
   return withRubiPanelPlayback(c.config,a.kind,c.preview,a.authorityRevision,a.untilMs,fresh,signal,async authorize=>{
    const g=await authorize({...a.slot,principal,role:"ordinary"},signal);if(!g)return null;
    const e=g.pair[0].expected;
    // Only the time interval and same-origin opaque route are returned.
    return {kind:a.kind,startMs:e.captureStartMs,endMs:e.captureEndMs,
     generalPath:path(a.lookup,revision,"ordinary"),checkoutPath:path(a.lookup,revision,"onii")};
   });
  });
 }catch{return null;}
}
/** Private GET/HEAD handler. An opaque UI URL is not an authorization token.
 * Revalidate fiscal revision once per request, and the signed association,
 * authority, catalog and live permissions through the existing Range gate. */
export async function serveRubiPanelPair(request:Request,params:{lookup:string;revision:string;role:string}):Promise<Response>{
 try{
  const {lookup,revision,role}=params;
  if(!SHA.test(lookup)||!SHA.test(revision)||(role!=="ordinary"&&role!=="onii")||
   (request.method!=="GET"&&request.method!=="HEAD")||new URL(request.url).search||
   request.headers.get("sec-fetch-site")==="cross-site")return rubiPanelUnavailable();
  const c=rubiPanelConfig();if(!c)return rubiPanelUnavailable();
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

// Separate default-off path on the existing operational session. It uses the
// same authorization and private Range responder as the fiscal panel.
// A missing association is review pending, never an unpaid/absent sale.
const SESSION_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sessionEnabled=()=>process.env.MONITORIA_RUBI_SESSION_PANEL_ENABLED==="true";
const sessionPath=(id:string,revision:string,role:Role)=>"/api/pdv/rubi-session/"+id+"/"+revision+"/"+role;
async function sessionAnchor(c:Config,id:string,signal:AbortSignal):Promise<SessionAnchor|null>{
 const b=c.config.bindings;
 const snapshot=await getOperationalSessionEvidenceSnapshot(b.organizationId,b.siteId,c.config.scope[0].camera,
   b.cameras[0].profileId,id,signal);
 return snapshot?rubiSessionAnchor(snapshot,b,c.config.scope[0].camera):null;
}
async function withSessionPair<T>(c:Config,a:SessionAnchor,signal:AbortSignal,
 run:(entry:NonNullable<ReturnType<typeof readRubiSessionAssociation>>,
  fresh:(s:AbortSignal)=>Promise<boolean>)=>Promise<T>):Promise<T|null>{
 const s=openRubiAssociationStore(c.config.authority,signal);if(!s)return null;
 try{
  const key=rubiSessionAssociationKey(c.scopeDigest,a.lookup);
  const read=async(active:AbortSignal)=>{
   if(active.aborted||!sessionEnabled())return null;
   const row=await s.store.read(key,active);
   return row?readRubiSessionAssociation(row.body,c.scopeDigest,a,c.config.authorityPublicKeySpki,Date.now()):null;
  };
  const v=await read(signal);if(!v)return null;
  return await run(v,async active=>(await read(active))?.revision===v.revision&&!active.aborted);
 }catch{return null;}finally{s.close();}
}
type SessionPanel = ({state:"pending"}|({state:"available"}&RubiPanelPair))&{
 segment?:{number:number;count:number;startMs:number;endMs:number}
};
export async function loadRubiSessionPanel(principal:string,org:string,session:Readonly<{
 id:string;cameraId:string;siteId:string;sessionType:string
}>,requestedPart=1):Promise<SessionPanel|null>{
 try{
  if(!sessionEnabled())return null;
  const c=rubiPanelConfig();if(!c||org!==c.config.bindings.organizationId||
    session.siteId!==c.config.bindings.siteId||session.cameraId!==c.config.scope[0].camera||
    !SESSION_ID.test(session.id)||!["visitor_stay","customer_service"].includes(session.sessionType))return null;
  const signal=AbortSignal.timeout(9000);
  // The existing page has already loaded this session under user RLS.
  // A failed extra authorization cannot reveal media, but it must not make
  // the entire status section disappear.
  if(!await rubiLivePrincipal(org)(principal,signal)){
   console.warn("rubi_period_panel_pending","principal");return {state:"pending"};
  }
  const a=await sessionAnchor(c,session.id,signal);
  if(a){
   const pair=await withSessionPair(c,a,signal,async({association:v,revision},fresh)=>
    withRubiPanelPlayback(c.config,"verified_visit",false,v.authorityRevision,v.untilMs,fresh,signal,async authorize=>{
     const g=await authorize({...v.slot,principal,role:"ordinary"},signal);
     if(!g||g.pair.length!==2||g.pair.some(x=>x.expected.captureStartMs!==a.fromMs||x.expected.captureEndMs!==a.toMs))return null;
     return {state:"available" as const,kind:"verified_visit" as const,startMs:a.fromMs,endMs:a.toMs,
      generalPath:sessionPath(session.id,revision,"ordinary"),checkoutPath:sessionPath(session.id,revision,"onii")};
    }));
   if(pair)return pair;
  }
  const parent=periodReviewEnabled()?await getRubiPeriodReviewAnchor(c,session.id,signal):null;
  if(!parent)return {state:"pending"};
  const count=periodPartCount(parent);
  const number=Number.isSafeInteger(requestedPart)&&requestedPart>=1&&requestedPart<=count?requestedPart:1;
  const context=periodPart(parent,count>1?number-1:undefined);
  if(!context)return {state:"pending"};
  // Fetch only the requested part. Keep navigation even if this pair is missing.
  const segment=count>1?{number,count,startMs:context.fromMs,endMs:context.toMs}:undefined;
  const preview=await withPeriodReviewAssociation(c,context,signal,async({association:v,revision},fresh)=>
   withRubiPanelPlayback(c.config,"approximate_window",true,v.authorityRevision,v.untilMs,fresh,signal,async authorize=>{
    const g=await authorize({...v.slot,principal,role:"ordinary"},signal);
    if(!g||g.pair.length!==2||g.pair.some(x=>x.expected.captureStartMs!==context.fromMs||x.expected.captureEndMs!==context.toMs))return null;
    return {state:"available" as const,kind:"approximate_window" as const,startMs:context.fromMs,endMs:context.toMs,
     generalPath:sessionPath(session.id,periodMediaRef(revision,number-1),"ordinary"),
     checkoutPath:sessionPath(session.id,periodMediaRef(revision,number-1),"onii")};
   }));
  return {...(preview??{state:"pending" as const}),segment};
 }catch{return null;}
}
export async function serveRubiSessionPair(request:Request,params:{sessionId:string;revision:string;role:string}):Promise<Response>{
 try{
  const {sessionId,role}=params;
  const media=parsePeriodMediaRef(params.revision);if(!media)return rubiPanelUnavailable();
  const {revision,index}=media;
  if(!sessionEnabled()||!SESSION_ID.test(sessionId)||!SHA.test(revision)||(role!=="ordinary"&&role!=="onii")||
   (request.method!=="GET"&&request.method!=="HEAD")||new URL(request.url).search||
   request.headers.get("sec-fetch-site")==="cross-site")return rubiPanelUnavailable();
  const c=rubiPanelConfig();if(!c)return rubiPanelUnavailable();
  const user=await getAuthenticatedUser();if(!user)return rubiPanelUnavailable();
  const org=await getCurrentOrganization(user.id);
  if(org?.id!==c.config.bindings.organizationId)return rubiPanelUnavailable();
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(18000)]);
  if(!await rubiLivePrincipal(org.id)(user.id,signal))return rubiPanelUnavailable();
  // Authoritatively reload the same RLS-visible session on every media request.
  // Do not reuse browser-supplied timestamps or a stale session detail.
  const a=index===0?await sessionAnchor(c,sessionId,signal):null;
  if(a){
   const result=await withSessionPair(c,a,signal,async(entry,fresh)=>{
    if(entry.revision!==revision||signal.aborted)return null;
    const v=entry.association,internal=new Request(request,{signal});
    return withRubiPanelPlayback(c.config,"verified_visit",false,v.authorityRevision,v.untilMs,fresh,signal,
     authorize=>serveRubiVisitPlayback(c.config.media,{...v.slot,principal:user.id,role},internal,async(target,active)=>{
      const g=await authorize(target,active);
      return g&&g.pair.length===2&&g.pair.every(x=>x.expected.captureStartMs===a.fromMs&&x.expected.captureEndMs===a.toMs)?g:null;
     },true));
   });
   if(result)return result;
  }
  const parent=periodReviewEnabled()?await getRubiPeriodReviewAnchor(c,sessionId,signal):null;
  if(!parent)return rubiPanelUnavailable();
  const context=periodPart(parent,periodPartCount(parent)>1||index>0?index:undefined);
  if(!context)return rubiPanelUnavailable();
  const result=await withPeriodReviewAssociation(c,context,signal,async(entry,fresh)=>{
   if(entry.revision!==revision||signal.aborted)return null;
   const v=entry.association,internal=new Request(request,{signal});
   return withRubiPanelPlayback(c.config,"approximate_window",true,v.authorityRevision,v.untilMs,fresh,signal,
    authorize=>serveRubiVisitPlayback(c.config.media,{...v.slot,principal:user.id,role},internal,async(target,active)=>{
     const g=await authorize(target,active);
     return g&&g.pair.length===2&&g.pair.every(x=>x.expected.captureStartMs===context.fromMs&&x.expected.captureEndMs===context.toMs)?g:null;
    },true));
  });
  return result??rubiPanelUnavailable();
 }catch{return rubiPanelUnavailable();}
}

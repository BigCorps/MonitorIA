import "server-only";
import {rubiPanelConfig} from "./rubi-panel-config";
import {rubiPilotSigner,projectRubiPreview,rubiPreviewUploadPlan,publishRubiPreview,type PairClipInput} from "./rubi-pair-pilot";
import {createRubiVisitAuthority} from "./rubi-visit-authority";
import {createRubiVisitCatalog} from "./rubi-visit-catalog";
import {openRubiCatalogStore,openRubiAuthorityStore,openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {rubiLiveBinding,rubiLivePrincipal,rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {indexRubiVisitStorage} from "./rubi-visit-r2";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {getOperationalSessionEvidenceSnapshot,getOperationalSessionForRubiCapture,type RubiCapturePointer} from "@/src/lib/operational-session-data";
import {rubiSessionAnchor,readRubiSessionAssociation,commitRubiSessionAssociation} from "./rubi-session-association";
import {loadRecentModuleSales} from "@/src/lib/pdv-module-sales-data";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import type {PublishAuthority} from "./rubi-visit-catalog";
import {rubiFiscalAnchor,readRubiAssociation,promoteRubiAssociation} from "./rubi-panel-association";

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

/** Trusted server-side handoff from the independently qualified visit
 * authority. Not attached to onii-recovery or any browser/Agent route.
 * No new secret/profile, no signing of a verified visit here. The producer
 * must first supply a real signed civil decision and signed fiscal link.
 * Default off even on an active approximate pilot. */
export async function handleRubiVerifiedVisitAssociation(grant:Grant,input:Readonly<{
 saleId:string;atMs:number;decisionWire:string;associationWire:string;previousAssociationRevision:string|null;
}>,outer:AbortSignal){
 if(process.env.MONITORIA_RUBI_VERIFIED_VISIT_PUBLICATION_ENABLED!=="true")return null;
 const c=rubiPublicationConfig(grant);if(!c)return null;
 const {config}=c,at=input.atMs;
 if(!Number.isSafeInteger(at)||at<=0||at>Date.now()||!(/^[0-9a-f]{24}$/).test(input.saleId)||
    typeof input.decisionWire!=="string"||Buffer.byteLength(input.decisionWire)>64*1024||
    typeof input.associationWire!=="string"||Buffer.byteLength(input.associationWire)>8192)return null;
 const signal=AbortSignal.any([outer,AbortSignal.timeout(80000)]);
 async function load(){
  const data=await loadRecentModuleSales({organizationId:grant.organizationId,cameraIds:[grant.cameraId],
   from:new Date(at-120000).toISOString(),to:new Date(at+120001).toISOString()});
  if(signal.aborted||data.limited)return null;
  const found=data.sales.flatMap(s=>{
   const p=localMonitoringSale(s,"Caixa");
   if(!p||p.localReceipt?.saleId!==input.saleId||Date.parse(p.receivedAt)!==at)return [];
   const f=rubiFiscalAnchor(grant.organizationId,p,config.bindings,grant.cameraId);
   return f?[f]:[];
  });
  return found.length===1?found[0]:null;
 }
 try{
  const f=await load();if(!f)return null;
  const signed=readRubiAssociation(input.associationWire,c.scopeDigest,f.lookup,config.authorityPublicKeySpki,Date.now());
  if(!signed||signed.association.kind!=="verified_visit"||signed.association.fiscalRevision!==f.revision||
    signed.association.atMs!==f.atMs)return null;
  const live=rubiLiveBinding(config.scope,config.bindings);
  const recheck=async(active:AbortSignal)=>{
   if(active.aborted||process.env.MONITORIA_RUBI_VERIFIED_VISIT_PUBLICATION_ENABLED!=="true"||
      process.env.MONITORIA_RUBI_PAIR_PUBLICATION_ENABLED!=="true")return false;
   const current=await load();
   return !active.aborted&&current?.lookup===f.lookup&&current.revision===f.revision&&current.atMs===f.atMs;
  };
  const au=openRubiAuthorityStore(c.authority,signal,true),cat=openRubiCatalogStore(c.catalog,signal,true),
   assoc=openRubiAssociationStore(c.authority,signal,true);
  try{
   if(!au||!cat||!assoc)return null;
   const authority=createRubiVisitAuthority({enabled:true,scope:config.scope,bindings:config.bindings,
      publicKeySpki:config.authorityPublicKeySpki},au.store,live,async()=>null);
   const catalog=createRubiVisitCatalog(config,cat.store,(e,s)=>indexRubiVisitStorage(config.media,e,s));
   if(!authority||!catalog)return null;
   let attempted=false;
   return await promoteRubiAssociation({scopeDigest:c.scopeDigest,fiscal:f,wire:input.associationWire,
     publicKeySpki:config.authorityPublicKeySpki,previousAssociationRevision:input.previousAssociationRevision},
    assoc.store,async(slot,active)=>{
     const current=await authority.publication(slot,active);
     if(current||attempted||active.aborted)return current;
     attempted=true;
     // The existing independent authority verifies the signed civil proof and
     // rejects conflicting/revoked slots. Never derive it from the observer.
     const accepted=await authority.acceptSignedDecision(slot,input.decisionWire,active);
     if(accepted?.state!=="active"||accepted.revision!==signed.association.authorityRevision)return null;
     return authority.publication(slot,active);
    },catalog.publish,recheck,signal);
  }finally{au?.close();cat?.close();assoc?.close();}
 }catch{return null;}
}

// Internal qualified-authority handoff for the existing operational session,
// including review when no fiscal link is established. No new endpoint,
// no fiscal row creation, no signing capability and no automatic execution.
export async function handleRubiVerifiedSessionAssociation(grant:Grant,input:Readonly<{
 // The direct independent-review path remains supported. A native
 // observation must resolve its exact existing ingestion/chapter tuple;
 // it is never itself a signed decision or a sale.
 sessionId:string;decisionWire:string;associationWire:string;previousAssociationRevision:string|null;
 capture?:RubiCapturePointer
}>,outer:AbortSignal){
 const enabled=()=>process.env.MONITORIA_RUBI_SESSION_PANEL_ENABLED==="true"&&
   process.env.MONITORIA_RUBI_VERIFIED_VISIT_PUBLICATION_ENABLED==="true"&&
   process.env.MONITORIA_RUBI_PAIR_PUBLICATION_ENABLED==="true";
 if(!enabled()||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).test(input.sessionId)||
   typeof input.decisionWire!=="string"||Buffer.byteLength(input.decisionWire)>64*1024||
   typeof input.associationWire!=="string"||Buffer.byteLength(input.associationWire)>8192)return null;
 const c=rubiPublicationConfig(grant);if(!c)return null;
 const {config}=c,b=config.bindings;
 const signal=AbortSignal.any([outer,AbortSignal.timeout(80000)]);
 try{
  // Use the existing authorized reviewer session, not an admin bypass or the
  // daily Agent's fiscal grant alone. The independent decision must be supplied.
  const user=await getAuthenticatedUser();
  if(!user||!await rubiLivePrincipal(b.organizationId)(user.id,signal))return null;
  const reviewerId=user.id;
  const capture=input.capture===undefined?undefined:{...input.capture};
  async function load(active:AbortSignal){
   const v=capture===undefined
     ?await getOperationalSessionEvidenceSnapshot(b.organizationId,b.siteId,config.scope[0].camera,
        b.cameras[0].profileId,input.sessionId,active)
     :await getOperationalSessionForRubiCapture(b.organizationId,b.siteId,config.scope[0].camera,
        b.cameras[0].agentId,b.cameras[0].profileId,capture,async(pointer,readSignal)=>{
          // event_ingestions is service-role-only by the existing schema.
          // Do NOT expose it through RLS changes or user-supplied filters.
          if(!enabled()||readSignal.aborted||!await rubiLivePrincipal(b.organizationId)(reviewerId,readSignal)||
            !await rubiLiveCaptureScope(config.scope,b,Date.parse(pointer.startedAt),readSignal))return null;
          const admin=createAdminClient();
          const row=await admin.from("event_ingestions")
            .select("organization_id,camera_id,source_agent_id,agent_event_id,capture_session_id,analysis_job_id,started_at,ended_at,status")
            .eq("organization_id",b.organizationId).eq("camera_id",config.scope[0].camera)
            .eq("source_agent_id",b.cameras[0].agentId).eq("agent_event_id",pointer.agentEventId)
            .eq("capture_session_id",pointer.captureSessionId).eq("status","completed").limit(2).abortSignal(readSignal);
          return !readSignal.aborted&&!row.error?row.data:null;
        },active);
   // The independent reviewer still supplies the exact existing target;
   // the detector's captureSessionId cannot substitute for sessionId.
   return v&&v.id===input.sessionId?rubiSessionAnchor(v,b,config.scope[0].camera):null;
  }
  const a=await load(signal);if(!a)return null;
  const signed=readRubiSessionAssociation(input.associationWire,c.scopeDigest,a,config.authorityPublicKeySpki,Date.now());
  if(!signed)return null;
  const recheck=async(active:AbortSignal)=>{
   if(!enabled()||active.aborted||!await rubiLivePrincipal(b.organizationId)(user.id,active))return false;
   const current=await load(active);
   return !active.aborted&&current?.lookup===a.lookup&&current.revision===a.revision;
  };
  const au=openRubiAuthorityStore(c.authority,signal,true),cat=openRubiCatalogStore(c.catalog,signal,true),
   assoc=openRubiAssociationStore(c.authority,signal,true);
  try{
   if(!au||!cat||!assoc)return null;
   const authority=createRubiVisitAuthority({enabled:true,scope:config.scope,bindings:b,publicKeySpki:config.authorityPublicKeySpki},
     au.store,rubiLiveBinding(config.scope,b),rubiLivePrincipal(b.organizationId));
   const catalog=createRubiVisitCatalog(config,cat.store,(e,s)=>indexRubiVisitStorage(config.media,e,s));
   if(!authority||!catalog)return null;
   let attempted=false;
   return await commitRubiSessionAssociation({scopeDigest:c.scopeDigest,anchor:a,wire:input.associationWire,
    publicKeySpki:config.authorityPublicKeySpki,previousAssociationRevision:input.previousAssociationRevision},
    assoc.store,async(slot,active)=>{
     const current=await authority.publication(slot,active);
     if(current||attempted||active.aborted)return current;
     attempted=true;
     const v=await authority.acceptSignedDecision(slot,input.decisionWire,active);
     if(v?.state!=="active"||v.revision!==signed.association.authorityRevision)return null;
     return authority.publication(slot,active);
    },catalog.publish,recheck,signal);
  }finally{au?.close();cat?.close();assoc?.close();}
 }catch{return null;}
}

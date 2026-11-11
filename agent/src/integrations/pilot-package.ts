export const PDV_PILOT_VARIANT = "pdv-diagnostic-pilot" as const;
/** This policy is imported only by the dedicated pilot binary, never the
 * ordinary 1.0.6 entrypoint. Server capabilities still authorize every camera. */
export function configurePdvPilotEnvironment(env:Record<string,string|undefined>){
 env.MONITORIA_PDV_TEMPORAL_ENABLED="true";
 env.MONITORIA_PDV_ACTIVITY_ENABLED="false"; // Receipt-led capture supersedes motion-based diagnostic sessions.
 env.MONITORIA_PDV_SALE_CLIPS_ENABLED="true";
 env.MONITORIA_PDV_TIMING_ENABLED="false";
 env.MONITORIA_PDV_SOURCE_TIMING_ENABLED="false";
 env.MONITORIA_INTEGRATIONS_EXPERIMENTAL="false";
}
export function pdvPilotPackageInfo(env:Readonly<Record<string,string|undefined>>){
 return {contractVersion:1,variant:PDV_PILOT_VARIANT,coreVersion:"1.0.6",diagnosticOnly:true,
  temporalEnabled:env.MONITORIA_PDV_TEMPORAL_ENABLED==="true",activityEnabled:env.MONITORIA_PDV_ACTIVITY_ENABLED==="true",
  receiptVideoEnabled:env.MONITORIA_PDV_SALE_CLIPS_ENABLED==="true",
  experimentalTimingEnabled:env.MONITORIA_PDV_TIMING_ENABLED==="true"||env.MONITORIA_PDV_SOURCE_TIMING_ENABLED==="true"||env.MONITORIA_INTEGRATIONS_EXPERIMENTAL==="true",
  productionReconciliationReady:false};
}
const wrapped=Symbol("pdvPilotStatus");
/** Reports the actual running service variant over existing private IPC. */
export function installPdvPilotStatus(service:{prototype:object},env:Readonly<Record<string,string|undefined>>){
 const proto=service.prototype as Record<string|symbol,unknown>;
 if(proto[wrapped])return;proto[wrapped]=true;
 for(const name of ["statusPayload","diagnosePayload"]){
  const original=proto[name];if(typeof original!=="function")continue;
  proto[name]=async function(this:unknown,...args:unknown[]){
   const payload=await original.apply(this,args);
   const runtime=this as Record<string,unknown>;
   return {...payload,pdvPilot:pdvPilotPackageInfo(env),
    pdvSaleClips:{delivered:Number(runtime.__pdvSaleClipsDelivered??0),
      failed:Number(runtime.__pdvSaleClipsFailed??0)}};
  };
 }
}
/** Whitelist local observations only. Neither a live service nor a camera count
 * proves server acceptance, authorized sale association or counting accuracy. */
export function pdvPilotReadiness(raw:unknown,now=Date.now()){
 const s=raw&&typeof raw==="object"?raw as Record<string,unknown>:{};
 const p=s.pdvPilot as Record<string,unknown>|undefined,a=s.pdvActivity as Record<string,unknown>|undefined;
 const correctVariant=p?.variant===PDV_PILOT_VARIANT&&p.temporalEnabled===true&&
  (p.receiptVideoEnabled===true||p.activityEnabled===true)&&p.experimentalTimingEnabled===false;
 const paired=s.paired===true&&s.unauthorized!==true;
 const sync=typeof s.lastSyncAt==="string"?Date.parse(s.lastSyncAt):NaN;
 const recentConfiguration=Number.isFinite(sync)&&sync<=now+2000&&now-sync<=600000;
 const watching=typeof a?.watching==="number"&&Number.isSafeInteger(a.watching)&&a.watching>=0?a.watching:0;
 const receipt=s.pdvSaleClips as Record<string,unknown>|undefined;
 const receiptDelivered=typeof receipt?.delivered==="number"&&Number.isSafeInteger(receipt.delivered)&&receipt.delivered>=0?receipt.delivered:0;
 const dedicated=p?.receiptVideoEnabled===true;
 const camerasRunning=typeof s.camerasRunning==="number"&&Number.isSafeInteger(s.camerasRunning)&&s.camerasRunning>=0?s.camerasRunning:0;
 const activeWatchers=dedicated?camerasRunning:watching;
 const observed=dedicated?receiptDelivered>0:
  typeof a?.activityFrames==="number"&&Number.isSafeInteger(a.activityFrames)&&a.activityFrames>0;
 const missing:string[]=[];
 if(!correctVariant)missing.push("service_variant_unconfirmed");if(!paired)missing.push("pairing_unavailable");
 if(!recentConfiguration)missing.push("fresh_configuration_unconfirmed");if(!activeWatchers)missing.push(dedicated?"receipt_camera_capture_unconfirmed":"authorized_activity_subscription_unconfirmed");
 if(!observed)missing.push(dedicated?"receipt_video_server_acceptance_unconfirmed":"activity_frames_unconfirmed");
 missing.push("server_acceptance_not_reported","timing_and_complete_purchase_not_homologated");
 return {contractVersion:1,variant:PDV_PILOT_VARIANT,status:correctVariant&&paired&&recentConfiguration&&activeWatchers>0&&observed?"local_observation_only":"blocked",
  serviceVariantConfirmed:correctVariant,paired,recentConfiguration,watchingCameras:activeWatchers,activityFramesObserved:observed,receiptVideosDelivered:receiptDelivered,
  outbox:"not_reported",lastServerAcceptance:"not_reported",endToEndReady:false,productionReconciliationReady:false,missing};
}

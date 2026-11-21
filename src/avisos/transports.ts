import { pushAppForOrigin } from "./push-config";
import { getAvisoKind } from "./rule-catalog";
import { gatewayEnvelope, gatewayDigest, gatewayRpc, queryAndReconcileGateway, GATEWAY_URL } from "./gateway-client";
export { gatewayEnvelope } from "./gateway-client";
import type { AvisoDatabase, AvisoTransport, ProviderOutcome } from "./processor";

/** These adapters have NO production caller/schedule and are OFF unless explicitly
 * approved. They are not enrollment APIs. No customer free text/images enter payloads. */
async function smallJson(response:Response):Promise<Record<string,unknown>>{
 const reader=response.body?.getReader();if(!reader)throw Error("provider_response_empty");
 const chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>16384)throw Error("provider_response_large");chunks.push(part.value);}}
 catch(error){void reader.cancel().catch(()=>{});throw error;}
 finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let pos=0;for(const chunk of chunks){bytes.set(chunk,pos);pos+=chunk.byteLength;}
 const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
 if(!value || typeof value!=="object" || Array.isArray(value))throw Error("provider_response_invalid");return value as Record<string,unknown>;
}
const unknown=():ProviderOutcome=>({outcome:"unknown"});
/** Only PDV notices carry a short detail; every other kind keeps its label. */
export function pushText(label:string,permit:Readonly<{alertCode:string;detail?:string|null}>){
 const detail=permit.detail?.trim();
 return permit.alertCode==="pdv_item_difference"&&detail&&detail.length>=3&&detail.length<=240&&
  !/[\x00-\x1f\x7f]/.test(detail)?detail:label;
}
export function createOneSignalTransport(input:{approved?:boolean;keyForApp:(appId:string)=>string|undefined;fetch?:typeof fetch}):AvisoTransport{
 return {async send(permit,signal){
  if(!input.approved)return {outcome:"rejected",receipt:"local:transport-off"};
  const app=permit.origin?pushAppForOrigin(permit.origin):null,key=app?input.keyForApp(app.appId):null;
  const kind=getAvisoKind(permit.alertCode);
  // One OneSignal request/receipt per event+recipient, even with many consented devices.
  // Never send beyond the bounded, database-confirmed subscription list.
  const destinations=permit.pushDestinations??[permit.destination];
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if(permit.channel!=="push" || !app || app.appId!==permit.appId || !key || !kind ||
    !uuid.test(permit.destination) || destinations.length===0 || destinations.length>2000 ||
    destinations.some(id=>!uuid.test(id)) || new Set(destinations).size!==destinations.length ||
    !destinations.includes(permit.destination))
    return {outcome:"rejected",receipt:"local:invalid-permit"};
  try{
   const r=await (input.fetch??fetch)("https://api.onesignal.com/notifications",{method:"POST",redirect:"error",cache:"no-store",
    signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),headers:{Authorization:"Key "+key,"Content-Type":"application/json"},
    body:JSON.stringify({app_id:app.appId,include_subscription_ids:destinations,idempotency_key:permit.idempotencyKey,
     headings:{en:"MonitorIA",pt:"MonitorIA"},contents:{en:pushText(kind.label,permit),pt:pushText(kind.label,permit)},url:app.origin+"/avisos/e/"+permit.receiptId})});
   const data=await smallJson(r);
   if(r.ok && typeof data.id==="string" && /^[0-9a-f-]{36}$/i.test(data.id))return {outcome:"accepted",receipt:data.id};
   // Explicit provider validation/auth refusal is definitive. Timeout, conflict,
   // rate limiting, malformed success and 5xx are uncertain, never auto-retried.
   if([400,401,403].includes(r.status) && data.errors && !data.id)return {outcome:"rejected",receipt:"onesignal:http-"+r.status};
   return unknown();
  }catch{return unknown();}
 }};
}
/** POST at most once after durable prepare/permit. Settlement always uses a fresh
 * authenticated query of the committed receipt; neither HTTP status nor a POST
 * acceptance response alone can release or consume a credit. */
export function createGatewayTransport(input:{approved?:boolean;secret:string;db?:AvisoDatabase;fetch?:typeof fetch;now?:()=>number}):AvisoTransport{
 return {async send(permit,signal){
  if(!input.approved)return {outcome:"rejected",receipt:"local:transport-off"};
  if(!input.db)return unknown();
  const ref={dispatchId:permit.dispatchId,claimToken:permit.claimToken,organizationId:permit.organizationId,
   channel:permit.channel as "sms"|"whatsapp",requestDigest:""};
  try{
   const envelope=gatewayEnvelope(permit,input.secret,input.now?.());
   ref.requestDigest=gatewayDigest(envelope.body);
   const prepared=await gatewayRpc(input.db,"aviso_gateway_prepare",{p_dispatch:permit.dispatchId,p_token:permit.claimToken,p_body:envelope.body});
   if(!prepared || typeof prepared!=="object" || !("requestDigest" in prepared) || prepared.requestDigest!==ref.requestDigest)return unknown();
   const post=await gatewayRpc(input.db,"aviso_gateway_post_once",{p_dispatch:permit.dispatchId,p_token:permit.claimToken});
   if(post!==null){
    if(typeof post!=="object" || !("body" in post) || post.body!==envelope.body || !("requestDigest" in post) || post.requestDigest!==ref.requestDigest)return unknown();
    try{
     const response=await (input.fetch??fetch)(GATEWAY_URL,{method:"POST",redirect:"error",cache:"no-store",
      signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),...envelope});
     // A possibly lost response is not proof of the persisted state. Query below.
     void response.body?.cancel().catch(()=>{});
    }catch{/* Request may already have reached the provider. Never repeat POST. */}
   }
   const verified=await queryAndReconcileGateway({...input,db:input.db,reference:ref,signal});
   return verified.applied ? {outcome:"reconciled",status:verified.status} : unknown();
  }catch{return unknown();}
 }};
}

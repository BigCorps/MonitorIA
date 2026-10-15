import { createHmac } from "node:crypto";
import { pushAppForOrigin } from "./push-config";
import { getAvisoKind } from "./rule-catalog";
import type { AvisoTransport, ProviderOutcome, SendPermit } from "./processor";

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
export function createOneSignalTransport(input:{approved?:boolean;keyForApp:(appId:string)=>string|undefined;fetch?:typeof fetch}):AvisoTransport{
 return {async send(permit,signal){
  if(!input.approved)return {outcome:"rejected",receipt:"local:transport-off"};
  const app=permit.origin?pushAppForOrigin(permit.origin):null,key=app?input.keyForApp(app.appId):null;
  const kind=getAvisoKind(permit.alertCode);
  if(permit.channel!=="push" || !app || app.appId!==permit.appId || !key || !kind || !/^[0-9a-f-]{36}$/i.test(permit.destination))return {outcome:"rejected",receipt:"local:invalid-permit"};
  try{
   const r=await (input.fetch??fetch)("https://api.onesignal.com/notifications",{method:"POST",redirect:"error",cache:"no-store",
    signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),headers:{Authorization:"Key "+key,"Content-Type":"application/json"},
    body:JSON.stringify({app_id:app.appId,include_subscription_ids:[permit.destination],idempotency_key:permit.idempotencyKey,
     headings:{en:"MonitorIA",pt:"MonitorIA"},contents:{en:kind.label,pt:kind.label},url:app.origin+"/avisos/e/"+permit.receiptId})});
   const data=await smallJson(r);
   if(r.ok && typeof data.id==="string" && /^[0-9a-f-]{36}$/i.test(data.id))return {outcome:"accepted",receipt:data.id};
   // Explicit provider validation/auth refusal is definitive. Timeout, conflict,
   // rate limiting, malformed success and 5xx are uncertain, never auto-retried.
   if([400,401,403].includes(r.status) && data.errors && !data.id)return {outcome:"rejected",receipt:"onesignal:http-"+r.status};
   return unknown();
  }catch{return unknown();}
 }};
}
export function gatewayEnvelope(permit:SendPermit,secret:string,now=Date.now()){
 const kind=getAvisoKind(permit.alertCode);
 if(permit.channel==="push" || !kind || !permit.consentReference || !/^55[1-9][0-9]{9,10}$/.test(permit.destination) || secret.length<32)throw Error("gateway_permit_invalid");
 const body=JSON.stringify({messageId:permit.idempotencyKey,organizationId:permit.organizationId,ruleId:permit.ruleId,evidenceReceiptId:permit.receiptId,
  channel:permit.channel,phoneE164:permit.destination,title:kind.label,cameraName:"Operação monitorada",occurredAt:permit.observedAt,consentReference:permit.consentReference});
 if(Buffer.byteLength(body,"utf8")>2500)throw Error("gateway_body_large");
 const timestamp=String(Math.floor(now/1000));
 return {body,headers:{"Content-Type":"application/json","x-monitoria-request-id":permit.idempotencyKey,"x-monitoria-timestamp":timestamp,
  "x-monitoria-signature":createHmac("sha256",secret).update(timestamp+"\n"+permit.idempotencyKey+"\n").update(body).digest("hex")}};
}
/** Central PR64 currently returns only 503/409. There is deliberately NO guessed
 * acceptance response: until its atomic antireplay/ACK contract is approved, even
 * a 2xx is UNKNOWN and cannot consume a credit. */
export function createGatewayTransport(input:{approved?:boolean;secret:string;fetch?:typeof fetch}):AvisoTransport{
 return {async send(permit,signal){
  if(!input.approved)return {outcome:"rejected",receipt:"local:transport-off"};
  try{
   const envelope=gatewayEnvelope(permit,input.secret);
   const r=await (input.fetch??fetch)("https://www.minhai.app/api/internal/monitoria-avisos",{method:"POST",redirect:"error",cache:"no-store",
    signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),...envelope});
   const data=await smallJson(r);
   if((r.status===503 && data.error==="channel_disabled") || (r.status===409 && data.error==="provider_dispatch_not_approved"))return {outcome:"rejected",receipt:"gateway:"+String(data.error)};
   return unknown();
  }catch{return unknown();}
 }};
}

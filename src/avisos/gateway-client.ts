import { createHash } from "node:crypto";
import { z } from "zod";
import { monitoriaSignature,MonitoriaNotificationSchema } from "./gateway-notification-contract";
import { monitoriaQuerySignature,MonitoriaResultQuerySchema,MonitoriaResultSchema,verifyMonitoriaResultSignature } from "./gateway-result-contract";
import type {AvisoDatabase,SendPermit} from "./processor";
export const GATEWAY_URL="https://www.minhai.app/api/internal/monitoria-avisos";
const Reference=z.object({dispatchId:z.string().uuid(),claimToken:z.string().uuid(),organizationId:z.string().uuid(),channel:z.enum(["sms","whatsapp"]),requestDigest:z.string().regex(/^[a-f0-9]{64}$/)});
export type GatewayReference=z.infer<typeof Reference>;
export function gatewayEnvelope(permit:SendPermit,secret:string,now=Date.now()){
 if(secret.length<32 || permit.channel==="push")throw Error("gateway_permit_invalid");
 const message=MonitoriaNotificationSchema.parse({version:"monitoria.aviso.v1",messageId:permit.idempotencyKey,organizationId:permit.organizationId,
  ruleId:permit.ruleId,evidenceReceiptId:permit.receiptId,channel:permit.channel,phoneE164:permit.destination,alertCode:permit.alertCode,
  cameraId:permit.cameraId,lastObservedAt:permit.observedAt,consentReference:permit.consentReference});
 const body=JSON.stringify(message);if(Buffer.byteLength(body)>2500)throw Error("gateway_body_large");
 const timestamp=String(Math.floor(now/1000));
 return {body,headers:{"Content-Type":"application/json","x-monitoria-request-id":message.messageId,"x-monitoria-timestamp":timestamp,
  "x-monitoria-signature":monitoriaSignature(secret,timestamp,message.messageId,body)}};
}
async function boundedBody(response:Response){
 const reader=response.body?.getReader();if(!reader)throw Error("gateway_result_missing");
 const bytes=new Uint8Array(4096);let size=0;
 try{for(;;){const chunk=await reader.read();if(chunk.done)break;if(chunk.value.length>bytes.length-size)throw Error("gateway_result_large");bytes.set(chunk.value,size);size+=chunk.value.length;}}
 catch(error){void reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
 return new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,size));
}
export async function gatewayRpc(db:AvisoDatabase,name:string,args:Record<string,unknown>={}){
 const {data,error}=await db.rpc(name,args);if(error)throw Error("gateway_persistence_unavailable");return data;
}
/** A signed POST response is not settlement. Always consult the durable result.
 * 404/409/503, timeout, wrong tenant/digest, stale signature and in-progress never refund. */
export async function queryAndReconcileGateway(input:{db:AvisoDatabase;reference:GatewayReference;secret:string;fetch?:typeof fetch;signal?:AbortSignal;now?:()=>number}){
 const ref=Reference.parse(input.reference);if(input.secret.length<32)throw Error("gateway_secret_required");
 const now=input.now??Date.now;
 const body=JSON.stringify(MonitoriaResultQuerySchema.parse({version:"monitoria.aviso.query.v1",messageId:ref.dispatchId,organizationId:ref.organizationId,requestDigest:ref.requestDigest}));
 const timestamp=String(Math.floor(now()/1000));
 const response=await (input.fetch??fetch)(GATEWAY_URL+"/result",{method:"POST",redirect:"error",cache:"no-store",
  signal:input.signal?AbortSignal.any([input.signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000),
  headers:{"Content-Type":"application/json","x-monitoria-request-id":ref.dispatchId,"x-monitoria-timestamp":timestamp,
   "x-monitoria-signature":monitoriaQuerySignature(input.secret,timestamp,ref.dispatchId,body)},body});
 if(!response.ok){void response.body?.cancel().catch(()=>{});return {status:"unknown",applied:false} as const;}
 const raw=await boundedBody(response),proofTime=response.headers.get("x-monitoria-result-timestamp")??"",signature=response.headers.get("x-monitoria-result-signature")??"";
 if(!verifyMonitoriaResultSignature({secret:input.secret,timestamp:proofTime,messageId:ref.dispatchId,rawBody:raw,received:signature,now:now()}))return {status:"unknown",applied:false} as const;
 const parsed=MonitoriaResultSchema.safeParse(JSON.parse(raw));
 if(!parsed.success)return {status:"unknown",applied:false} as const;
 const proof=parsed.data;
 if(proof.messageId!==ref.dispatchId || proof.organizationId!==ref.organizationId || proof.requestDigest!==ref.requestDigest || proof.channel!==ref.channel)return {status:"unknown",applied:false} as const;
 const result=await gatewayRpc(input.db,"aviso_gateway_apply_result",{p_dispatch:ref.dispatchId,p_token:ref.claimToken,p_result:raw,p_signature:signature,p_timestamp:proofTime});
 const applied=z.object({status:z.enum(["accepted","refunded","manual_review","sending"])}).parse(result);
 return {status:applied.status==="accepted"?"accepted":applied.status==="refunded"?"rejected":"unknown",applied:true} as const;
}
/** Query-only recovery, separately gated from delivery. Never POST the message again,
 * even after missing receipts, expired TTLs or a restart. No production caller/cron. */
export async function reconcileGatewayBatch(input:{db:AvisoDatabase;enabled?:boolean;secret:string;fetch?:typeof fetch;limit?:number;now?:()=>number}){
 if(!input.enabled)return {checked:0,settled:0};
 const limit=input.limit??10;if(!Number.isInteger(limit)||limit<1||limit>50)throw Error("gateway_reconcile_limit_invalid");
 const pending=z.array(Reference).max(50).parse(await gatewayRpc(input.db,"aviso_gateway_pending",{p_limit:limit}));
 let settled=0;
 for(const reference of pending){
  try{const result=await queryAndReconcileGateway({...input,reference});if(result.status!=="unknown")settled++;}
  catch{/* Missing/unverified response or failed commit retains the existing reservation. */}
 }
 return {checked:pending.length,settled};
}
export function gatewayDigest(body:string){return createHash("sha256").update(body).digest("hex");}

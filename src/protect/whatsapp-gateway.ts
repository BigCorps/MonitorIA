import { createHash, createHmac } from "node:crypto";
import { MonitoriaResultSchema, verifyMonitoriaResultSignature, monitoriaQuerySignature } from "@/src/avisos/gateway-result-contract";

const endpoint = "https://www.minhai.app/api/internal/monitoria-protect-whatsapp";
const resultEndpoint = "https://www.minhai.app/api/internal/monitoria-avisos/result";
type Identity = { id: string; organizationId: string };
type Outcome = { state: "accepted" | "rejected" | "unknown"; receipt: string | null };
const unknown: Outcome = {state:"unknown",receipt:null};
const payload = (i:Identity) => JSON.stringify({version:"monitoria.protect.whatsapp.v1",messageId:i.id,organizationId:i.organizationId,channel:"whatsapp"});
async function readProof(r:Response,i:Identity,digest:string,secret:string):Promise<Outcome>{
 if(!r.ok||!r.body){void r.body?.cancel().catch(()=>{});return unknown;}
 const reader=r.body.getReader();const bytes=new Uint8Array(4096);let size=0;
 try{for(;;){const part=await reader.read();if(part.done)break;if(size+part.value.length>bytes.length){void reader.cancel().catch(()=>{});return unknown;}
  bytes.set(part.value,size);size+=part.value.length;}}finally{reader.releaseLock();}
 const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,size));
 if(!verifyMonitoriaResultSignature({secret,messageId:i.id,rawBody:raw,
  timestamp:r.headers.get("x-monitoria-result-timestamp")??"",received:r.headers.get("x-monitoria-result-signature")??""}))return unknown;
 const p=MonitoriaResultSchema.safeParse(JSON.parse(raw));
 if(!p.success||p.data.messageId!==i.id||p.data.organizationId!==i.organizationId||p.data.requestDigest!==digest||p.data.channel!=="whatsapp")return unknown;
 if(p.data.state==="accepted"&&p.data.providerMessageId?.startsWith("wamid."))return {state:"accepted",receipt:p.data.providerMessageId};
 if(p.data.state==="rejected")return {state:"rejected",receipt:null};
 return unknown;
}
function headers(i:Identity,timestamp:string,signature:string){
 return {"Content-Type":"application/json","x-monitoria-request-id":i.id,"x-monitoria-timestamp":timestamp,"x-monitoria-signature":signature};
}
export async function queryProtectWhatsapp(i:Identity,secret:string,provider=fetch):Promise<Outcome>{
 if(secret.length<32)return unknown;
 try{
  const requestDigest=createHash("sha256").update(payload(i)).digest("hex");
  const body=JSON.stringify({version:"monitoria.aviso.query.v1",messageId:i.id,organizationId:i.organizationId,requestDigest});
  const at=String(Math.floor(Date.now()/1000));
  const r=await provider(resultEndpoint,{method:"POST",headers:headers(i,at,monitoriaQuerySignature(secret,at,i.id,body)),
   body,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(4500)});
  return await readProof(r,i,requestDigest,secret);
 }catch{return unknown;}
}
/** The gateway authorizes using the persisted Protect claim, not caller-provided phone or text.
 * POST exactly once; a lost or unsigned result never causes a second send. */
export async function sendProtectWhatsapp(i:Identity,secret:string,provider=fetch):Promise<Outcome>{
 if(secret.length<32)return unknown;
 try{
  const body=payload(i),at=String(Math.floor(Date.now()/1000)),digest=createHash("sha256").update(body).digest("hex");
  const signature=createHmac("sha256",secret).update("monitoria-protect-v1\nPOST\n/api/internal/monitoria-protect-whatsapp\n"+at+"\n"+i.id+"\n").update(body).digest("hex");
  const r=await provider(endpoint,{method:"POST",headers:headers(i,at,signature),body,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(24000)});
  const result=await readProof(r,i,digest,secret);
  if(result.state!=="unknown")return result;
 }catch{/* Consult durable result only; do not repeat POST. */}
 return queryProtectWhatsapp(i,secret,provider);
}

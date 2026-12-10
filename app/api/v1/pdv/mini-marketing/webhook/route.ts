import {createHash} from "node:crypto";
import {NextResponse} from "next/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {webhookV1} from "@/src/pdv/webhook-v1-contract";
import {normalizeMiniMarketingReceipt} from "@/src/pdv/mini-marketing-webhook-v1";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const response=(status:number,body:object,headers:Record<string,string>={})=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store",...headers}});
const fail=(status:number,error:string)=>response(status,{success:false,error});
async function read(request:Request){
 const reader=request.body?.getReader();
 if(!reader)throw new Error("invalid_json");
 const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>256*1024){await reader.cancel();throw new Error("payload_too_large");}
   raw+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(raw+decoder.decode());
 }finally{reader.releaseLock();}
}
export async function POST(request:Request){
 // Fail closed until the separate operational credential ledger has been
 // reviewed, migrated and explicitly enabled. Sandbox credentials never work here.
 if(process.env.MONITORIA_PDV_WEBHOOK_V1_ENABLED!=="true")return fail(503,"temporarily_unavailable");
 const token=request.headers.get("authorization")?.match(/^Bearer (mwh_live_[A-Za-z0-9_-]{43})$/)?.[1];
 if(!token)return fail(401,"invalid_credential");
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return fail(400,"invalid_json");
 let raw:unknown;
 try{raw=await read(request);}catch(e){
  const tooLarge=e instanceof Error&&e.message==="payload_too_large";
  return fail(tooLarge?413:400,tooLarge?"payload_too_large":"invalid_json");
 }
 const parsed=webhookV1.safeParse(raw);
 if(!parsed.success)return response(422,{success:false,error:"validation_error",details:parsed.error.issues.slice(0,20).map(i=>({field:i.path.join("."),message:"Campo inválido ou obrigatório"}))});
 const event=parsed.data;
 // Normalization is not authorization. The service-only RPC verifies
 // token, store, terminal, module, camera, zone and activation in one transaction.
 const projection=normalizeMiniMarketingReceipt(event,{storeId:event.store_id,terminalId:event.terminal_id});
 try{
  const {data,error}=await createAdminClient().rpc("pdv_webhook_accept_v1",{
   p_token_hash:createHash("sha256").update(token).digest("hex"),p_event:event,p_projection:projection
  });
  if(error)return fail(503,"temporarily_unavailable");
  switch(data){
   case "unauthorized":return fail(401,"invalid_credential");
   case "store_forbidden":return fail(403,"store_not_authorized");
   case "terminal_forbidden":return fail(403,"terminal_not_authorized");
   case "conflict":return fail(409,"event_or_revision_conflict");
   case "rate_limited":return response(429,{success:false,error:"rate_limited"},{"Retry-After":"60"});
   case "accepted":case "accepted_gap":
    return response(202,{success:true,status:"accepted",event_id:event.event_id,...(data==="accepted_gap"?{revision_gap:true}:{})});
   case "duplicate":case "historical":return response(200,{success:true,status:data,event_id:event.event_id});
   default:return fail(503,"temporarily_unavailable");
  }
 }catch{return fail(503,"temporarily_unavailable");}
}

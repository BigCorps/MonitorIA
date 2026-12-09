import {createHash} from "node:crypto";
import {NextResponse} from "next/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {webhookV1} from "@/src/pdv/webhook-v1-contract";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(status:number,body:object,headers:Record<string,string>={})=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store",...headers}});
const fail=(status:number,error:string)=>reply(status,{success:false,error});
const maxBytes=256*1024;
async function read(request:Request){
  const reader=request.body?.getReader();
  if(!reader)throw new Error("invalid_json");
  const decoder=new TextDecoder("utf-8",{fatal:true}); let result="",count=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;
      count+=value.byteLength;if(count>maxBytes){await reader.cancel();throw new Error("payload_too_large");}
      result+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(result+decoder.decode());
  }finally{reader.releaseLock();}
}
export async function POST(request:Request){
  const token=request.headers.get("authorization")?.match(/^Bearer (mwh_test_[A-Za-z0-9_-]{43})$/)?.[1];
  if(!token)return fail(401,"invalid_credential");
  if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return fail(400,"invalid_json");
  let raw:unknown;
  try{raw=await read(request);}catch(e){return fail(e instanceof Error&&e.message==="payload_too_large"?413:400,e instanceof Error&&e.message==="payload_too_large"?"payload_too_large":"invalid_json");}
  const parsed=webhookV1.safeParse(raw);
  if(!parsed.success)return reply(422,{success:false,error:"validation_error",details:parsed.error.issues.slice(0,20).map(i=>({field:i.path.join("."),message:"Campo inválido ou obrigatório"}))});
  try{
    const {data,error}=await createAdminClient().rpc("pdv_sandbox_accept_v1",{
      p_token_hash:createHash("sha256").update(token).digest("hex"),p_event:parsed.data
    });
    if(error)return fail(503,"temporarily_unavailable");
    const status=typeof data==="string"?data:"";
    if(status==="unauthorized")return fail(401,"invalid_credential");
    if(status==="store_forbidden")return fail(403,"store_not_authorized");
    if(status==="terminal_forbidden")return fail(403,"terminal_not_authorized");
    if(status==="conflict")return fail(409,"event_or_revision_conflict");
    if(status==="rate_limited")return reply(429,{success:false,error:"rate_limited"},{"Retry-After":"60"});
    if(status==="accepted"||status==="accepted_gap")return reply(202,{success:true,status:"accepted",event_id:parsed.data.event_id,...(status==="accepted_gap"?{revision_gap:true}:{})});
    if(status==="duplicate"||status==="historical")return reply(200,{success:true,status,event_id:parsed.data.event_id});
    return fail(503,"temporarily_unavailable");
  }catch{return fail(503,"temporarily_unavailable");}
}

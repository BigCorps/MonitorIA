import {NextResponse} from "next/server";
import {getPdvPurchaseScope} from "@/src/pdv-legal/pilot-access";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {purchaseDraftSchema} from "@/src/pdv-legal/purchase-draft";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const DREAMS="551ce365-83ed-40b4-9b28-574e0adb228f";
const TABLE="pdv_purchase_review_drafts";
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
async function scope(){
 const s=await getPdvPurchaseScope();
 return s&&s.organizationId===DREAMS&&process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID===DREAMS?s:null;
}
async function boundedJson(req:Request){
 const reader=req.body?.getReader();if(!reader)throw new Error("empty");
 let bytes=0,body="";const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>2_000_000)throw new Error("limit");body+=decoder.decode(value,{stream:true});}body+=decoder.decode();return JSON.parse(body) as unknown;}finally{await reader.cancel().catch(()=>{});}
}
export async function GET(req:Request){
 const s=await scope();if(!s)return reply({error:"forbidden"},403);
 const key=new URL(req.url).searchParams.get("key");
 if(key!==null&&!/^\d{44}$/.test(key))return reply({error:"invalid_key"},400);
 const query=createAdminClient().from(TABLE).select("payload,revision,updated_at").eq("organization_id",s.organizationId);
 const {data,error}=await (key===null?query.order("updated_at",{ascending:false}).limit(20):query.eq("nfe_key",key).limit(1));
 if(error)return reply({error:"drafts_unavailable"},503);
 return reply({drafts:(data??[]).map(r=>({...r.payload,revision:r.revision,updatedAt:r.updated_at}))});
}
export async function POST(req:Request){
 const s=await scope();if(!s)return reply({error:"forbidden"},403);
 // Same-origin only; this route never sends any request to the external PDV.
 const origin=req.headers.get("origin");
 if(!origin||origin!==new URL(req.url).origin)return reply({error:"origin_invalid"},403);
 let input:unknown;try{input=await boundedJson(req);}catch{return reply({error:"invalid_payload"},400);}
 const parsed=purchaseDraftSchema.safeParse(input);
 if(!parsed.success)return reply({error:"invalid_draft"},400);
 const d=parsed.data;
 // The seven pilot invoices have this recipient. Other CNPJs require an explicitly verified allowlist.
 if(d.purchase.recipientTaxId!=="46865793000102")return reply({error:"recipient_not_authorized"},400);
 const admin=createAdminClient();
 const key=d.purchase.key;
 if(d.revision===0){
   const {data,error}=await admin.from(TABLE).insert({organization_id:s.organizationId,nfe_key:key,payload:{purchase:d.purchase,branchCode:d.branchCode,decisions:d.decisions},revision:1,created_by:s.userId,updated_by:s.userId}).select("revision").single();
   if(error)return reply({error:error.code==="23505"?"duplicate_note":"drafts_unavailable"},error.code==="23505"?409:503);
   return reply({revision:data.revision},201);
 }
 const {data:old,error:readError}=await admin.from(TABLE).select("payload,revision").eq("organization_id",s.organizationId).eq("nfe_key",key).maybeSingle();
 if(readError)return reply({error:"drafts_unavailable"},503);
 if(!old||old.revision!==d.revision)return reply({error:"revision_conflict"},409);
 const previous=purchaseDraftSchema.safeParse({...old.payload,revision:old.revision});
 if(!previous.success)return reply({error:"stored_draft_invalid"},409);
 // Keep original parsed purchase immutable; only update the review decisions.
 if(JSON.stringify(previous.data.purchase)!==JSON.stringify(d.purchase))return reply({error:"purchase_immutable"},409);
 const {data,error}=await admin.from(TABLE).update({payload:{purchase:previous.data.purchase,branchCode:d.branchCode,decisions:d.decisions},revision:d.revision+1,updated_by:s.userId,updated_at:new Date().toISOString()}).eq("organization_id",s.organizationId).eq("nfe_key",key).eq("revision",d.revision).select("revision").maybeSingle();
 if(error)return reply({error:"drafts_unavailable"},503);
 if(!data)return reply({error:"revision_conflict"},409);
 return reply({revision:data.revision});
}

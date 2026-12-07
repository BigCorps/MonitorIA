import {NextResponse} from "next/server";
import {getPdvPurchaseScope} from "@/src/pdv-legal/pilot-access";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {purchaseDraftSchema} from "@/src/pdv-legal/purchase-draft";
import {mappingKey,type LearnedDecision} from "@/src/pdv-legal/purchase-mappings";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(req:Request){
 const scope=await getPdvPurchaseScope();if(!scope)return reply({error:"forbidden"},403);
 const supplier=new URL(req.url).searchParams.get("supplier");
 if(!supplier||!/^\d{14}$/.test(supplier))return reply({error:"invalid_supplier"},400);
 const admin=createAdminClient();
 const unique=new Map<string,LearnedDecision>();
 // Read all available supplier-specific drafts within a bounded scan. Never suggest
 // from a truncated history, which could hide contradictory older confirmations.
 const pageSize=25,maxPages=40;
 for(let page=0;page<maxPages;page++){
  const {data,error}=await admin.from("pdv_purchase_review_drafts").select("payload,revision,nfe_key")
   .eq("organization_id",scope.organizationId).eq("payload->purchase->>supplierTaxId",supplier)
   .order("nfe_key",{ascending:true}).range(page*pageSize,(page+1)*pageSize-1);
  if(error||!data)return reply({error:"history_unavailable"},503);
  for(const row of data){
   const parsed=purchaseDraftSchema.safeParse({...row.payload,revision:row.revision});
   if(!parsed.success)return reply({error:"history_invalid"},409);
   const d=parsed.data;
   const lines=new Map(d.purchase.lines.map(l=>[l.position,l]));
   for(const r of d.decisions){
    const line=lines.get(r.position);
    if(!r.approved||!line)continue;
    const key=mappingKey(supplier,line);
    if(key)unique.set(JSON.stringify([key,r.productCode,Number(r.factor)]),{supplierTaxId:supplier,line,productCode:r.productCode,factor:r.factor});
    if(unique.size>5000)return reply({error:"history_limit"},409);
   }
  }
  if(data.length<pageSize)return reply({history:[...unique.values()]});
 }
 return reply({error:"history_limit"},409);
}

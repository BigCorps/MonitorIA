import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import type {PdvMonitoringSale} from "./monitoring-sales";

/** Use only after receipt authorization and retention checks. Never query a
 * product by organization alone: each request is restricted to exact receipts. */
export async function loadPdvProductIntelligence(org:string,sales:readonly PdvMonitoringSale[]){
 const paid=[...new Map(sales.filter(s=>s.hasPaymentRecord===true&&!s.isReversed&&(s.totalAmount??0)>0).map(s=>[s.key,s])).values()];
 if(paid.length>5000)return null;
 const byTerminal=new Map<string,{branch:string;terminal:string;receipts:Map<string,PdvMonitoringSale>}>();
 for(const s of paid){
  let parts:string[];try{parts=s.key.split(":").map(decodeURIComponent);}catch{return null;}
  if(parts.length!==4||parts[0]!==org||parts[1]!==s.branchCode||parts[2]!==s.terminalId||!parts[3]||parts[3].length>200)return null;
  const k=JSON.stringify([s.branchCode,s.terminalId]);
  const group=byTerminal.get(k)??{branch:s.branchCode,terminal:s.terminalId,receipts:new Map()};
  group.receipts.set(parts[3],s);byTerminal.set(k,group);
 }
 const products=new Map<string,{name:string;units:number;receipts:number}>();
 const pairs=new Map<string,{names:[string,string];receipts:number}>();
 const admin=createAdminClient();
 for(const group of byTerminal.values()){
  const ids=[...group.receipts.keys()];
  for(let i=0;i<ids.length;i+=25){
   const batch=ids.slice(i,i+25);
   const {data,error}=await admin.from("pdv_legal_sale_items")
    .select("sale_id,product_code,product_name,quantity,is_cancelled")
    .eq("organization_id",org).eq("branch_code",group.branch).eq("terminal_id",group.terminal)
    .in("sale_id",batch).limit(1001);
   if(error||!data||data.length>=1001)return null;
   const byReceipt=new Map<string,Map<string,{name:string;units:number}>>();
   for(const row of data){
    const id=String(row.sale_id);
    if(!batch.includes(id))return null;
    if(row.is_cancelled===true)continue;
    const units=Number(row.quantity);
    const name=String(row.product_name??"").trim();
    const code=String(row.product_code??"").trim();
    if(!Number.isFinite(units)||units<=0||(!name&&!code))return null;
    const k=code||name;
    const receipt=byReceipt.get(id)??new Map<string,{name:string;units:number}>();
    const product=receipt.get(k)??{name:name||"Produto "+code,units:0};
    product.units+=units;receipt.set(k,product);byReceipt.set(id,receipt);
   }
   for(const id of batch){
    const receipt=byReceipt.get(id)??new Map<string,{name:string;units:number}>();
    const fiscal=group.receipts.get(id)!;
    const total=[...receipt.values()].reduce((sum,p)=>sum+p.units,0);
    // A failed or partial item sync must not be marketed as a full ranking.
    if(Math.abs(total-fiscal.registeredUnits)>0.0001||receipt.size>50)return null;
    const keys=[...receipt.keys()].sort();
    for(const k of keys){
     const p=receipt.get(k)!;
     const aggregate=products.get(k)??{name:p.name,units:0,receipts:0};
     aggregate.units+=p.units;aggregate.receipts++;products.set(k,aggregate);
    }
    for(let x=0;x<keys.length;x++)for(let y=x+1;y<keys.length;y++){
     const a=keys[x]!,b=keys[y]!,k=JSON.stringify([a,b]);
     const p=pairs.get(k)??{names:[receipt.get(a)!.name,receipt.get(b)!.name] as [string,string],receipts:0};
     p.receipts++;pairs.set(k,p);
    }
   }
  }
 }
 return {receipts:paid.length,products:[...products.values()].sort((a,b)=>b.units-a.units||a.name.localeCompare(b.name)).slice(0,10),
  pairs:[...pairs.values()].filter(p=>p.receipts>=2).sort((a,b)=>b.receipts-a.receipts||a.names.join().localeCompare(b.names.join())).slice(0,5)};
}

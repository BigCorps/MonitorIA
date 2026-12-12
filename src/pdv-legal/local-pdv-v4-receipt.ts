import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {v4FiscalSchema,type V4Fiscal} from "./local-pdv-v4-policy";

export type V4Receipt=Readonly<{fiscal:V4Fiscal;items:readonly {name:string;quantity:number;cancelled:boolean}[]}>;
export async function readV4Receipt(db:SupabaseClient,scope:{organizationId:string;branchCode:string;terminalId:string;saleId:string}):Promise<V4Receipt|null>{
 const apply=(table:"pdv_legal_sale_records"|"pdv_legal_sale_items",columns:string)=>db.from(table).select(columns)
  .eq("organization_id",scope.organizationId).eq("branch_code",scope.branchCode).eq("terminal_id",scope.terminalId).eq("sale_id",scope.saleId);
 const [sale,items]=await Promise.all([
  apply("pdv_legal_sale_records","registered_units,cancelled_units,has_payment_record,is_reversed").maybeSingle(),
  apply("pdv_legal_sale_items","line_position,product_name,product_code,quantity,is_cancelled").order("line_position",{ascending:true}).limit(101),
 ]);
 if(sale.error||items.error||!sale.data||!items.data||items.data.length>100)return null;
 const r=sale.data as unknown as {registered_units:unknown;cancelled_units:unknown;has_payment_record:unknown;is_reversed:unknown};
 if(r.registered_units==null||r.cancelled_units==null)return null;
 const normalized=items.data.map(raw=>{
  const row=raw as unknown as {line_position:unknown;product_name:unknown;product_code:unknown;quantity:unknown;is_cancelled:unknown};
  return {position:row.line_position,name:typeof row.product_name==="string"?row.product_name:"",code:row.product_code,quantity:row.quantity==null?NaN:Number(row.quantity),cancelled:row.is_cancelled};
 });
 if(normalized.some(x=>!Number.isSafeInteger(x.quantity)||x.quantity<=0||typeof x.cancelled!=="boolean"))return null;
 const fiscalFields={registeredUnits:Number(r.registered_units),cancelledUnits:Number(r.cancelled_units),hasPaymentRecord:r.has_payment_record,isReversed:r.is_reversed};
 const parsed=v4FiscalSchema.safeParse({...fiscalFields,revision:createHash("sha256").update(JSON.stringify({fiscalFields,normalized})).digest("hex")});
 if(!parsed.success)return null;
 // registered_units is the net number of active item units, not gross minus cancellations a second time.
 if(normalized.filter(x=>!x.cancelled).reduce((n,x)=>n+x.quantity,0)!==parsed.data.registeredUnits||
  normalized.filter(x=>x.cancelled).reduce((n,x)=>n+x.quantity,0)!==parsed.data.cancelledUnits)return null;
 return {fiscal:parsed.data,items:normalized.map(x=>({name:x.name.slice(0,200)||"Produto sem nome",quantity:x.quantity,cancelled:x.cancelled===true}))};
}

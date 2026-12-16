/** Onii export qualification, not a fiscal adapter or an authorization.
 * Return aggregates only; never publish this as a paid receipt or evidence.
 * Compare the two exports using the same bounded XLSX reader.
 */
import {readSalesXlsxRows} from "./xlsx-sales-diagnostic";
const COMMON=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)"] as const;
const ITEM=["Item","Cód. de Barras","Qtd","Total Item"] as const;
const states=["Sucesso","Cancelada","Recusada"] as const;
type State=typeof states[number];
const fail=(code:string):never=>{throw new Error(code)};
function scaled(raw:string,places:number):bigint{
 // No float arithmetic or implicit thousands-separator inference.
 const m=/^(\d{1,11})(?:[.,](\d{1,3}))?$/.exec(raw);
 if(!m||(m[2]?.length??0)>places)return fail("onii_invalid_decimal");
 return BigInt(m[1]+(m[2]??"").padEnd(places,"0"));
}
const key=(get:(name:string)=>string)=>JSON.stringify([get("Loja"),get("ID Transação")]);
function readTable(table:readonly (readonly string[])[],withItems:boolean){
 const head=table[0];const required=withItems?[...COMMON,...ITEM]:COMMON;
 if(!head||head.length>100||new Set(head).size!==head.length||required.some(x=>!head.includes(x))||table.length<2||table.length>10001)return fail("onii_invalid_layout");
 const index=new Map(head.map((x,i)=>[x,i]));
 return table.slice(1).map(row=>{
  if(row.length!==head.length)return fail("onii_invalid_row");
  const get=(name:string)=>row[index.get(name)??-1]??"";
  if(!get("Loja")||!get("ID Transação")||!get("Data / Hora (GMT -3)")||!states.includes(get("Status") as State))return fail("onii_invalid_identity_or_status");
  return get;
 });
}
export function reconcileOniiReports(summaryTable:readonly (readonly string[])[],itemsTable:readonly (readonly string[])[]){
 const summaries=readTable(summaryTable,false),items=readTable(itemsTable,true);
 const receipts=new Map<string,{get:typeof summaries[number];items:number;units:bigint;itemTotal:bigint;skus:Set<string>}>();
 for(const get of summaries){
  const id=key(get);if(receipts.has(id))return fail("onii_duplicate_summary");
  receipts.set(id,{get,items:0,units:0n,itemTotal:0n,skus:new Set()});
 }
 let orphanRows=0,inconsistentRows=0,repeatedSkuRows=0;
 for(const get of items){
  const r=receipts.get(key(get));if(!r){orphanRows++;continue;}
  // Compare shared raw values, not values inferred from item rows.
  if(COMMON.some(c=>r.get(c)!==get(c)))inconsistentRows++;
  if(!get("Item")||!get("Cód. de Barras"))return fail("onii_missing_item");
  const sku=get("Cód. de Barras");
  if(r.skus.has(sku))repeatedSkuRows++;
  r.skus.add(sku);r.items++;r.units+=scaled(get("Qtd"),3);r.itemTotal+=scaled(get("Total Item"),2);
 }
 const totals=Object.fromEntries(states.map(s=>[s,{transactions:0,itemRows:0,quantityMilli:0n,reportedTotalCents:0n}])) as Record<State,{transactions:number;itemRows:number;quantityMilli:bigint;reportedTotalCents:bigint}>;
 let missingItems=0,cartMismatches=0,paymentMismatches=0;
 for(const r of receipts.values()){
  const state=r.get("Status") as State,t=totals[state],total=scaled(r.get("Total Pago"),2);
  if(!r.items)missingItems++;
  if(r.itemTotal!==scaled(r.get("Total Carrinho"),2))cartMismatches++;
  if(state==="Sucesso"&&scaled(r.get("Crédito Pré-pago")||"0",2)+scaled(r.get("Demais formas de pagto.")||"0",2)!==total)paymentMismatches++;
  t.transactions++;t.itemRows+=r.items;t.quantityMilli+=r.units;t.reportedTotalCents+=total;
 }
 const byStatus=Object.fromEntries(states.map(s=>[s,{...totals[s],quantityMilli:totals[s].quantityMilli.toString(),reportedTotalCents:totals[s].reportedTotalCents.toString()}]));
 const matched=!orphanRows&&!inconsistentRows&&!missingItems&&!cartMismatches&&!paymentMismatches&&!repeatedSkuRows;
 return {state:matched?"reconciled_sample" as const:"review_required" as const,transactions:summaries.length,itemRows:items.length,
  byStatus,orphanRows,inconsistentRows,missingItems,cartMismatches,paymentMismatches,repeatedSkuRows,
  // Even reconciled rows cannot confirm line identity, time semantics or payment/cancellation lifecycle.
  fiscalActivationAllowed:false as const};
}
export function reconcileOniiXlsx(summary:Uint8Array,items:Uint8Array){
 return reconcileOniiReports(readSalesXlsxRows(summary),readSalesXlsxRows(items));
}

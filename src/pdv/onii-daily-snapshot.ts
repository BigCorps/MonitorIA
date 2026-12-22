/**
 * Onii transaction-with-items export. Deliberately a qualification/staging
 * contract, not authorization to publish fiscal sales or run AI jobs.
 * No raw rows, consumer identifiers, settlement dates, or inferred timestamps
 * of registration, payment, cancellation or refund leave this function.
 */
import {createHash} from "node:crypto";
import {readSalesXlsxRows} from "./xlsx-sales-diagnostic";

const requiredColumns=[
 "Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras",
 "Qtd","Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago",
 "Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção",
] as const;
// Only the exact, homologated paid state can produce a receipt. New labels
// are retained as unconfirmed facts, not silently mapped to paid or cancelled.
const knownStates=new Set<string>(["Sucesso","Cancelada","Recusada","Pendente","expired"]);
const methods=["pix","debit","credit","voucher"] as const;
type KnownMethod=typeof methods[number];
type Method=KnownMethod|"unknown";
const knownMethod=(s:string):s is KnownMethod=>(methods as readonly string[]).includes(s);
const headerKey=(s:string)=>s.normalize("NFC").trim().toLowerCase().replace(/\s+/g," ").replace(/\s*([/().-])\s*/g,"$1");
/** Only named, unambiguous fiscal columns may be consumed; unrelated columns are ignored. */
export function isOniiDailyHeader(h:readonly string[]|undefined,approved:readonly string[]){
 if(!h||h.length>100||approved.length>100)return false;
 const keys=h.map(headerKey),allowed=new Set(approved.map(headerKey));
 return new Set(keys).size===keys.length&&requiredColumns.every(c=>keys.includes(headerKey(c))&&allowed.has(headerKey(c)));
}
export type OniiDailyScope=Readonly<{
 organizationId:string;moduleId:string;branchCode:string;terminalId:string;exportStore:string;
 // Server-owned, versioned, approved layout. Never accept a mapping from the file upload.
 headers:readonly string[];
}>;
type ItemFact=Readonly<{
 sku:string;name:string;quantityMilli:string;unitPriceTenThousandths:string;lineTotalCents:string;occurrences:number;
}>;
export type OniiTransaction=Readonly<{
 identity:string;sourceSaleId:string;sourceTransactionAt:string;status:string;
 reportedCartCents:string;reportedTotalCents:string;paidCents:string|null;
 paidQuantityMilli:string|null;attemptedQuantityMilli:string;
 paymentMethod:Method|null;reportedPaymentMethod:string|null;reportedPrepaidCents:string;reportedOtherPaymentCents:string;
 // Identical rows are a multiset, not invented vendor line IDs. A quantity is
 // counted for every occurrence only after the entire basket reconciles.
 items:readonly ItemFact[];
 itemCancellationDetails:"not_reported";paymentCompletionAt:null;cancelledAt:null;refundedAt:null;
}>;
export type OniiDailySnapshot=Readonly<{
 version:1;organizationId:string;moduleId:string;branchCode:string;terminalId:string;localDate:string;
 timestampKind:"transaction_reported_gmt_minus_3";rows:number;transactions:readonly OniiTransaction[];layoutChanged?:true;
}>;
const fail=(code:string):never=>{throw new Error(code)};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const token=(s:string,max:number)=>s&&s.length<=max&&!/[\u0000-\u001f\u007f]/.test(s)?s:fail("onii_invalid_field");
const sha=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const lexical=(a:string,b:string)=>a<b?-1:a>b?1:0;
function scaled(raw:string,places:number,blankZero=false):bigint{
 if(blankZero&&!raw)return 0n;
 const m=/^(\d{1,11})(?:[.,](\d{1,15}))?$/.exec(raw);
 if(!m)return fail("onii_invalid_decimal");
 const fraction=(m[2]??"").replace(/0+$/,"");
 if(fraction.length>places)return fail("onii_invalid_decimal");
 return BigInt(m[1]+fraction.padEnd(places,"0"));
}
function timestamp(raw:string){
 const m=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(raw);
 if(!m||+m[1]<2000||+m[4]>23||+m[5]>59||+m[6]>59)return fail("onii_invalid_time");
 const day=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
 if(day.getUTCFullYear()!==+m[1]||day.getUTCMonth()!==+m[2]-1||day.getUTCDate()!==+m[3])return fail("onii_invalid_time");
 const localDate=m[1]+"-"+m[2]+"-"+m[3],d=new Date(localDate+"T"+m[4]+":"+m[5]+":"+m[6]+"."+(m[7]??"").padEnd(3,"0")+"-03:00");
 if(!Number.isFinite(d.valueOf()))return fail("onii_invalid_time");
 return {localDate,iso:d.toISOString()};
}
export function normalizeOniiDailyRows(table:readonly (readonly string[])[],scope:OniiDailyScope):OniiDailySnapshot{
 if(!uuid.test(scope.organizationId)||!uuid.test(scope.moduleId))return fail("onii_invalid_scope");
 token(scope.branchCode,30);token(scope.terminalId,60);token(scope.exportStore,200);
 const h=table[0];
 if(!h||!isOniiDailyHeader(h,scope.headers)||table.length<2||table.length>10001)return fail("onii_invalid_layout");
 const ix=new Map(h.map((c,i)=>[headerKey(c),i]));
 const groups=new Map<string,{common:Omit<OniiTransaction,"items"|"attemptedQuantityMilli"|"paidQuantityMilli">;items:Map<string,ItemFact>;units:bigint;total:bigint}>();
 let localDate="";
 for(const row of table.slice(1)){
  if(row.length!==h.length)return fail("onii_invalid_row");
  const get=(c:string)=>row[ix.get(headerKey(c))??-1]??"";
  if(get("Loja")!==scope.exportStore)return fail("onii_unbound_store");
  const saleId=token(get("ID Transação"),120);if(!/^[0-9a-f]{24}$/i.test(saleId))return fail("onii_invalid_sale_id");const time=timestamp(get("Data / Hora (GMT -3)"));
  if(localDate&&localDate!==time.localDate)return fail("onii_mixed_local_dates");
  localDate=time.localDate;
  const status=token(get("Status").trim(),80);
  const paid=status==="Sucesso",cart=scaled(get("Total Carrinho"),2),total=scaled(get("Total Pago"),2);
  const prepaid=scaled(get("Crédito Pré-pago"),2),other=scaled(get("Demais formas de pagto."),2);
  const rawMethod=get("Modalidade").trim(),method=rawMethod?token(rawMethod,80):null;
  // Amounts and discounts are still fiscal integrity gates. A new payment
  // label cannot change the confirmed status or invent a payment method.
  if(["Desconto (cashback)","Desconto (cupom)","Desconto Promoção"].some(c=>scaled(get(c),2,true)!==0n))return fail("onii_discount_requires_review");
  if(paid&&(prepaid+other!==total||total!==cart))return fail("onii_payment_mismatch");
  const identity="onii:"+sha(JSON.stringify([scope.organizationId,scope.moduleId,scope.branchCode,scope.terminalId,saleId]));
  const common:Omit<OniiTransaction,"items"|"attemptedQuantityMilli"|"paidQuantityMilli">={
   identity,sourceSaleId:saleId,sourceTransactionAt:time.iso,status,reportedCartCents:cart.toString(),reportedTotalCents:total.toString(),
   paidCents:paid?total.toString():null,paymentMethod:paid?(method&&knownMethod(method)?method:"unknown"):null,reportedPaymentMethod:method,reportedPrepaidCents:prepaid.toString(),reportedOtherPaymentCents:other.toString(),
   itemCancellationDetails:"not_reported",paymentCompletionAt:null,cancelledAt:null,refundedAt:null
  };
  let g=groups.get(identity);
  if(!g){g={common,items:new Map(),units:0n,total:0n};groups.set(identity,g);}
  else if(JSON.stringify(g.common)!==JSON.stringify(common))return fail("onii_inconsistent_transaction");
  const sku=token(get("Cód. de Barras"),80),name=token(get("Item"),200);
  const q=scaled(get("Qtd"),3),price=scaled(get("Preço Un."),4),line=scaled(get("Total Item"),2);
  if(q<=0n||q*price!==line*100000n)return fail("onii_item_total_mismatch");
  const item={sku,name,quantityMilli:q.toString(),unitPriceTenThousandths:price.toString(),lineTotalCents:line.toString()};
  const itemKey=JSON.stringify(item),previous=g.items.get(itemKey);
  // Zero-value repeated rows cannot be corroborated by basket totals.
  if(previous&&line===0n)return fail("onii_ambiguous_free_item");
  g.items.set(itemKey,{...item,occurrences:(previous?.occurrences??0)+1});
  if(g.items.size>100)return fail("onii_too_many_distinct_items");
  g.units+=q;g.total+=line;
 }
 const transactions=[...groups.values()].map(g=>{
  if(g.total!==BigInt(g.common.reportedCartCents))return fail("onii_cart_mismatch");
  return {...g.common,attemptedQuantityMilli:g.units.toString(),paidQuantityMilli:g.common.status==="Sucesso"?g.units.toString():null,
   items:[...g.items.entries()].sort(([a],[b])=>lexical(a,b)).map(([,v])=>v)};
 }).sort((a,b)=>lexical(a.identity,b.identity));
 return {version:1,organizationId:scope.organizationId,moduleId:scope.moduleId,branchCode:scope.branchCode,terminalId:scope.terminalId,
  localDate,timestampKind:"transaction_reported_gmt_minus_3",rows:table.length-1,transactions,
  ...(JSON.stringify(h)!==JSON.stringify(scope.headers)?{layoutChanged:true as const}:{})};
}
/** No raw labels, customer details or rows are emitted to logs. Original
 * transaction status/method already live in the restricted daily facts. */
export function oniiDailyVariations(snapshot:OniiDailySnapshot){
 return {layoutChanged:snapshot.layoutChanged===true,
  unrecognizedStatuses:snapshot.transactions.filter(t=>!knownStates.has(t.status)).length,
  unrecognizedPaymentMethods:snapshot.transactions.filter(t=>t.paymentMethod==="unknown"||
    (t.reportedPaymentMethod!==null&&!knownMethod(t.reportedPaymentMethod))).length};
}
export function normalizeOniiDailyXlsx(bytes:Uint8Array,scope:OniiDailyScope){
 return normalizeOniiDailyRows(readSalesXlsxRows(bytes),scope);
}
/** Same-day full exports only. Compare stable identities and the complete
 * fiscal multiset. A missing/changed receipt is a conflict, NOT a deletion,
 * refund, or automatic correction. Atomic repository admission remains required.
 */
export function compareOniiDailySnapshots(prior:OniiDailySnapshot,current:OniiDailySnapshot){
 for(const k of ["version","organizationId","moduleId","branchCode","terminalId","localDate","timestampKind"] as const)
  if(prior[k]!==current[k])return fail("onii_snapshot_scope_changed");
 const old=new Map(prior.transactions.map(t=>[t.identity,t]));
 const next=new Map(current.transactions.map(t=>[t.identity,t]));
 if(old.size!==prior.transactions.length||next.size!==current.transactions.length)return fail("onii_duplicate_identity");
 let duplicates=0,conflicts=0,missing=0,added=0;
 for(const [id,t] of next){
  const p=old.get(id);if(!p)added++;else if(JSON.stringify(p)===JSON.stringify(t))duplicates++;else conflicts++;
 }
 for(const id of old.keys())if(!next.has(id))missing++;
 const blocked=conflicts>0||missing>0;
 return {state:blocked?"review_required" as const:"qualified_snapshot" as const,
  duplicates,conflicts,missing,newCandidates:blocked?0:added,blockedNew:blocked?added:0};
}

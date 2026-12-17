/**
 * Pure dry-run of an explicitly homologated CSV layout. No database, capture,
 * payment or inference side effects. The connector must establish tenant and
 * terminal grants before handing this result to the shared fiscal ingestion.
 */
import {MAX_CSV_BYTES,parseSalesCsvRows} from "./csv-sales-diagnostic";
import type {LocalFiscalDetails} from "./local-fiscal-details";

type State="paid"|"void"|"refunded"|"unpaid";
type Column="saleId"|"date"|"closedAt"|"openedAt"|"reversedAt"|"quantity"|"cancelledQty"|"total"|"status"|"branch"|"terminal"|
 "itemId"|"sku"|"product"|"unit"|"unitPrice"|"itemTotal"|"discount"|"recordedAt"|"cancelledAt"|
 "paymentId"|"paymentCode"|"paymentAmount"|"change"|"paymentDiscount";
type Binding={branchCode:string;terminalId:string;csvBranch?:string;csvTerminal?:string};
export type DailyCsvProfile={
 version:1; revision:number; organizationId:string; moduleId:string;
 /** Legacy profiles omit this field and remain CSV-only. */
 fileFormat?:"csv"|"xlsx";
 delimiter:";"|","|"\t"|"|";encoding:"UTF-8"|"Windows-1252";headerRow:number;
 headers:readonly string[];columns:Partial<Record<Column,string>>;
 dateFormat:"dmy"|"ymd"|"iso-offset";localOffset?:string;decimalSeparator:"."|",";
 granularity:"sale"|"item";quantitySemantics:"gross"|"net";
 /** Explicitly verified with the supplier; absence alone is not evidence of zero. */
 cancellationQuantity:"column"|"verified-no-item-cancellations";
 statuses:readonly {value:string;state:State}[];
 paymentMethods?:readonly {code:string;method:"cash"|"pix"|"debit"|"credit"|"other"|"unknown";label:string|null}[];
 bindings:readonly Binding[];
};
export type CsvFiscalReceipt={
 source:"csv";branchCode:string;terminalId:string;saleId:string;
 openedAt:string|null;receivedAt:string|null;reversedAt:string|null;
 hasPaymentRecord:boolean;isReversed:boolean;hasItemCancellation:boolean;
 registeredUnits:string;cancelledUnits:string;totalAmount:string|null;fiscalDetails?:LocalFiscalDetails;
};
export type CsvDailyCandidate={key:string;receipt:CsvFiscalReceipt;state:State;sourceClosedAt:string;profileRevision:number};
type PriorReceipt=Pick<CsvDailyCandidate,"receipt"|"state"|"sourceClosedAt">;
export type DailyCsvResult={rows:number;newReceipts:CsvDailyCandidate[];duplicates:number;conflicts:number;rejected:number;rejectedRows:number;errors:Record<string,number>};

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail=(code:string):never=>{throw new Error(code)};
const required=(value:string,max:number):string=>{if(!value||value.length>max||/[\u0000-\u001f\u007f]/.test(value))return fail("invalid_value");return value;};
const scaled=(raw:string,places:number,separator:string):bigint=>{
 const parts=raw.split(separator);
 if(parts.length>2||!/^\d{1,11}$/.test(parts[0]??"")||(parts.length===2&&!new RegExp("^\\d{1,"+places+"}$").test(parts[1])))return fail("invalid_decimal");
 return BigInt(parts[0]+(parts[1]??"").padEnd(places,"0"));
};
function decimal(n:bigint,places:number){
 if(n<0n||n>=10n**BigInt(11+places))return fail("decimal_out_of_range");
 const s=n.toString().padStart(places+1,"0");return s.slice(0,-places)+"."+s.slice(-places);
}
function validOffset(offset:string){
 return /^[+-](?:0\d|1[0-3]):[0-5]\d$/.test(offset)||/^[+-]14:00$/.test(offset)||offset==="Z";
}
function timestamp(raw:string,date:string,p:DailyCsvProfile):string{
 let x:string=raw;
 if(p.dateFormat!=="iso-offset"){
  const value=date&&/^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(raw)?date+" "+raw:raw;
  const m=(p.dateFormat==="dmy"?/^(\d{2})\/(\d{2})\/(\d{4})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)$/:/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)$/).exec(value);
  if(!m||!p.localOffset||!validOffset(p.localOffset))return fail("invalid_time");
  const d=p.dateFormat==="dmy"?m[3]+"-"+m[2]+"-"+m[1]:m[1]+"-"+m[2]+"-"+m[3];
  x=d+"T"+m[4]+(m[4].length===5?":00":"")+p.localOffset;
 }
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(x);
 if(!m||!validOffset(m[8])||+m[1]<2000||+m[4]>23||+m[5]>59||+(m[6]??0)>59)return fail("invalid_time");
 const day=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));
 if(day.getUTCFullYear()!==+m[1]||day.getUTCMonth()!==+m[2]-1||day.getUTCDate()!==+m[3]||!Number.isFinite(Date.parse(x)))return fail("invalid_time");
 return new Date(x).toISOString();
}
function canonical(value:unknown):string{
 if(value===null||typeof value!=="object")return JSON.stringify(value)??"undefined";
 if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
 const obj=value as Record<string,unknown>;
 return "{"+Object.keys(obj).sort().map(k=>JSON.stringify(k)+":"+canonical(obj[k])).join(",")+"}";
}
function profileValid(p:DailyCsvProfile){
 if(p.version!==1||(p.fileFormat!==undefined&&p.fileFormat!=="csv"&&p.fileFormat!=="xlsx")||!Number.isSafeInteger(p.revision)||p.revision<1||!uuid.test(p.organizationId)||!uuid.test(p.moduleId)||
  ![";",",","\t","|"].includes(p.delimiter)||!["UTF-8","Windows-1252"].includes(p.encoding)||
  !Number.isInteger(p.headerRow)||p.headerRow<1||p.headerRow>10||p.headers.length<2||p.headers.length>100||
  p.headers.some(h=>!h||h.length>120)||new Set(p.headers).size!==p.headers.length||
  !["dmy","ymd","iso-offset"].includes(p.dateFormat)||p.dateFormat!=="iso-offset"&&(!p.localOffset||!validOffset(p.localOffset))||
  ![",","."].includes(p.decimalSeparator)||!["sale","item"].includes(p.granularity)||!["gross","net"].includes(p.quantitySemantics)||
  !["column","verified-no-item-cancellations"].includes(p.cancellationQuantity)||!p.bindings.length||p.bindings.length>100||
  !p.statuses.length||p.statuses.some(s=>!s.value||!["paid","void","refunded","unpaid"].includes(s.state))||
  new Set(p.statuses.map(s=>s.value)).size!==p.statuses.length)return fail("invalid_profile");
 const cols=Object.values(p.columns);
 if(cols.some(c=>!p.headers.includes(c))||new Set(cols).size!==cols.length)return fail("invalid_mapping");
 const need:Column[]=["saleId","closedAt","quantity","status"];
 if(p.cancellationQuantity==="column")need.push("cancelledQty");
 if(p.granularity==="item")need.push("itemId","sku","product","unit","unitPrice","itemTotal","discount");
 if(p.paymentMethods?.length){
  need.push("total","paymentId","paymentCode","paymentAmount","change","paymentDiscount");
  if(new Set(p.paymentMethods.map(m=>m.code)).size!==p.paymentMethods.length||
   p.paymentMethods.some(m=>!m.code||!["cash","pix","debit","credit","other","unknown"].includes(m.method)))return fail("invalid_payment_mapping");
 }
 if(need.some(c=>!p.columns[c]))return fail("missing_mapping");
 if(p.bindings.length>1&&!p.columns.branch&&!p.columns.terminal)return fail("missing_scope_mapping");
 const scopes=new Set<string>(),aliases=new Set<string>();
 for(const b of p.bindings){
  required(b.branchCode,30);required(b.terminalId,60);
  if(p.columns.branch&&!b.csvBranch||p.columns.terminal&&!b.csvTerminal)return fail("missing_scope_mapping");
  const key=JSON.stringify([b.branchCode,b.terminalId]),alias=JSON.stringify([p.columns.branch?b.csvBranch:null,p.columns.terminal?b.csvTerminal:null]);
  if(scopes.has(key)||aliases.has(alias))return fail("ambiguous_scope");scopes.add(key);aliases.add(alias);
 }
}
export function prepareDailySalesCsv(bytes:Uint8Array,p:DailyCsvProfile,existing:ReadonlyMap<string,PriorReceipt>=new Map()):DailyCsvResult{
 profileValid(p);
 if(p.fileFormat==="xlsx")return fail("file_format_changed");
 if(!bytes.length||bytes.length>MAX_CSV_BYTES)return fail("invalid_file_size");
 let text:string;try{text=new TextDecoder(p.encoding==="UTF-8"?"utf-8":"windows-1252",{fatal:true}).decode(bytes);}catch{return fail("encoding_changed");}
 if(text.includes("\0"))return fail("invalid_file");
 return prepareDailySalesRows(parseSalesCsvRows(text.replace(/^\uFEFF/,""),p.delimiter),p,existing);
}
/** Shared normalization after the format-specific reader; caller verifies format. */
export function prepareDailySalesRows(table:string[][],p:DailyCsvProfile,existing:ReadonlyMap<string,PriorReceipt>=new Map()):DailyCsvResult{
 profileValid(p);
 const header=table[p.headerRow-1];
 if(!header||canonical(header)!==canonical(p.headers))return fail("header_changed");
 const rows=table.slice(p.headerRow);
 if(!rows.length||rows.some(r=>r.length!==header.length))return fail("invalid_rows");
 const index=new Map(header.map((h,i)=>[h,i]));
 const get=(row:string[],f:Column)=>row[index.get(p.columns[f]??"")??-1]??"";
 const groups=new Map<string,{binding:Binding;saleId:string;rows:string[][]}>();
 const result:DailyCsvResult={rows:rows.length,newReceipts:[],duplicates:0,conflicts:0,rejected:0,rejectedRows:0,errors:{}};
 function reject(code:string,n:number){result.rejectedRows+=n;result.rejected++;result.errors[code]=(result.errors[code]??0)+1;}
 // Resolve identity first: a malformed row of the same sale must poison the
 // whole receipt. An unidentifiable row invalidates the file, not a guess.
 for(const row of rows){
  const matches=p.bindings.filter(b=>(!p.columns.branch||b.csvBranch===get(row,"branch"))&&(!p.columns.terminal||b.csvTerminal===get(row,"terminal")));
  if(matches.length!==1)return fail("unbound_terminal");
  const saleId=required(get(row,"saleId"),120),binding=matches[0];
  const key=JSON.stringify([p.organizationId,p.moduleId,"csv",binding.branchCode,binding.terminalId,saleId]);
  const group=groups.get(key);if(group)group.rows.push(row);else groups.set(key,{binding,saleId,rows:[row]});
 }
 for(const [key,group] of groups){
  try{
   const first=group.rows[0],state=p.statuses.find(s=>s.value===get(first,"status"))?.state;
   if(!state)return fail("unknown_status");
   const dt=(row:string[],field:Column)=>{const raw=get(row,field);return raw?timestamp(raw,get(row,"date"),p):null;};
   const closed=dt(first,"closedAt");if(!closed)return fail("missing_time");
   const opened=dt(first,"openedAt"),reversed=dt(first,"reversedAt");
   if(opened&&opened>closed||reversed&&reversed<closed||state==="refunded"&&!reversed||state!=="refunded"&&reversed)return fail("inconsistent_time");
   const total=p.columns.total?decimal(scaled(get(first,"total"),2,p.decimalSeparator),2):null;
   const common=["status","closedAt","date","openedAt","reversedAt","total","paymentId","paymentCode","paymentAmount","change","paymentDiscount"] as const;
   if(group.rows.some(row=>common.some(f=>get(row,f)!==get(first,f))))return fail("inconsistent_receipt");
   const seen=new Map<string,string>();let net=0n,cancelled=0n;
   const items:NonNullable<LocalFiscalDetails["items"]>=[];
   for(const row of group.rows){
    const rawQty=scaled(get(row,"quantity"),3,p.decimalSeparator);
    const c=p.cancellationQuantity==="column"?scaled(get(row,"cancelledQty"),3,p.decimalSeparator):0n;
    const gross=p.quantitySemantics==="gross"?rawQty:rawQty+c;
    if(c>gross)return fail("invalid_cancelled_quantity");
    const itemId=p.granularity==="item"?required(get(row,"itemId"),80):"receipt";
    const value=p.granularity==="item"?canonical([rawQty.toString(),c.toString(),...(["sku","product","unit","unitPrice","itemTotal","discount","recordedAt","cancelledAt"] as const).map(f=>get(row,f))]):canonical([rawQty.toString(),c.toString()]);
    const previous=seen.get(itemId);if(previous!==undefined){if(previous!==value)return fail("conflicting_item");continue;}
    seen.set(itemId,value);net+=gross-c;cancelled+=c;
    if(p.granularity==="item"){
     if(items.length>=100)return fail("too_many_items");
     items.push({lineId:itemId,productCode:required(get(row,"sku"),80),name:required(get(row,"product"),200),unit:required(get(row,"unit"),20),
      quantity:decimal(gross,3),cancelledQuantity:decimal(c,3),unitPrice:decimal(scaled(get(row,"unitPrice"),4,p.decimalSeparator),4),
      totalAmount:decimal(scaled(get(row,"itemTotal"),2,p.decimalSeparator),2),discount:decimal(scaled(get(row,"discount"),2,p.decimalSeparator),2),
      recordedAt:dt(row,"recordedAt"),cancelledAt:dt(row,"cancelledAt")});
    }
   }
   if(state==="void"&&net!==0n)return fail("void_with_net_quantity");
   const paid=state==="paid"||state==="refunded";
   const fiscalDetails:LocalFiscalDetails={version:1};
   if(items.length)fiscalDetails.items=items.sort((a,b)=>a.lineId<b.lineId?-1:a.lineId>b.lineId?1:0);
   if(p.paymentMethods?.length&&paid){
    const m=p.paymentMethods.find(m=>m.code===get(first,"paymentCode"));if(!m)return fail("unknown_payment_method");
    const amount=scaled(get(first,"paymentAmount"),2,p.decimalSeparator),change=scaled(get(first,"change"),2,p.decimalSeparator);
    if(change>amount||total===null||decimal(amount-change,2)!==total)return fail("payment_total_mismatch");
    fiscalDetails.payments=[{lineId:required(get(first,"paymentId"),80),code:required(m.code,80),label:m.label===null?null:required(m.label,200),method:m.method,amount:decimal(amount,2),change:decimal(change,2),discount:decimal(scaled(get(first,"paymentDiscount"),2,p.decimalSeparator),2)}];
   }
   const receipt:CsvFiscalReceipt={source:"csv",branchCode:group.binding.branchCode,terminalId:group.binding.terminalId,saleId:group.saleId,
    openedAt:opened,receivedAt:paid?closed:null,reversedAt:reversed,hasPaymentRecord:paid,isReversed:state==="refunded",
    hasItemCancellation:cancelled>0n,registeredUnits:decimal(net,3),cancelledUnits:decimal(cancelled,3),totalAmount:total,
    ...(fiscalDetails.items||fiscalDetails.payments?{fiscalDetails}:{})};
   const previous=existing.get(key);
   if(previous){if(canonical(previous.receipt)===canonical(receipt)&&previous.state===state&&previous.sourceClosedAt===closed)result.duplicates++;else result.conflicts++;}
   else result.newReceipts.push({key,receipt,state,sourceClosedAt:closed,profileRevision:p.revision});
  }catch(e){reject(e instanceof Error?e.message:"invalid_receipt",group.rows.length);}
 }
 return result;
}

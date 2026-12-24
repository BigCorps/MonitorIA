import {isOniiDailyHeader,normalizeOniiDailyRows,type OniiDailyScope,type OniiDailySnapshot} from "./onii-daily-snapshot";
import {parseSalesCsvRows,MAX_CSV_BYTES} from "./csv-sales-diagnostic";
import {readSalesXlsxRows} from "./xlsx-sales-diagnostic";
import {parseLocalFiscalDetails} from "./local-fiscal-details";
const decimal=(value:string,places:number)=>{
 const text=BigInt(value).toString().padStart(places+1,"0");
 return text.slice(0,-places)+"."+text.slice(-places);
};
export function parseOniiDailyFile(bytes:Uint8Array,filename:string,scope:OniiDailyScope){
 return normalizeOniiDailyRows(readOniiFileRows(bytes,filename,scope.headers),scope);
}
/** Adapter-internal decoding only. The table can contain personal data.
 * Always run normalizeOniiDailyRows before consuming fields. Never log or persist rows. */
export function readOniiFileRows(bytes:Uint8Array,filename:string,headers:readonly string[]){
 if(!bytes.length||bytes.length>MAX_CSV_BYTES)throw Error("onii_invalid_file");
 if(/\.xlsx$/i.test(filename))return readSalesXlsxRows(bytes);
 if(!/\.csv$/i.test(filename))throw Error("onii_invalid_file");
 let text:string;
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{text=new TextDecoder("windows-1252").decode(bytes);}
 const candidates:string[][][]=[];
 for(const delimiter of [";",",","\t","|"]){
  let rows:string[][];
  try{rows=parseSalesCsvRows(text.replace(/^\uFEFF/,""),delimiter);}catch{continue;}
  if(isOniiDailyHeader(rows[0],headers))candidates.push(rows);
 }
 if(candidates.length!==1)throw Error("onii_invalid_layout");
 return candidates[0];
}
/** No identifiers of consumers or payment instruments survive normalization.
 * sourceTransactionAt is an ERP report anchor, NOT a known payment completion. */
export function oniiImportPayload(snapshot:OniiDailySnapshot){
 return snapshot.transactions.map(t=>{
  if(t.status!=="Sucesso")return {fact:t,receipt:null};
  const registeredUnits=decimal(t.paidQuantityMilli!,3),cancelledUnits="0.000",totalAmount=decimal(t.paidCents!,2);
  const items=t.items.map((i,index)=>({
   lineId:String(index+1),productCode:i.sku,name:i.name,unit:"UN",
   quantity:decimal((BigInt(i.quantityMilli)*BigInt(i.occurrences)).toString(),3),
   cancelledQuantity:"0.000",unitPrice:decimal(i.unitPriceTenThousandths,4),
   totalAmount:decimal((BigInt(i.lineTotalCents)*BigInt(i.occurrences)).toString(),2),discount:"0.00",
   recordedAt:null,cancelledAt:null,
  }));
  const payments=[...(BigInt(t.reportedPrepaidCents)>0n?[{lineId:"prepaid",code:"prepaid",label:"Crédito pré-pago",method:"other",amount:decimal(t.reportedPrepaidCents,2),change:"0.00",discount:"0.00"}]:[]),
   ...(BigInt(t.reportedOtherPaymentCents)>0n?[{lineId:"other",code:t.paymentMethod!,label:t.paymentMethod==="voucher"?"Vale":null,method:t.paymentMethod==="voucher"?"other":t.paymentMethod,amount:decimal(t.reportedOtherPaymentCents,2),change:"0.00",discount:"0.00"}]:[])];
  const fiscalDetails=parseLocalFiscalDetails({version:1,items,...(payments.length?{payments}:{})},{registeredUnits,cancelledUnits,totalAmount});
  if(!fiscalDetails)throw Error("onii_fiscal_details_invalid");
  return {fact:t,receipt:{source:"onii",branchCode:snapshot.branchCode,saleId:t.sourceSaleId,terminalId:snapshot.terminalId,
   hasPaymentRecord:true,isReversed:false,receivedAt:null,openedAt:null,sourceTransactionAt:t.sourceTransactionAt,
   timestampKind:snapshot.timestampKind,itemCancellationDetails:"not_reported",registeredUnits,cancelledUnits,totalAmount,fiscalDetails}};
 });
}

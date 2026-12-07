import type {Purchase,PurchaseLine} from "./purchase-xml";
export type LearnedDecision={supplierTaxId:string;line:PurchaseLine;productCode:string;factor:string};
export function mappingKey(supplierTaxId:string,l:PurchaseLine){
 const norm=(s:string)=>s.trim().toUpperCase().replace(/\s+/g," ");
 if(!l.supplierCode.trim())return null;
 // Include packaging description and both units/GTINs. A changed package is a new mapping.
 return JSON.stringify([supplierTaxId,norm(l.supplierCode),norm(l.description),norm(l.unit),norm(l.taxUnit),norm(l.ean),norm(l.taxEan)]);
}
export function suggestFromHistory(purchase:Purchase,line:PurchaseLine,history:LearnedDecision[]){
 const key=mappingKey(purchase.supplierTaxId,line);
 if(!key)return null;
 const choices=new Map<string,{productCode:string;factor:string}>();
 for(const d of history){
  if(mappingKey(d.supplierTaxId,d.line)!==key||!/^([1-9]\d{0,9})$/.test(d.productCode))continue;
  const f=Number(d.factor);
  if(!Number.isFinite(f)||f<=0||f>10000)continue;
  choices.set(d.productCode+":"+f,{productCode:d.productCode,factor:String(f)});
 }
 return choices.size===1?Array.from(choices.values())[0]!:null;
}

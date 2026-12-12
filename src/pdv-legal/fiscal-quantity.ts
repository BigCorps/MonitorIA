import type {LocalFiscalDetails} from "../pdv/local-fiscal-details";
/** A commercial quantity in metres, kilograms or another measure is not
 * a physical-object count, even when it happens to be an integer. */
export function fiscalUnitsComparable(details?:LocalFiscalDetails):boolean{
 return !details?.items?.some(i=>i.unit.trim().toUpperCase()!=="UN");
}
export function fiscalQuantityLabel(details:LocalFiscalDetails|undefined,cancelled=false):string|null{
 if(!details?.items?.length||fiscalUnitsComparable(details))return null;
 const totals=new Map<string,number>();
 for(const item of details.items){
  const unit=item.unit.trim().toUpperCase(),q=Number(item.quantity.replace(".","")),c=Number(item.cancelledQuantity.replace(".",""));
  if(!Number.isSafeInteger(q)||!Number.isSafeInteger(c)||q<c)return null;
  const n=cancelled?c:q-c;
  if(n>0)totals.set(unit,(totals.get(unit)??0)+n);
 }
 const fmt=new Intl.NumberFormat("pt-BR",{maximumFractionDigits:3});
 const labels:Record<string,string>={UN:"un.",M:"m",MT:"m",KG:"kg",G:"g",L:"L",ML:"mL"};
 return [...totals].map(([unit,n])=>fmt.format(n/1000)+" "+(labels[unit]??unit)).join(" + ")||"0";
}

export const CHECKOUT_NO_RECEIPT_TITLE="Atividade sem venda ou cancelamento";
export const CHECKOUT_NO_RECEIPT_SUMMARY="Nenhuma venda ou cancelamento foi localizado no PDV na janela fiscal de conferência desta atividade. A ausência de registro não comprova retirada de mercadorias ou perda.";
const MINUTE=60000;
export type CheckoutWindow={from:string;to:string};
export function activityWindow(start:string,end:string,now:number):CheckoutWindow|null{
 const a=Date.parse(start),b=Date.parse(end);
 if(!Number.isFinite(a)||!Number.isFinite(b)||b<a||b-a>20*MINUTE||now-b<15*MINUTE||now-b>24*60*MINUTE)return null;
 return {from:new Date(a-5*MINUTE).toISOString(),to:new Date(b+5*MINUTE).toISOString()};
}
export function hasCommittedWindow(window:CheckoutWindow,batches:readonly {window_from:string;window_to:string}[]){
 const from=Date.parse(window.from),to=Date.parse(window.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from)return false;
 let covered=from;
 const sorted=batches.map(b=>[Date.parse(b.window_from),Date.parse(b.window_to)] as const).filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b)&&b>a).sort((a,b)=>a[0]-b[0]);
 for(const [a,b] of sorted){if(a>covered)break;if(b>covered)covered=b;if(covered>=to)return true;}
 return false;
}
export function observedCheckoutZones(people:unknown,allowed:ReadonlySet<string>){
 const result=new Set<string>();
 if(!Array.isArray(people))return result;
 for(const person of people){
  if(!person||typeof person!=="object"||typeof person.confidence!=="number"||person.confidence<0.7||!Array.isArray(person.zoneIds))continue;
  for(const id of person.zoneIds)if(typeof id==="string"&&allowed.has(id))result.add(id);
 }
 return result;
}

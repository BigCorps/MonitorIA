// Commercial quantities are exact thousandths. Only a confirmed physical
// unit may be counted. A sum of fractional lines cannot qualify as a piece.
type Line=Readonly<{quantityMilli:string;occurrences:number}>;
export function measuredLineUnits(item:Line){
 if(!/^[1-9]\d{0,13}$/.test(item.quantityMilli)||!Number.isSafeInteger(item.occurrences)||item.occurrences<1)return null;
 const milli=BigInt(item.quantityMilli);
 return milli%1000n===0n?milli/1000n*BigInt(item.occurrences):null;
}

type ReviewedReceipt=Readonly<{key:string;claimed:boolean;items:readonly Line[];paidQuantityMilli:string}>;
export function compareReviewedExit(exit:number|null,receipts:readonly ReviewedReceipt[],comparable:boolean){
 if(exit===null||!Number.isSafeInteger(exit)||exit<0||!receipts.length||!comparable)return null;
 const ids=new Set<string>();
 let paid=0n;
 for(const r of receipts){
  if(!r.key||ids.has(r.key)||r.claimed||!r.items.length)return null;
  ids.add(r.key);
  let total=0n;
  for(const item of r.items){
   const n=measuredLineUnits(item);
   if(n===null)return null;
   total+=n;
  }
  if(String(total*1000n)!==r.paidQuantityMilli)return null;
  paid+=total;
 }
 if(paid>BigInt(Number.MAX_SAFE_INTEGER))return null;
 return {paid:Number(paid),exit,difference:exit-Number(paid)};
}

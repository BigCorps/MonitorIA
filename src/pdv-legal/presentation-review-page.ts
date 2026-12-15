import type {PdvMonitoringSale,PdvMonitoringSnapshot,PdvSalesCursor} from "./monitoring-sales";
import type {PdvSaleVisualInfo} from "./sale-visual-evidence";
import {saleCustomerPresentation} from "./sale-customer-presentation";
import type {PdvReviewFilter} from "./sales-review-filter";

export type PresentationFilter=Exclude<PdvReviewFilter,"all">;
export function matchesPresentation(sale:PdvMonitoringSale,visual:PdvSaleVisualInfo|undefined,filter:PresentationFilter,now=Date.now()){
 const state=saleCustomerPresentation(sale,visual,now).state;
 switch(filter){
 case "difference":return state==="difference";
 case "review":return state==="difference"||state==="unverified"||state==="review_estimate";
 case "estimate_review":return state==="review_estimate";
 case "apparently_ok":return state==="compatible";
 case "missing":return state!=="processing"&&visual?.videoStatus!=="ready";
 }
}
export type PresentationPage=PdvMonitoringSnapshot&{reviewVisuals:Map<string,PdvSaleVisualInfo>};
/** Scan authorized keyset pages BEFORE slicing matches. Use the exact same
 * immutable evidence for cards and filters; never infer totals from a scan cap.
 * No model calls or media downloads. Cursor advances over examined rows only. */
export async function scanPresentationPage(input:{
 cursor?:PdvSalesCursor|null;filter:PresentationFilter;limit?:number;maxBatches?:number;
 read:(cursor:PdvSalesCursor|null)=>Promise<PdvMonitoringSnapshot>;
 evidence:(sales:readonly PdvMonitoringSale[])=>Promise<Map<string,PdvSaleVisualInfo>>;
 now?:number;
}):Promise<PresentationPage>{
 const limit=Math.max(1,Math.min(60,input.limit??20)),maxBatches=Math.max(1,Math.min(12,input.maxBatches??6));
 const now=input.now??Date.now();
 let cursor=input.cursor??null,first:PdvMonitoringSnapshot|undefined,complete=true;
 const sales:PdvMonitoringSale[]=[],reviewVisuals=new Map<string,PdvSaleVisualInfo>(),seen=new Set<string>();
 for(let batch=0;batch<maxBatches;batch++){
  const page=await input.read(cursor);first??=page;
  if(!page.connected||page.reviewScope==="recent_only"){complete=false;break;}
  const visual=await input.evidence(page.sales);
  for(let i=0;i<page.sales.length;i++){
   const sale=page.sales[i]!;
   if(seen.has(sale.key)){complete=false;continue;}
   seen.add(sale.key);
   const v=visual.get(sale.key);
   if(matchesPresentation(sale,v,input.filter,now)){
    sales.push(sale);if(v)reviewVisuals.set(sale.key,v);
    if(sales.length===limit){
     const next=i+1<page.sales.length?{receivedAt:sale.receivedAt,key:sale.key}:page.nextCursor??null;
     return {...first,sales,reviewVisuals,nextCursor:next,reviewScope:complete?"server_range":"recent_only",
      reviewTotal:!input.cursor&&!next&&complete?sales.length:null,totalSalesCount:null,selectedDaySalesCount:null};
    }
   }
  }
  const next=page.nextCursor??null;
  if(!next){cursor=null;break;}
  if(next.key===cursor?.key&&next.receivedAt===cursor?.receivedAt){complete=false;break;}
  cursor=next;
 }
 return {...(first??{connected:false,sales:[]}),sales,reviewVisuals,nextCursor:cursor,
  reviewScope:complete?"server_range":"recent_only",reviewTotal:complete&&!input.cursor&&!cursor?sales.length:null,
  totalSalesCount:null,selectedDaySalesCount:null};
}

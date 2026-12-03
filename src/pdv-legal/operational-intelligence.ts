import type { PdvMonitoringSale } from "./monitoring-sales";

/** Only receives already authorized, retained sales. Never establishes access. */
export type VisualQuality = Readonly<{ limited:boolean; visible:number|null }>;
export function summarizePdvOperations(sales:readonly PdvMonitoringSale[],timeZone:string,quality?:ReadonlyMap<string,VisualQuality>) {
 const paid=[...new Map(sales.filter(s=>s.hasPaymentRecord===true&&!s.isReversed&&(s.totalAmount??0)>0).map(s=>[s.key,s])).values()];
 const hours=Array.from({length:24},(_,hour)=>({hour,sales:0,revenueCents:0}));
 const terminals=new Map<string,{branch:string;terminal:string;sales:number;revenueCents:number;units:number}>();
 const durations:number[]=[];
 const clock=new Intl.DateTimeFormat("en-GB",{timeZone,hour:"2-digit",hourCycle:"h23"});
 let units=0,revenueCents=0,limited=0,equal=0,higher=0,lower=0,unknown=0;
 for(const s of paid){
  const cents=Math.round(s.totalAmount!*100),hour=Number(clock.format(new Date(s.receivedAt)));
  const tkey=JSON.stringify([s.branchCode,s.terminalId]);
  const t=terminals.get(tkey)??{branch:s.branchCode,terminal:s.terminalId,sales:0,revenueCents:0,units:0};
  t.sales++;t.revenueCents+=cents;t.units+=s.registeredUnits;terminals.set(tkey,t);
  units+=s.registeredUnits;revenueCents+=cents;
  hours[hour]!.sales++;hours[hour]!.revenueCents+=cents;
  const seconds=s.openedAt?(Date.parse(s.receivedAt)-Date.parse(s.openedAt))/1000:NaN;
  if(Number.isFinite(seconds)&&seconds>=0)durations.push(seconds);
  const v=quality?.get(s.key);
  if(v?.limited)limited++;
  if(v?.visible==null)unknown++;
  else if(v.visible===s.registeredUnits)equal++;
  else if(v.visible>s.registeredUnits)higher++;
  else lower++;
 }
 durations.sort((a,b)=>a-b);
 const n=durations.length,median=n?(durations[Math.floor((n-1)/2)]!+durations[Math.floor(n/2)]!)/2:null;
 const peak=paid.length?[...hours].sort((a,b)=>b.revenueCents-a.revenueCents||a.hour-b.hour)[0]:null;
 return {sales:paid.length,units,revenueCents,ticketCents:paid.length?Math.round(revenueCents/paid.length):null,
  medianSeconds:median,durationSamples:n,peak,hours,terminals:[...terminals.values()],
  quality:quality?{limited,equal,higher,lower,unknown}:null};
}
/** Fiscal time overlap is context for review, never proof of mixed products.
 * Only compare receipts from distinct terminals sharing one camera. */
export function overlappingFiscalSales(sales:readonly PdvMonitoringSale[]):Set<string>{
 const groups=new Map<string,PdvMonitoringSale[]>();
 for(const s of sales){
  if(!s.openedAt||!Number.isFinite(Date.parse(s.openedAt))||Date.parse(s.openedAt)>=Date.parse(s.receivedAt))continue;
  const key=JSON.stringify([s.branchCode,s.cameraId]);const g=groups.get(key)??[];g.push(s);groups.set(key,g);
 }
 const result=new Set<string>();
 for(const group of groups.values()){
  group.sort((a,b)=>Date.parse(a.openedAt!)-Date.parse(b.openedAt!));
  // Sweep intervals twice to mark both sides, with bounded state per terminal.
  for(const reverse of [false,true]){
   const ordered=reverse?[...group].sort((a,b)=>Date.parse(b.receivedAt)-Date.parse(a.receivedAt)):group;
   const endpoints=new Map<string,number>();
   for(const s of ordered){
    const start=Date.parse(s.openedAt!),end=Date.parse(s.receivedAt);
    for(const [terminal,endpoint] of endpoints){
     if(terminal!==s.terminalId&&(reverse?endpoint<end:endpoint>start)){result.add(s.key);break;}
    }
    const prev=endpoints.get(s.terminalId);
    endpoints.set(s.terminalId,prev===undefined?(reverse?start:end):reverse?Math.min(prev,start):Math.max(prev,end));
   }
  }
 }
 return result;
}

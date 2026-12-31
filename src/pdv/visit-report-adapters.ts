/** Private projections from audited provider output. The structural subsets
 * below accept auditDay() / parseLinvixDaily() from the setup branch. They
 * deliberately do not implement a second API client, Excel parser or importer.
 * Bindings and qualification are obtained independently by the server, never
 * selected by the incoming file or by the camera relay. */
import {createHash} from "node:crypto";
import type {VisitFiscalSnapshot} from "./visit-reconciliation";
import type {ModuleSale} from "../lib/pdv-module-sales";
import type {LocalFiscalDetails} from "./local-fiscal-details";

type Binding=Pick<VisitFiscalSnapshot,"organizationId"|"siteId"|"bindingRevision"|"source"> & Readonly<{
  // Recheck before each review. A missing qualification grants no comparison.
  validUntilMs:number;
  qualification:null | Readonly<{approvedSalesOnly:boolean; completeLedger:boolean}>;
}>;
type Point={id:number;machineBoxId:number|null};
type Account={id:string;revision:string;siteId:string;point:Point};
type Audit=Readonly<{day:string;pointOfSaleId:number;totalCents:number;lineCount:number;unitCount:number;
  // Stamped by the live reader. Historical qualification reports predate this
  // marker and still require their own independently authenticated binding.
  readScope?:Readonly<{connectionId:string;revision:string;siteId:string;machineBoxId:number}>;
  sales:readonly Readonly<{uuid:string;pointOfSaleId:number;transactionAt:string;paymentAmountCents:number;
    items:readonly Readonly<{productId:number;quantity:number;priceCents:number}>[]}>[]}>;
type Report=Readonly<{version:1;localDate:string;lines:number;unitsMilli:number;totalCents:number;
  sales:readonly Readonly<{sourceSaleId:string;paymentCompletionAt:string;unitsMilli:number;totalCents:number;
    fiscalDetails:LocalFiscalDetails}>[]}>;
type Transaction=VisitFiscalSnapshot["transactions"][number];
const hash=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
function check(ok:unknown):asserts ok {if(!ok) throw Error("visit_report_unavailable");}
const number=(v:unknown)=>typeof v==="number" && Number.isSafeInteger(v) && v>=0;
const positive=(v:unknown)=>number(v) && Number(v)>0;
const present=(v:unknown)=>typeof v==="string" && !!v.trim() && v===v.trim();

function projection(b:Binding,provider:"touchpay"|"linvix",date:string,nowMs:number,account:readonly unknown[]) {
  const {organizationId,siteId,bindingRevision}=b;
  const {moduleId,branchCode,terminalId,timeZone}=b.source;
  check(b.source.provider===provider && timeZone==="America/Sao_Paulo" &&
    [organizationId,siteId,bindingRevision,moduleId,branchCode,terminalId].every(present));
  const fromMs=Date.parse(date+"T00:00:00-03:00"),toMs=fromMs+86400000;
  check(/^\d{4}-\d\d-\d\d$/.test(date) && positive(fromMs) && new Date(fromMs).toISOString().slice(0,10)===date &&
    positive(nowMs) && toMs<=nowMs && positive(b.validUntilMs) && b.validUntilMs>nowMs);
  const source={moduleId,branchCode,terminalId,timeZone,provider};
  const paid=b.qualification?.approvedSalesOnly===true;
  // Neither source in this layout reports item cancellation history. A
  // provider transaction timestamp is not a confirmed payment timestamp.
  const fields={saleId:"confirmed",itemLines:"confirmed",itemCancellation:"missing",reversal:"missing",
    ...(provider==="touchpay"?{transactionAt:"confirmed" as const}:{paymentCompletedAt:"confirmed" as const}),
    paymentStatus:paid?"confirmed":"unverified",netQuantity:paid?"confirmed":"unverified"} as const;
  const identities=new Set<string>(), transactions:Transaction[]=[];
  const prefix=hash(["visit-source-v1",organizationId,siteId,source,account]);
  function append(id:string,iso:string,items:Transaction["items"],milli:bigint,record:unknown,discrete:boolean){
    const atMs=Date.parse(iso),identity=hash([prefix,id]);
    check(Number.isSafeInteger(atMs) && new Date(atMs).toISOString()===iso && atMs>=fromMs && atMs<toMs &&
      !identities.has(identity) && items.length && milli>0n);
    identities.add(identity);
    transactions.push({identity,revision:hash([bindingRevision,record]),atMs,outcome:paid?"paid":"unknown",items,
      itemCancellationObserved:null,attemptedQuantityMilli:String(milli),paidQuantityMilli:paid?String(milli):null,
      observed:discrete?fields:{...fields,netQuantity:"unverified"}});
  }
  function finish():VisitFiscalSnapshot {
    check(transactions.length>0 && transactions.length<=20000);
    transactions.sort((a,b)=>a.identity<b.identity?-1:a.identity>b.identity?1:0);
    return {version:1,organizationId,siteId,bindingRevision,source,day:{fromMs,toMs},declared:fields,observed:fields,
      validUntilMs:b.validUntilMs,completeLedger:paid && b.qualification?.completeLedger===true,transactions};
  }
  return {append,finish};
}

/** The point and audit must come from the same credential-bound reader.
 * The point number can repeat in other accounts. Never match by that alone. */
export function touchPayVisitSnapshot(b:Binding & {account:Account},read:{
  connectionId:string;revision:string;point:Point;audit:Audit;
},nowMs:number) {
  const a=b.account,p=read.point,d=read.audit;
  check(present(a.id) && present(a.revision) && a.id===read.connectionId && a.revision===read.revision &&
    a.siteId===b.siteId && positive(p.id) && positive(p.machineBoxId) && p.id===a.point.id &&
    p.machineBoxId===a.point.machineBoxId && p.id===d.pointOfSaleId);
  if ("readScope" in d) {
    const scope=d.readScope;
    check(scope && scope.connectionId===a.id && scope.revision===a.revision &&
      scope.siteId===a.siteId && scope.machineBoxId===p.machineBoxId);
  }
  const view=projection(b,"touchpay",d.day,nowMs,[a.id,p.id,p.machineBoxId]);
  let amount=0n,units=0n,lines=0;
  for(const sale of d.sales){
    check(sale.pointOfSaleId===p.id && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(sale.uuid));
    let count=0n,subtotal=0n;
    const items=sale.items.map(i=>{
      check(positive(i.productId) && positive(i.quantity) && number(i.priceCents));
      count+=BigInt(i.quantity);subtotal+=BigInt(i.priceCents);
      return {sku:String(i.productId),quantityMilli:String(BigInt(i.quantity)*1000n),occurrences:1};
    });
    check(number(sale.paymentAmountCents) && subtotal===BigInt(sale.paymentAmountCents));
    amount+=subtotal;units+=count;lines+=items.length;
    view.append(sale.uuid,sale.transactionAt,items,count*1000n,[a.revision,sale],true);
  }
  check(number(d.totalCents) && amount===BigInt(d.totalCents) && number(d.unitCount) &&
    units===BigInt(d.unitCount) && lines===d.lineCount);
  return view.finish();
}

export function linvixVisitSnapshot(b:Binding & {terminalAndPaymentTimeVerified:boolean},d:Report,nowMs:number) {
  check(b.terminalAndPaymentTimeVerified===true && d.version===1);
  const view=projection(b,"linvix",d.localDate,nowMs,[]);
  let amount=0n,units=0n,lines=0;
  for(const sale of d.sales){
    check(/^(?!0+$)\d{1,40}$/.test(sale.sourceSaleId) && sale.fiscalDetails.items?.length && positive(sale.totalCents));
    let count=0n,discrete=true;
    const items=sale.fiscalDetails.items.map(i=>{
      check(present(i.productCode) && /^\d{1,11}\.\d{3}$/.test(i.quantity) && i.cancelledQuantity==="0.000");
      const q=BigInt(i.quantity.replace(".",""));check(q>0n);
      if(i.unit.trim().toUpperCase()!=="UN" || q%1000n) discrete=false;
      count+=q;
      return {sku:i.productCode,quantityMilli:String(q),occurrences:1};
    });
    check(positive(sale.unitsMilli) && BigInt(sale.unitsMilli)===count);
    amount+=BigInt(sale.totalCents);units+=count;lines+=items.length;
    view.append(sale.sourceSaleId,sale.paymentCompletionAt,items,count,sale,discrete);
  }
  check(number(d.totalCents) && amount===BigInt(d.totalCents) && number(d.unitsMilli) &&
    units===BigInt(d.unitsMilli) && lines===d.lines);
  return view.finish();
}

/** Exact projection of a full module ledger, not the capped dashboard list.
 * Use only for modules with confirmed net/cancelled units and reversal flags.
 * The Onii daily export retains its richer attempts via reviewOniiVisits. */
export function moduleVisitSnapshot(b:Binding & {cameraId:string;zoneId:string},d:{
  organizationId:string;siteId:string;day:VisitFiscalSnapshot["day"];total:number;
  limited:boolean;sales:readonly ModuleSale[];
},nowMs:number):VisitFiscalSnapshot {
  const {organizationId,siteId,bindingRevision,validUntilMs}=b;
  const {provider,moduleId,branchCode,terminalId,timeZone}=b.source;
  check(d.organizationId===organizationId && d.siteId===siteId && provider!=="onii" &&
    d.limited===false && d.sales.length===d.total && d.total>0 && d.total<=20000 &&
    positive(validUntilMs) && validUntilMs>nowMs && nowMs>=d.day.toMs &&
    [organizationId,siteId,bindingRevision,provider,moduleId,branchCode,terminalId,b.cameraId,b.zoneId].every(present));
  const fields={saleId:"confirmed",receiptAt:"confirmed",paymentStatus:"confirmed",netQuantity:"confirmed",
    itemLines:"confirmed",itemCancellation:"confirmed",reversal:"confirmed"} as const;
  const prefix=[provider,moduleId].map(encodeURIComponent).join(":")+":";
  const seen=new Set<string>();
  const transactions=d.sales.map((sale):Transaction=>{
    const atMs=Date.parse(sale.receivedAt);
    check(sale.provider===provider && sale.key.startsWith(prefix) && present(sale.key.slice(prefix.length)) &&
      sale.cameraId===b.cameraId && sale.zoneId===b.zoneId && sale.terminalId===terminalId && sale.branchCode===branchCode &&
      positive(sale.revision) && !seen.has(sale.key) && /(?:Z|[+-]\d\d:\d\d)$/.test(sale.receivedAt) &&
      atMs>=d.day.fromMs && atMs<d.day.toMs && typeof sale.isReversed==="boolean" &&
      /^\d{1,11}\.\d{3}$/.test(sale.registeredUnits) && /^\d{1,11}\.\d{3}$/.test(sale.cancelledUnits));
    seen.add(sale.key);
    const net=BigInt(sale.registeredUnits.replace(".","")),removed=BigInt(sale.cancelledUnits.replace(".",""));
    const lines=sale.fiscalDetails?.items;
    const comparable=!!lines?.length && lines.every(i=>i.unit.trim().toUpperCase()==="UN");
    const items=lines?.map(i=>({sku:i.productCode,occurrences:1,
      quantityMilli:String(BigInt(i.quantity.replace(".",""))),cancelledMilli:String(BigInt(i.cancelledQuantity.replace(".","")))}))??[];
    return {identity:hash([organizationId,siteId,sale.key,branchCode,terminalId]),atMs,revision:String(sale.revision),
      observed:comparable?fields:{...fields,netQuantity:"unverified",itemLines:lines?.length?"confirmed":"missing"},
      outcome:sale.isReversed?"reversed":"paid",itemCancellationObserved:removed>0n,items,
      attemptedQuantityMilli:String(net+removed),paidQuantityMilli:sale.isReversed?null:String(net)};
  });
  transactions.sort((a,b)=>a.identity<b.identity?-1:a.identity>b.identity?1:0);
  return {version:1,organizationId,siteId,bindingRevision,validUntilMs,source:{provider,moduleId,branchCode,terminalId,timeZone},
    day:{fromMs:d.day.fromMs,toMs:d.day.toMs},declared:fields,observed:fields,
    completeLedger:b.qualification?.completeLedger===true,transactions};
}

import test from "node:test";
import assert from "node:assert/strict";
import { planVisitComparison, nextVisitAction, type VisitComparison, type VisitGrant } from "../src/lib/visit-comparison";
import { oniiVisitFields, visitCapabilities, type VisitContext, type FieldReport } from "../src/pdv/visit-capabilities";
import { normalizeOniiDailyRows } from "../src/pdv/onii-daily-snapshot";
import { compareVisitDay, forecastVisitArchive, visitDiagnostics } from "../src/lib/visit-diagnostics";

const now = Date.parse("2026-12-23T03:05:00Z");
const fiscal = {provider:"onii", moduleId:"00000000-0000-4000-8000-000000000002", branchCode:"A", terminalId:"1"};
const tenant = {organizationId:"00000000-0000-4000-8000-000000000001", siteId:"shop-A"};
const window = {fromMs:now-3600000, toMs:now-1, subjectKey:"closed-window", sourceRevision:"r1"};
const config: VisitComparison = {...tenant, ...fiscal, mode:"compare", revision:"v1", timeZone:"America/Sao_Paulo",
  validFromMs:window.fromMs, validUntilMs:now+60000,
  entrance:{cameraId:"a", agentId:"1", profileRevision:"v6"},
  checkout:{cameraId:"b", agentId:"2", profileRevision:"v4"}};
const common = {...tenant, bindingRevision:"v1", authorized:true, allowedFromMs:window.fromMs, allowedUntilMs:now+30000};
const grants: VisitGrant[] = [
  {...common, ...config.entrance, role:"entrance", fiscal:null},
  {...common, ...config.checkout, role:"checkout", fiscal},
];
const plan = planVisitComparison(config,grants,window,now);
assert.equal(plan.mode,"compare");
const scope = plan.scope;

test("off by default, no claims or external actions even on a valid scope",()=>{
  assert.equal(planVisitComparison(undefined,grants,window,now).mode,"off");
  assert.equal(planVisitComparison({...config,mode:"off"},grants,window,now).mode,"off");
  assert.deepEqual(plan.policy,{priority:"background",evidence:"local_references_only",rawRetentionHours:30,
    customerVisible:false,allowNotifications:false,allowFiscalWrites:false,allowExternalAI:false,allowNewCapture:false});
});

test("both grants are required and must bind the site, role, camera, agent, profile and terminal",()=>{
  const [a,b] = grants;
  for (const bad of [[a], [a,b,b], [a,{...b,agentId:"other"}], [{...a,siteId:"other"},b],
      [{...a,organizationId:"other"},b], [{...a,fiscal},b], [a,{...b,fiscal:null}],
      [a,{...b,fiscal:{...fiscal,terminalId:"2"}}], [a,{...b,authorized:false}],
      [{...a,profileRevision:"new"},b], [a,{...b,bindingRevision:"new"}],
      [a,{...b,allowedFromMs:window.fromMs+1}], [{...a,allowedUntilMs:now},b]]) {
    assert.equal(planVisitComparison(config,bad,window,now).mode,"off");
  }
  assert.equal(planVisitComparison({...config,checkout:config.entrance},grants,window,now).mode,"off");
  assert.equal(planVisitComparison({...config,validUntilMs:now},grants,window,now).mode,"off");
  assert.equal(planVisitComparison(config,grants,{...window,toMs:now+1},now).mode,"off");
  assert.equal(planVisitComparison({...config,timeZone:"bad/timezone"},grants,window,now).mode,"off");
});

test("same visit and revision reuse the key, later fiscal revisions must not",()=>{
  const again = planVisitComparison(config,grants,window,now+1);
  const changed = planVisitComparison(config,grants,{...window,sourceRevision:"r2"},now);
  assert.equal(again.mode,"compare"); assert.equal(changed.mode,"compare");
  assert.equal(again.scope.assessmentKey,scope.assessmentKey);
  assert.notEqual(changed.scope.assessmentKey,scope.assessmentKey);
});

const task = {primaryBusy:false,capacityReady:true,coverageComplete:true,reusable:false,
  needsReview:true,qwenAvailable:true,inTime:true};
test("prefer reuse and rules, queue under pressure and never escalate on timeout",()=>{
  assert.equal(nextVisitAction(plan,{...task,reusable:true}),"reuse");
  assert.equal(nextVisitAction(plan,{...task,needsReview:false}),"local_rules");
  assert.equal(nextVisitAction(plan,{...task,primaryBusy:true}),"pending");
  assert.equal(nextVisitAction(plan,{...task,capacityReady:false}),"pending");
  assert.equal(nextVisitAction(plan,{...task,qwenAvailable:false}),"pending");
  assert.equal(nextVisitAction(plan,{...task,inTime:false}),"manual_review");
  assert.equal(nextVisitAction(plan,{...task,reusable:true,coverageComplete:false}),"incomplete");
  assert.equal(nextVisitAction(plan,task),"request_shared_qwen");
  assert.equal(nextVisitAction({mode:"off",reason:"disabled"},task),"off");
});

const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd",
  "Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.",
  "Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção"];
const source = (status:string) => ({scope,snapshot:normalizeOniiDailyRows([headers,[
  "2026-12-22 23:30:00","a".repeat(24),status,"Loja","Produto","001","2","5","10","10","10","0","10","pix","0","0","0"]],
  {...tenant,...fiscal,headers,exportStore:"Loja"})});
const day = "2026-12-22";
const context: VisitContext = {scope,fiscalCoverage:"complete",relevantVideoComplete:true,clocksConsistent:true,
  link:"isolated_visit",alternativesResolved:true,goodsAtExitObserved:true,quantitiesComparable:true,independentCountsReady:true};
test("adapter accepts a normalized Onii day and never upgrades an absent cancellation or payment time",()=>{
  const [report] = oniiVisitFields(plan,day,source("Sucesso"));
  const result = visitCapabilities(scope,report,context);
  assert.equal(result.compareUnits,true);
  assert.equal(result.data.paymentCompletedAt,"missing");
  assert.equal(result.reviewItemCancellation,false);
  assert.equal(result.individualAttribution,"unconfirmed");
  assert.doesNotMatch(JSON.stringify(report),/Produto|Loja|aaaaaaaaaaaa/);
  for (const patch of [{link:"ambiguous"},{link:"time_only"},{fiscalCoverage:"partial"},{alternativesResolved:false},
      {relevantVideoComplete:false},{clocksConsistent:false},{independentCountsReady:false}] as const) {
    assert.equal(visitCapabilities(scope,report,{...context,...patch}).compareUnits,false);
  }
});

test("foreign or empty snapshots and mismatching revisions cannot qualify",()=>{
  const s = source("Sucesso");
  for (const patch of [{branchCode:"bad"},{moduleId:"bad"},{organizationId:"bad"},{terminalId:"bad"},
    {localDate:"2026-12-21"},{transactions:[]},{transactions:s.snapshot.transactions.concat(s.snapshot.transactions)}]) {
    assert.throws(()=>oniiVisitFields(plan,day,{scope,snapshot:{...s.snapshot,...patch}}));
  }
  assert.throws(()=>oniiVisitFields(plan,day,{...s,scope:{...scope,assessmentKey:"other"}}));
});

test("pending and unknown are not failed purchases, rejected purchases require resolved alternatives",()=>{
  for(const status of ["Pendente","desconhecida","Recusada","Cancelada","expired"]) {
    const [report] = oniiVisitFields(plan,day,source(status));
    const r = visitCapabilities(scope,report,context);
    assert.equal(r.compareUnits,false);
    assert.equal(r.reviewInterruptedPurchase,["Recusada","Cancelada","expired"].includes(status));
    assert.equal(visitCapabilities(scope,report,{...context,alternativesResolved:false}).reviewInterruptedPurchase,false);
  }
});

test("a missing receipt requires a trusted closed window, not an empty file or missing data",()=>{
  const data = {saleId:"confirmed",paymentStatus:"confirmed",transactionAt:"confirmed"} as const;
  const r: FieldReport = {scope,kind:"window",candidateCount:0,allRevisionsSettled:true,observed:data,declared:data};
  const ctx = {...context, link:"none"} as const;
  assert.equal(visitCapabilities(scope,r,ctx).reviewExitWithoutSale,true);
  assert.equal(visitCapabilities(scope,r,{...ctx,fiscalCoverage:"waiting"}).reviewExitWithoutSale,false);
  assert.equal(visitCapabilities(scope,{...r,allRevisionsSettled:false},ctx).reviewExitWithoutSale,false);
  assert.equal(visitCapabilities(scope,{...r,observed:{...data,paymentStatus:"conflict"}},ctx).reviewExitWithoutSale,false);
});

const gib = 1024 ** 3;
const archive = {hostFreeBytes:45*gib,hostReserveBytes:20*gib,extraWorkingBytes:gib,
  primaryLimitBytes:24*gib,primaryBytesPerHour:gib/4,entranceBytesPerHour:gib/4,
  primaryExpiresByHour:Array<number>(72).fill(gib/4), primaryUsedBytes:18*gib};
test("72h checkout is shared and 30h entrance added once, with a one-hour rollover peak",()=>{
  const r = forecastVisitArchive(archive);
  assert.deepEqual(r,forecastVisitArchive({...archive,primaryRetentionHours:72}));
  assert.equal(r.fits,true); assert.equal(r.minimumFreeBytes,36*gib);
  assert.equal(forecastVisitArchive({...archive,hostFreeBytes:28*gib,hostReserveBytes:0}).fits,false);
  assert.equal(forecastVisitArchive({...archive,primaryLimitBytes:18*gib}).primaryAtRisk,true);
  assert.throws(()=>forecastVisitArchive({...archive,primaryUsedBytes:gib}));
  assert.throws(()=>forecastVisitArchive({...archive,primaryExpiresByHour:[]}));
});

test("30h checkout keeps old bytes until their actual expiry and budgets a rollover hour",()=>{
  const lateExpiry = Array<number>(72).fill(0);
  lateExpiry[71] = 2*gib;
  const mixed = {...archive,primaryRetentionHours:30 as const,hostFreeBytes:40*gib,extraWorkingBytes:0,
    primaryLimitBytes:10*gib,primaryUsedBytes:2*gib,primaryExpiresByHour:lateExpiry};
  const r = forecastVisitArchive(mixed);
  assert.equal(r.fits,true);
  assert.equal(r.minimumFreeBytes,40*gib - 31*(archive.primaryBytesPerHour + archive.entranceBytesPerHour));
  assert.equal(forecastVisitArchive({...mixed,primaryRetentionHours:72}).firstRiskHour,33);
  const tight = {...mixed,primaryLimitBytes:9.5*gib};
  const peak = forecastVisitArchive(tight);
  assert.equal(peak.primaryAtRisk,true);
  assert.equal(peak.firstRiskHour,31);
  assert.equal(forecastVisitArchive({...tight,primaryExpiresByHour:lateExpiry.slice().reverse()}).fits,true);
});

test("retention accepts only 30 or 72 and validates all 72 existing expiry buckets in either mode",()=>{
  for (const value of [0, 29, 31, 71, null, "30"]) {
    assert.throws(()=>forecastVisitArchive({...archive,primaryRetentionHours:value as unknown as 30}),/invalid_visit_forecast/);
  }
  for (const primaryRetentionHours of [30,72] as const) {
    const input = {...archive,primaryRetentionHours};
    assert.throws(()=>forecastVisitArchive({...input,primaryExpiresByHour:Array(30).fill(0)}),/invalid_visit_forecast/);
    assert.throws(()=>forecastVisitArchive({...input,primaryExpiresByHour:[...Array(71).fill(0),-1]}),/invalid_visit_expiry/);
  }
});

test("a comfortable current free balance may hide a deficit during the parallel period",()=>{
  const used = Math.round(13.13*gib);
  const r = forecastVisitArchive({...archive,hostFreeBytes:Math.floor(35.7*gib),extraWorkingBytes:0,
    primaryBytesPerHour:Math.ceil(8.74*gib/30),entranceBytesPerHour:Math.ceil(8.92*gib/30),
    primaryUsedBytes:used,primaryExpiresByHour:Array<number>(72).fill(Math.floor(used/72))});
  assert.equal(r.fits,false); assert.ok(r.shortfallBytes>0);
});

test("diagnostics distinguish new installation slots from real host pressure and camera gaps",()=>{
  const common = {lastSegmentEndMs:now-1000,gapSeconds:0,clipSeconds:20,pendingClips:0,evidenceAtRisk:false};
  const h = {measuredMs:now,nowMs:now,maxAgeMs:60000,entrance:{...common,cameraId:"a"},
    checkout:{...common,cameraId:"b"},blocked:["network_slots_exhausted"],queueSeconds:0,secondsToDeadline:3600,archive};
  assert.equal(visitDiagnostics(plan,h).state,"eligible");
  for(const delta of [{measuredMs:now-61000},{measuredMs:now-5000},{blocked:["cpu_load"]},{queueSeconds:3600},
    {checkout:h.entrance},{checkout:{...h.checkout,gapSeconds:4}},{entrance:{...h.entrance,evidenceAtRisk:true}}]) {
    assert.equal(visitDiagnostics(plan,{...h,...delta}).state,"hold");
  }
});

test("separate measured savings, missing data, extra AI charges and customer media leakage",()=>{
  const base = {assessmentKey:scope.assessmentKey,complete:true,visits:10,linked:8,inconclusive:2,
    checkedAlerts:0,falseAlerts:0,qwenCalls:2,qwenSeconds:201,lunaCalls:5,vercelMediaBytes:900,costCents:200};
  const local = {...base,lunaCalls:0,vercelMediaBytes:0,costCents:120};
  const r = compareVisitDay(plan,base,local);
  assert.equal(r.state,"complete"); assert.equal(r.savingRatio,0.4); assert.equal(r.currentFalseRate,null);
  for(const change of [{complete:false},{costCents:null},{lunaCalls:1},{vercelMediaBytes:1}]) {
    assert.equal(compareVisitDay(plan,base,{...local,...change}).savingCents,null);
  }
  assert.throws(()=>compareVisitDay(plan,base,{...local,assessmentKey:"wrong"}));
});

test("scope is constrained to the visit interval and both days of a midnight crossing",()=>{
  const sample = source("Sucesso");
  const at = Date.parse(sample.snapshot.transactions[0].sourceTransactionAt);
  const earlier = planVisitComparison(config,grants,{...window,toMs:at},now);
  const later = planVisitComparison(config,grants,{...window,fromMs:at},now);
  assert.equal(earlier.mode,"compare"); assert.equal(later.mode,"compare");
  assert.deepEqual(oniiVisitFields(earlier,day,{...sample,scope:earlier.scope}),[]);
  assert.equal(oniiVisitFields(later,day,{...sample,scope:later.scope}).length,1);
  const next = {...sample.snapshot,localDate:"2026-12-23",transactions:sample.snapshot.transactions.map(
    t=>({...t,sourceTransactionAt:new Date(now-120000).toISOString()}))};
  assert.throws(()=>oniiVisitFields(plan,next.localDate,{scope,snapshot:next}),/visit_day_pending/);
  const laterMs = now+86400000;
  const closed = planVisitComparison({...config,validUntilMs:laterMs+60000},
    grants.map(g=>({...g,allowedUntilMs:laterMs+30000})),window,laterMs);
  assert.equal(closed.mode,"compare");
  assert.equal(oniiVisitFields(closed,next.localDate,{scope:closed.scope,snapshot:next}).length,1);
  const previous={...sample.snapshot,localDate:"2026-12-21",transactions:sample.snapshot.transactions.map(
    t=>({...t,sourceTransactionAt:new Date(at-86400000).toISOString()}))};
  assert.throws(()=>oniiVisitFields(plan,previous.localDate,{scope,snapshot:previous}),/visit_day_mismatch/);
});

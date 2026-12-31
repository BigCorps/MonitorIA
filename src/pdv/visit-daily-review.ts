/** Private worker only. One durable claim per scoped fiscal day, including
 * retries after restart. No HTTP route, cron, credential or payment writes.
 * Authorize returns server grants and the independent, approved day close.
 * A report, successful API call or matching total is never that authority. */
import {createHash,randomUUID} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {planVisitDay,type ActiveVisitDay} from "../lib/visit-day";
import type {VisitComparison,VisitGrant} from "../lib/visit-comparison";
import {touchPayVisitSnapshot,linvixVisitSnapshot} from "./visit-report-adapters";
import {visitFiscalRevision,type VisitFiscalSnapshot} from "./visit-reconciliation";
import {runPrivateVisitReview} from "./visit-private-review";

type Touch=Parameters<typeof touchPayVisitSnapshot>;
type Linvix=Parameters<typeof linvixVisitSnapshot>;
type TouchReader={
  connectionId:string; revision:string;
  listPointsOfSale():Promise<readonly Touch[1]["point"][]>;
  auditDay(pointId:number,day:string):Promise<Touch[1]["audit"]>;
};
type Source=
 | {kind:"touchpay";binding:Touch[0]}
 | {kind:"linvix";binding:Linvix[0];workbookSha256:string};

export type VisitDayApproval=Readonly<{
  config:VisitComparison;grants:readonly VisitGrant[];source:Source;
  close:Readonly<{
    localDate:string;confirmedAtMs:number;
    /** Increase after a corrected fiscal day or a new evidence revision. */
    revision:number;
    /** Supplied only by the fiscal authority after confirming the exact set of
     * approved rows. A checksum from the current API response is not approval. */
    ledgerDigest:string;allChannelsSettled:boolean;
  }>;
}>;
type Reader=
 | {kind:"touchpay";open:(connectionId:string,revision:string,siteId:string,current?:()=>Promise<boolean>)=>Promise<TouchReader>}
 | {kind:"linvix";readWorkbook:(localDate:string,siteId:string)=>Promise<Buffer>;parseLinvixDaily:(file:Buffer,day:string)=>Linvix[1]};
type Evidence=ReturnType<Parameters<typeof runPrivateVisitReview>[3]>;
type Reviewed=Extract<ReturnType<typeof runPrivateVisitReview>,{state:"review_only"}>;
type Input={
  authorize:()=>Promise<VisitDayApproval|null>;
  reader:Reader;
  // This callback loads existing reviews. Candidate keys are for a separately
  // checked association, never an instruction to match the nearest timestamp.
  evidence:(day:ActiveVisitDay,candidates:readonly {identity:string;atMs:number}[],
    stillAuthorized?:()=>Promise<boolean>)=>Promise<Evidence>;
  // Consumer must acknowledge a durable idempotent private write by this key.
  // No token, URL, image, product, payment or customer information supplied.
  accept:(key:string,review:Reviewed)=>Promise<boolean>;
};
const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sha=(s:unknown)=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const id=(s:unknown)=>typeof s==="string"&&s.trim()===s&&s.length>0;
const pos=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
const hold=(reason:string)=>({state:"hold",reason} as const);

/** For comparison with an independently approved ledger in the fiscal service.
 * Opaque record identities include the unit and account. Deliberately excludes
 * temporary read deadlines and payment assumptions. Not a proof by itself. */
export function visitLedgerDigest(s:VisitFiscalSnapshot) {
  const {provider,moduleId,branchCode,terminalId,timeZone}=s.source;
  return hash(["visit-ledger-v1",s.organizationId,s.siteId,s.bindingRevision,provider,moduleId,branchCode,terminalId,
    timeZone,s.day.fromMs,s.day.toMs,s.transactions.map(t=>[t.identity,t.revision,t.atMs])]);
}

function preflight(a:VisitDayApproval|null,now:number) {
  if(!a||a.config.mode!=="compare")return null;
  const {config:c,source:r,close:k}=a,b=r.binding;
  if(c.provider!==r.kind||c.timeZone!=="America/Sao_Paulo"||c.organizationId!==b.organizationId||
     c.siteId!==b.siteId||c.revision!==b.bindingRevision||
     (["provider","moduleId","branchCode","terminalId","timeZone"] as const).some(j=>c[j]!==b.source[j])||
     !pos(b.validUntilMs)||now>=b.validUntilMs||b.qualification?.approvedSalesOnly!==true||
     b.qualification.completeLedger!==true||k.allChannelsSettled!==true||!sha(k.ledgerDigest)||
     !pos(k.revision)||!pos(k.confirmedAtMs)||k.confirmedAtMs>now||!/^\d{4}-\d\d-\d\d$/.test(k.localDate))return null;
  const fromMs=Date.parse(k.localDate+"T00:00:00-03:00"),toMs=fromMs+86400000;
  if(!pos(fromMs)||new Date(fromMs).toISOString().slice(0,10)!==k.localDate||k.confirmedAtMs<toMs)return null;
  const day=planVisitDay(c,a.grants,{fromMs,toMs},k.ledgerDigest,now);
  if(day.mode!=="compare"||!day.closed||day.plan.window.fromMs!==fromMs)return null;
  let reader;
  if(r.kind==="touchpay"){
    const x=r.binding.account;
    if(!id(x.id)||!id(x.revision)||x.siteId!==c.siteId||!pos(x.point.id)||!pos(x.point.machineBoxId))return null;
    reader=[r.kind,x.id,x.revision,x.point.id,x.point.machineBoxId];
  }else{
    if(r.binding.terminalAndPaymentTimeVerified!==true||!sha(r.workbookSha256))return null;
    reader=[r.kind,r.workbookSha256];
  }
  const slot=hash(["visit-day-v1",day.plan.scope.terminalScope,k.localDate]);
  const key=hash([slot,k.revision,k.confirmedAtMs,day.plan.scope.assessmentKey,reader]);
  return {slot,key};
}

async function project(a:VisitDayApproval,reader:Reader,clock:()=>number,current:()=>Promise<boolean>){
  const r=a.source,d=a.close.localDate;
  if(r.kind==="touchpay"&&reader.kind==="touchpay"){
    const b=r.binding.account;
    const api=await reader.open(b.id,b.revision,a.config.siteId,current);
    if(api.connectionId!==b.id||api.revision!==b.revision||clock()>=r.binding.validUntilMs||!await current())return null;
    const list=await api.listPointsOfSale();
    const matches=list.filter(p=>p.id===b.point.id||p.machineBoxId===b.point.machineBoxId);
    if(list.length>500||matches.length!==1||matches[0].id!==b.point.id||
       matches[0].machineBoxId!==b.point.machineBoxId||!await current())return null;
    const audit=await api.auditDay(b.point.id,d);
    if(audit.day!==d||!audit.readScope||!await current())return null;
    return touchPayVisitSnapshot(r.binding,{connectionId:api.connectionId,revision:api.revision,point:matches[0],audit},clock());
  }
  if(r.kind==="linvix"&&reader.kind==="linvix"){
    const bytes=await reader.readWorkbook(d,a.config.siteId);
    if(!bytes.length||bytes.length>750000||createHash("sha256").update(bytes).digest("hex")!==r.workbookSha256)return null;
    const report=reader.parseLinvixDaily(bytes,d);
    if(report.localDate!==d)return null;
    return linvixVisitSnapshot(r.binding,report,clock());
  }
  return null;
}

/** Use one private SQLite database on the VM, not on the checkout. Only
 * opaque claims are stored. No transaction held during network or video I/O.
 * A failed sink retries with the same key. A stale owner cannot finalize it. */
export function dailyVisitWorker(db:DatabaseSync,clock:()=>number=Date.now){
  db.exec(`CREATE TABLE IF NOT EXISTS private_visit_days_v1 (
    slot TEXT PRIMARY KEY, revision INTEGER NOT NULL, job TEXT NOT NULL, owner TEXT NOT NULL,
    lease_until INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0)`);
  const claim=db.prepare(`INSERT INTO private_visit_days_v1(slot,revision,job,owner,lease_until) VALUES (?,?,?,?,?)
    ON CONFLICT(slot) DO UPDATE SET revision=excluded.revision,job=excluded.job,owner=excluded.owner,
      lease_until=excluded.lease_until,done=0
    WHERE lease_until<=? AND (revision<excluded.revision OR (revision=excluded.revision AND job=excluded.job AND done=0))`);
  const existing=db.prepare("SELECT done,job FROM private_visit_days_v1 WHERE slot=?");
  const owned=db.prepare("SELECT lease_until FROM private_visit_days_v1 WHERE slot=? AND owner=? AND done=0 AND lease_until>?");
  const renew=db.prepare("UPDATE private_visit_days_v1 SET lease_until=? WHERE slot=? AND owner=? AND done=0 AND lease_until>?");
  const finish=db.prepare("UPDATE private_visit_days_v1 SET done=1,lease_until=0 WHERE slot=? AND owner=? AND done=0 AND lease_until>?");
  const release=db.prepare("UPDATE private_visit_days_v1 SET lease_until=0 WHERE slot=? AND owner=? AND done=0");

  return async function run(input:Input) {
    const owner=randomUUID();
    let lease:string|undefined;
    try {
      const a=structuredClone(await input.authorize()),now=clock(),p=preflight(a,now);
      if(!a||!p||a.source.kind!==input.reader.kind)return hold("authorization_or_close");
      const {slot,key}=p;
      if(!claim.run(slot,a.close.revision,key,owner,now+120000,now).changes){
        const row=existing.get(slot);
        return row?.job===key&&row.done===1?{state:"duplicate"} as const:hold("busy_or_stale");
      }
      lease=slot;
      const current=async()=>{
        const fresh=await input.authorize(),t=clock();
        if(!Number.isSafeInteger(t)||t<now||t>=a.source.binding.validUntilMs||preflight(fresh,t)?.key!==key)return false;
        const row=owned.get(slot,owner,t);
        if(!row)return false;
        // Extend on verified progress only. No background timer, no revival
        // of an expired claim or of a claim taken over after a restart.
        return Number(row.lease_until)>t+60000||renew.run(t+120000,slot,owner,t).changes===1;
      };
      const s=await project(a,input.reader,clock,current);
      if(!s||!s.completeLedger||visitLedgerDigest(s)!==a.close.ledgerDigest)return hold("unverified_ledger");
      if(!await current())return hold("authorization_changed");
      const day=planVisitDay(a.config,a.grants,s.day,visitFiscalRevision(s),clock());
      if(day.mode!=="compare")return hold("authorization_changed");
      const evidence=await input.evidence(day,s.transactions.map(({identity,atMs})=>({identity,atMs})),current);
      if(!await current()||evidence.settlement.closure.confirmedAtMs!==a.close.confirmedAtMs)
        return hold("authorization_or_close");
      const result=runPrivateVisitReview(a.config,a.grants,{kind:"normalized",snapshot:s},()=>evidence,clock());
      if(result.state!=="review_only"||result.coverage!=="closed"||result.assessmentKey!==day.plan.scope.assessmentKey)
        return hold("incomplete_review");
      if(!await current()||await input.accept(key,result)!==true)return hold("unacknowledged");
      if(!await current()||!finish.run(slot,owner,clock()).changes)return hold("authorization_changed");
      lease=undefined;
      return {state:"reviewed"} as const;
    }catch{return hold("unavailable");}
    finally{
      if(lease)try{release.run(lease,owner);}catch{/* A storage outage permits expiry, never a blind ACK. */}
    }
  };
}

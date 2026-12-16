/**
 * Server-side ingestion boundary for a homologated CSV. No production adapter
 * is registered yet: the repository MUST enforce every grant and revision
 * inside the same transaction that compares/inserts receipts.
 */
import {createHash} from "node:crypto";
import {prepareDailySalesCsv,prepareDailySalesRows,type DailyCsvProfile,type CsvDailyCandidate} from "./csv-daily-adapter";

import {readSalesXlsxRows} from "./xlsx-sales-diagnostic";

type Scope={actorId:string;organizationId:string;moduleId:string};
type Grant={branchCode:string;terminalId:string;cameraId:string;zoneId:string;siteId:string};
export type CsvImportContext=Scope & {
 provider:"csv"; enabled:boolean; paused:boolean; approved:boolean; dailyUploadReady?:boolean;
 moduleRevision:number; profile:DailyCsvProfile; grants:readonly Grant[];
};
type PlannedReceipt={
 storageId:string; sourceSaleId:string; candidate:CsvDailyCandidate;
 binding:Grant;
 // Eligibility for future evidence planning, never proof of actual retention.
 evidence:"paid_receipt"|"non_payment_review";
};
export type CsvImportBatch={
 scope:Scope;moduleRevision:number;profileRevision:number;
 receipts:readonly PlannedReceipt[];
};
export type CsvCommitCounts={inserted:number;duplicates:number;conflicts:number;blocked:number};
export interface CsvImportRepository {
 /** Must resolve authenticated membership, provider, active module, approved
  * server-owned profile and bindings; null for inaccessible/unapproved scope. */
 loadAuthorizedContext(scope:Scope):Promise<CsvImportContext|null>;
 /** Atomic: lock module, recheck membership, grants, profile and module
  * revision, then compare/insert by module+storageId. No overwrite on conflict,
  * all-or-nothing for new receipts if any conflict (count untouched new
  * receipts as blocked); no inference task creation, no raw CSV persistence. Throw on stale scope.
  * Return committed counts (not the candidate preview counts). */
 commitIfCurrent(batch:CsvImportBatch):Promise<CsvCommitCounts>;
}
const fail=(code:string):never=>{throw new Error(code)};
const scopeKey=(branch:string,terminal:string)=>JSON.stringify([branch,terminal]);
export function prepareAuthorizedCsvImport(bytes:Uint8Array,scope:Scope,ctx:CsvImportContext){
 if(ctx.actorId!==scope.actorId||ctx.organizationId!==scope.organizationId||ctx.moduleId!==scope.moduleId||
    ctx.provider!=="csv"||!ctx.enabled||ctx.paused||!ctx.approved||
    !Number.isSafeInteger(ctx.moduleRevision)||ctx.moduleRevision<1||
    ctx.profile.organizationId!==scope.organizationId||ctx.profile.moduleId!==scope.moduleId)
  return fail("csv_import_not_authorized");
 const grants=new Map<string,Grant>();
 for(const g of ctx.grants){
  const key=scopeKey(g.branchCode,g.terminalId);
  if(grants.has(key)||!g.cameraId||!g.zoneId||!g.siteId)return fail("invalid_csv_grants");
  grants.set(key,g);
 }
 if(ctx.profile.bindings.some(b=>!grants.has(scopeKey(b.branchCode,b.terminalId))))
  return fail("csv_binding_not_authorized");
 const result=ctx.profile.fileFormat==="xlsx"?prepareDailySalesRows(readSalesXlsxRows(bytes),ctx.profile):prepareDailySalesCsv(bytes,ctx.profile);
 const receipts:PlannedReceipt[]=result.newReceipts.map(candidate=>{
  const r=candidate.receipt;
  const binding=grants.get(scopeKey(r.branchCode,r.terminalId));
  if(!binding)return fail("csv_binding_not_authorized");
  // Stable across imports/profile revisions, separate IDs for different
  // terminals even where fiscal sale numbers restart. Keep original ID.
  const storageId="csv:"+createHash("sha256").update(candidate.key,"utf8").digest("hex");
  return {storageId,sourceSaleId:r.saleId,candidate,binding:{...binding},
   evidence:r.hasPaymentRecord?"paid_receipt":"non_payment_review"};
 });
 const batch:CsvImportBatch={scope:{...scope},moduleRevision:ctx.moduleRevision,
  profileRevision:ctx.profile.revision,receipts};
 return {batch,result};
}
export async function importAuthorizedDailyCsv(bytes:Uint8Array,scope:Scope,repo:CsvImportRepository){
 const ctx=await repo.loadAuthorizedContext(scope);
 if(!ctx)return fail("csv_import_not_authorized");
 const {batch,result}=prepareAuthorizedCsvImport(bytes,scope,ctx);
 // File-level atomic admission: never silently import part of a report with
 // invalid receipts, because a missing sale could cause false suspicion.
 if(result.rejected||result.conflicts)return {state:"review_required" as const,
  rows:result.rows,rejected:result.rejected,errors:result.errors,inserted:0,duplicates:0,conflicts:0,blocked:batch.receipts.length};
 const counts=await repo.commitIfCurrent(batch);
 if([counts.inserted,counts.duplicates,counts.conflicts,counts.blocked].some(n=>!Number.isSafeInteger(n)||n<0)||
    counts.inserted+counts.duplicates+counts.conflicts+counts.blocked!==batch.receipts.length||
    (counts.conflicts>0&&counts.inserted>0)||(counts.blocked>0&&counts.conflicts===0))return fail("invalid_csv_commit_result");
 return {state:counts.conflicts?"review_required" as const:"committed" as const,
  rows:result.rows,rejected:0,errors:{},...counts};
}

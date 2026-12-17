/**
 * Server-side ingestion boundary for a homologated CSV. No production adapter
 * is registered yet: the repository MUST enforce every grant and revision
 * inside the same transaction that compares/inserts receipts.
 */
import {createHash} from "node:crypto";
import {prepareDailySalesCsv,prepareDailySalesRows,type DailyCsvProfile,type CsvDailyCandidate} from "./csv-daily-adapter";

import {readSalesXlsxRows} from "./xlsx-sales-diagnostic";
import {normalizeOniiDailyXlsx,type OniiDailyScope,type OniiDailySnapshot} from "./onii-daily-snapshot";

type Scope={actorId:string;organizationId:string;moduleId:string};
type Grant={branchCode:string;terminalId:string;cameraId:string;zoneId:string;siteId:string};
type ImportContextBase=Scope & {
 provider:"csv"; enabled:boolean; paused:boolean; approved:boolean; dailyUploadReady?:boolean;
 moduleRevision:number; grants:readonly Grant[];
};
export type CsvImportContext=ImportContextBase & {profile:DailyCsvProfile};
export type OniiSourceProfile=OniiDailyScope & {version:1;revision:number;sourceFormat:"onii_daily_v1";fileFormat:"xlsx"};
export type OniiImportContext=ImportContextBase & {profile:OniiSourceProfile};
export type FileImportContext=CsvImportContext|OniiImportContext;
export type OniiSnapshotBatch={scope:Scope;moduleRevision:number;profileRevision:number;binding:Grant;snapshot:OniiDailySnapshot};
export function isOniiImportContext(ctx:FileImportContext):ctx is OniiImportContext{
 return "sourceFormat" in ctx.profile&&ctx.profile.sourceFormat==="onii_daily_v1";
}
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
export type CsvCommitCounts={inserted:number;duplicates:number;conflicts:number;blocked:number;missing?:number};
export interface CsvImportRepository {
 /** Must resolve authenticated membership, provider, active module, approved
  * server-owned profile and bindings; null for inaccessible/unapproved scope. */
 loadAuthorizedContext(scope:Scope):Promise<FileImportContext|null>;
 /** Atomic: lock module, recheck membership, grants, profile and module
  * revision, then compare/insert by module+storageId. No overwrite on conflict,
  * all-or-nothing for new receipts if any conflict (count untouched new
  * receipts as blocked); no inference task creation, no raw CSV persistence. Throw on stale scope.
  * Return committed counts (not the candidate preview counts). */
 commitIfCurrent(batch:CsvImportBatch):Promise<CsvCommitCounts>;
 /** Separate immutable source staging: never write paid fiscal receipt or AI jobs. */
 commitOniiSnapshotIfCurrent?(batch:OniiSnapshotBatch):Promise<CsvCommitCounts>;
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
export function prepareAuthorizedOniiSnapshot(bytes:Uint8Array,scope:Scope,ctx:OniiImportContext):OniiSnapshotBatch{
 const p=ctx.profile;
 if(ctx.actorId!==scope.actorId||ctx.organizationId!==scope.organizationId||ctx.moduleId!==scope.moduleId||
   ctx.provider!=="csv"||ctx.enabled!==true||ctx.paused!==false||ctx.approved!==true||ctx.dailyUploadReady!==true||
   !Number.isSafeInteger(ctx.moduleRevision)||ctx.moduleRevision<1||p.version!==1||!Number.isSafeInteger(p.revision)||p.revision<1||
   p.organizationId!==scope.organizationId||p.moduleId!==scope.moduleId||p.sourceFormat!=="onii_daily_v1"||p.fileFormat!=="xlsx"||
   ctx.grants.length!==1)return fail("csv_import_not_authorized");
 const binding=ctx.grants[0],uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(binding.branchCode!==p.branchCode||binding.terminalId!==p.terminalId||![binding.cameraId,binding.zoneId,binding.siteId].every(x=>uuid.test(x)))return fail("csv_binding_not_authorized");
 const snapshot=normalizeOniiDailyXlsx(bytes,p);
 return {scope:{...scope},moduleRevision:ctx.moduleRevision,profileRevision:p.revision,binding:{...binding},snapshot};
}
export async function importAuthorizedDailyCsv(bytes:Uint8Array,scope:Scope,repo:CsvImportRepository){
 const ctx=await repo.loadAuthorizedContext(scope);
 if(!ctx)return fail("csv_import_not_authorized");
 if(isOniiImportContext(ctx)){
  if(!repo.commitOniiSnapshotIfCurrent)return fail("onii_snapshot_repository_unavailable");
  const batch=prepareAuthorizedOniiSnapshot(bytes,scope,ctx),counts=await repo.commitOniiSnapshotIfCurrent(batch);
  if([counts.inserted,counts.duplicates,counts.conflicts,counts.blocked].some(n=>!Number.isSafeInteger(n)||n<0)||
   counts.inserted+counts.duplicates+counts.conflicts+counts.blocked!==batch.snapshot.transactions.length||
   !Number.isSafeInteger(counts.missing)||counts.missing!<0||
   ((counts.conflicts>0||counts.missing!>0)&&counts.inserted>0)||(counts.blocked>0&&counts.conflicts===0&&counts.missing===0))return fail("invalid_csv_commit_result");
  return {state:counts.conflicts||counts.missing?"review_required" as const:"committed" as const,rows:batch.snapshot.rows,rejected:0,errors:{},...counts};
 }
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

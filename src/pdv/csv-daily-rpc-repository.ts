/** Server-only adapter to the staged file receipt RPC contract.
 * Do not attach a public route until the SQL draft is migrated and tested.
 * Actor and organization must come from the authenticated server session.
 */
import type {FileImportContext,CsvImportRepository,CsvCommitCounts} from "./csv-daily-ingestion";
type RpcReply={data:unknown;error:unknown};
type Rpc=(name:"sales_file_load_context"|"sales_file_commit_batch"|"sales_file_commit_onii_snapshot",args:Record<string,unknown>)=>PromiseLike<RpcReply>;
const fail=(code:string):never=>{throw new Error(code);};
const obj=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==="object"&&!Array.isArray(value);
export function createCsvRpcRepository(rpc:Rpc):CsvImportRepository{
 return {
  async loadAuthorizedContext(scope){
   const {data,error}=await rpc("sales_file_load_context",{p_actor:scope.actorId,p_org:scope.organizationId,p_module:scope.moduleId});
   if(error)return fail("file_import_context_unavailable");
   if(data===null)return null;
   if(!obj(data)||data.actorId!==scope.actorId||data.organizationId!==scope.organizationId||data.moduleId!==scope.moduleId||
      data.provider!=="csv"||data.enabled!==true||data.paused!==false||data.approved!==true||
      !obj(data.profile)||!Array.isArray(data.grants)||!Number.isSafeInteger(data.moduleRevision))
      return fail("invalid_file_import_context");
   // The normalizer checks the server-owned profile and every binding again.
   return data as unknown as FileImportContext;
  },
  async commitOniiSnapshotIfCurrent(batch){
   const {data,error}=await rpc("sales_file_commit_onii_snapshot",{p_actor:batch.scope.actorId,p_org:batch.scope.organizationId,p_module:batch.scope.moduleId,
    p_module_revision:batch.moduleRevision,p_profile_revision:batch.profileRevision,p_binding:batch.binding,p_snapshot:batch.snapshot});
   if(error)return fail("file_import_commit_unavailable");
   if(!obj(data)||!["inserted","duplicates","conflicts","blocked","missing"].every(k=>typeof data[k]==="number"&&Number.isSafeInteger(data[k])&&(data[k] as number)>=0))return fail("invalid_file_commit_counts");
   const counts=data as unknown as CsvCommitCounts;
   if(counts.inserted+counts.duplicates+counts.conflicts+counts.blocked!==batch.snapshot.transactions.length||
      (counts.conflicts>0||counts.missing!>0)&&counts.inserted>0||counts.blocked>0&&counts.conflicts===0&&counts.missing===0)return fail("invalid_file_commit_counts");
   return {inserted:counts.inserted,duplicates:counts.duplicates,conflicts:counts.conflicts,blocked:counts.blocked,missing:counts.missing};
  },
  async commitIfCurrent(batch){
   const {data,error}=await rpc("sales_file_commit_batch",{p_actor:batch.scope.actorId,p_org:batch.scope.organizationId,p_module:batch.scope.moduleId,
    p_module_revision:batch.moduleRevision,p_profile_revision:batch.profileRevision,p_receipts:batch.receipts});
   if(error)return fail("file_import_commit_unavailable");
   if(!obj(data)||!["inserted","duplicates","conflicts","blocked"].every(k=>typeof data[k]==="number"&&Number.isSafeInteger(data[k])&&(data[k] as number)>=0))
    return fail("invalid_file_commit_counts");
   const counts=data as unknown as CsvCommitCounts;
   if(counts.inserted+counts.duplicates+counts.conflicts+counts.blocked!==batch.receipts.length||
    counts.conflicts>0&&counts.inserted>0||counts.blocked>0&&counts.conflicts===0)
    return fail("invalid_file_commit_counts");
   return {inserted:counts.inserted,duplicates:counts.duplicates,conflicts:counts.conflicts,blocked:counts.blocked};
  }
 };
}

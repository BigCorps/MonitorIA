/** Server-only reader for the candidate sales-file staging RPC. No live route.
 * A page contains common fiscal projections and non-payment records separately;
 * the returned cursor advances over *all* source records, not just paid ones.
 */
import {projectStoredFileReceipt,type FileReceiptScope,type StoredFileReceipt,type FileReceiptProjection} from "./file-receipt-projection";
type Input=Readonly<{actorId:string;organizationId:string;moduleId:string;from:string;to:string;limit:number;before?:Readonly<{at:string;storageId:string}>}>;
type Rpc=(name:"sales_file_list_receipts",args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:unknown}>;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const ts=(s:unknown)=>typeof s==="string"&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)?Date.parse(s):NaN;
export async function loadFileReceiptProjectionPage(input:Input,rpc:Rpc){
 if(!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>200)throw Error("invalid_file_projection_limit");
 const from=ts(input.from),to=ts(input.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to||to-from>31*86400_000||
    input.before&&(!Number.isFinite(ts(input.before.at))||ts(input.before.at)<from||ts(input.before.at)>=to||
     !/^csv:[0-9a-f]{64}$/.test(input.before.storageId)))throw Error("invalid_file_projection_range");
 const {data,error}=await rpc("sales_file_list_receipts",{p_actor:input.actorId,p_org:input.organizationId,p_module:input.moduleId,
  p_from:input.from,p_to:input.to,p_limit:input.limit,p_before_at:input.before?.at??null,p_before_id:input.before?.storageId??null});
 if(error)throw Error("file_projection_unavailable");
 if(data===null)return null;
 if(!obj(data)||!obj(data.context)||!Array.isArray(data.rows)||data.rows.length>input.limit+1)throw Error("invalid_file_projection_response");
 const ctx=data.context;
 if(ctx.actorId!==input.actorId||ctx.organizationId!==input.organizationId||ctx.moduleId!==input.moduleId||ctx.provider!=="csv"||
    ctx.enabled!==true||ctx.paused!==false||ctx.approved!==true||!obj(ctx.profile)||!Array.isArray(ctx.grants)||
    ctx.profile.organizationId!==input.organizationId||ctx.profile.moduleId!==input.moduleId||
    !Number.isSafeInteger(ctx.moduleRevision)||Number(ctx.moduleRevision)<1||!Number.isSafeInteger(ctx.profile.revision)||Number(ctx.profile.revision)<1||
    !ctx.grants.length||ctx.grants.length>100||ctx.grants.some(g=>!obj(g)))throw Error("invalid_file_projection_scope");
 const scope:FileReceiptScope={organizationId:input.organizationId,moduleId:input.moduleId,enabled:true,paused:false,approved:true,
  moduleRevision:ctx.moduleRevision as number,profileRevision:ctx.profile.revision as number,grants:ctx.grants as FileReceiptScope["grants"]};
 const projected:FileReceiptProjection[]=[];
 let prior:{at:string;storageId:string}|undefined=input.before;
 for(const raw of data.rows){
  if(!obj(raw)||!obj(raw.historical))throw Error("invalid_file_projection_row");
  const r=raw as unknown as StoredFileReceipt;
  const projection=projectStoredFileReceipt(scope,r);
  if(!projection)throw Error("invalid_file_projection_row");
  const at=projection.ref.sourceClosedAt,id=projection.ref.storageId;
  if(Date.parse(at)<from||Date.parse(at)>=to||
     prior&&(Date.parse(at)>Date.parse(prior.at)||Date.parse(at)===Date.parse(prior.at)&&id>=prior.storageId))throw Error("invalid_file_projection_order");
  prior={at,storageId:id};projected.push(projection);
 }
 const page=projected.slice(0,input.limit),last=page.at(-1);
 return {sales:page.flatMap(p=>p.kind==="fiscal_sale"?[p]:[]),nonPaymentReview:page.flatMap(p=>p.kind==="non_payment_review"?[p]:[]),
  nextCursor:projected.length>input.limit&&last?{at:last.ref.sourceClosedAt,storageId:last.ref.storageId}:null};
}

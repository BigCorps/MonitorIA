import { z } from "zod";
import { getAvisoKind } from "./rule-catalog";

const Claim = z.object({ dispatchId:z.string().uuid(),claimToken:z.string().uuid(),channel:z.enum(["push","sms","whatsapp"]),receiptId:z.string().uuid() });
const Permit = z.object({ claimToken:z.string().uuid(),dispatchId:z.string().uuid(),channel:z.enum(["push","sms","whatsapp"]),destination:z.string().min(1).max(128),
 /** A single logical Push dispatch may target every verified device of this same user. */
 pushDestinations:z.array(z.string().uuid()).min(1).max(2000).optional(),
 receiptId:z.string().uuid(),idempotencyKey:z.string().uuid(),appId:z.string().uuid().nullable(),origin:z.string().nullable(),organizationId:z.string().uuid(),ruleId:z.string().uuid(),alertCode:z.string(),
 observedAt:z.string().datetime({offset:true}),consentReference:z.string().uuid().nullable(),cameraId:z.string().uuid().nullable(),
 /** Data-minimal text built in SQL for PDV notices only (terminal, time, units, estimate). */
 // Never let an optional display text invalidate an authorized permit.
 detail:z.string().max(240).nullable().optional().catch(null) });
export type SendPermit = z.infer<typeof Permit>;
export type ProviderOutcome = { outcome:"accepted"; receipt:string } | { outcome:"rejected"; receipt:string } | { outcome:"unknown" } | { outcome:"reconciled"; status:"accepted"|"rejected"|"unknown" };
export interface AvisoDatabase { rpc(name:string,args?:Record<string,unknown>):Promise<{data:unknown;error:unknown}> }
export type AvisoTransport = { send(permit:Readonly<SendPermit>,signal:AbortSignal):Promise<ProviderOutcome> };
/** No route/cron constructs this executor. Two independent operational gates plus a
 * DB gate are mandatory. No default transport, retry, provider credentials or AI.
 * Adapters must return rejected ONLY on authoritative definitive rejection, never timeout/5xx. */
export async function processAvisoOnce(deps:{ db:AvisoDatabase; gates:{worker:boolean;delivery:boolean};
 transports:Partial<Record<"push"|"sms"|"whatsapp",AvisoTransport>>; timeoutMs?:number }) {
 if (!deps.gates.worker || !deps.gates.delivery) return {status:"off"} as const;
 const call=async(name:string,args?:Record<string,unknown>)=>{
  const result=await deps.db.rpc(name,args); if(result.error)throw Error("aviso_database_unavailable");return result.data;
 };
 const raw=await call("aviso_claim");
 if(raw===null)return {status:"idle"} as const;
 if(typeof raw==="object" && raw && "blocked" in raw && raw.blocked===true)return {status:"blocked"} as const;
 const claim=Claim.parse(raw);
 const args={p_dispatch:claim.dispatchId,p_token:claim.claimToken};
 // No approved transport: prove no send occurred; release the reservation atomically.
 const transport=deps.transports[claim.channel];
 if(!transport){await call("aviso_cancel_unsent",args);return {status:"transport_unavailable"} as const;}
 const rawPermit=await call("aviso_begin_send",args);
 if(rawPermit===null){const cancelled=await call("aviso_cancel_unsent",args);return {status:cancelled?"cancelled":"unknown"} as const;}
 // A malformed permit cannot authorize a provider call; once begun, keep capacity
 // until trusted reconciliation rather than claiming rejection from a parsing error.
 let outcome:ProviderOutcome={outcome:"unknown"};
 let timer:ReturnType<typeof setTimeout>|undefined;
 const abort=new AbortController();
 try{
  const permit=Permit.parse(rawPermit);
  if(permit.dispatchId!==claim.dispatchId || permit.idempotencyKey!==claim.dispatchId || permit.receiptId!==claim.receiptId || permit.channel!==claim.channel)throw Error("permit_mismatch");
  const ms=Math.max(1,Math.min(deps.timeoutMs??5000,10000));
  outcome=await Promise.race([transport.send(Object.freeze(permit),abort.signal),new Promise<ProviderOutcome>(resolve=>{
   timer=setTimeout(()=>{abort.abort();resolve({outcome:"unknown"});},ms);
  })]);
  if(outcome?.outcome==="reconciled"){
   if(claim.channel==="push" || !["accepted","rejected","unknown"].includes(outcome.status))throw Error("invalid_durable_result");
   return {status:outcome.status};
  }
  if(!["accepted","rejected","unknown"].includes(outcome?.outcome))outcome={outcome:"unknown"};
  if((outcome.outcome==="accepted" || outcome.outcome==="rejected") && (!outcome.receipt || outcome.receipt.length>200 || /[\x00-\x1f\x7f]/.test(outcome.receipt)))outcome={outcome:"unknown"};
 }catch{outcome={outcome:"unknown"};}
 finally{if(timer)clearTimeout(timer);}
 // Reconciliation failure bubbles up. Recovery holds uncertain capacity; never
 // retry the provider call or invent a receipt after a connection/commit error.
 await call("aviso_reconcile",{...args,p_outcome:outcome.outcome,p_receipt:outcome.outcome!=="unknown"?outcome.receipt:null});
 return {status:outcome.outcome} as const;
}
/** Bounded scanner for existing source catalog. Cursor ownership and scheduling are
 * supplied only by a future reviewed worker. Repeated source IDs dedup in SQL. */
export async function enqueueAvisoCandidate(db:AvisoDatabase,input:{ruleId:string;sourceId:string;recipientId:string;alertCode:string;sourceKind:string}){
 const kind=getAvisoKind(input.alertCode);
 if(!kind || kind.source!==input.sourceKind)throw Error("aviso_kind_invalid");
 const id=z.string().uuid();id.parse(input.ruleId);id.parse(input.sourceId);id.parse(input.recipientId);
 const result=await db.rpc("aviso_enqueue",{p_rule:input.ruleId,p_source:input.sourceId,p_recipient:input.recipientId});
 if(result.error)throw Error("aviso_enqueue_unavailable");return id.parse(result.data);
}

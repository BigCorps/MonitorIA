import { processAvisoOnce, type AvisoDatabase, type AvisoTransport } from "./processor";
/** Bounded batch runner. Not registered as route/cron. No production construction
 * exists while AVISOS_DELIVERY_ENABLED remains compile-time false. */
export async function runAvisoBatch(input:{db:AvisoDatabase;enabled:boolean;delivery:boolean;limit?:number;
 transports:Partial<Record<"push"|"sms"|"whatsapp",AvisoTransport>>}){
 if(!input.enabled || !input.delivery)return {status:"off",processed:0} as const;
 const limit=input.limit??5;
 if(!Number.isInteger(limit)||limit<1||limit>10)throw Error("aviso_batch_limit_invalid");
 const recovered=await input.db.rpc("aviso_recover");if(recovered.error)throw Error("aviso_recovery_unavailable");
 const scanned=await input.db.rpc("aviso_scan",{p_limit:Math.min(100,limit*10)});if(scanned.error)throw Error("aviso_scan_unavailable");
 let processed=0;const deadline=Date.now()+20000;
 while(processed<limit && Date.now()<deadline){
  const result=await processAvisoOnce({db:input.db,gates:{worker:input.enabled,delivery:input.delivery},transports:input.transports});
  if(result.status==="idle"||result.status==="off")break;
  processed++;
 }
 return {status:"processed",processed} as const;
}

import "server-only";
import {randomUUID} from "node:crypto";
import {createAdminClient} from "../lib/supabase/admin";

type ReviewCron="pdv-legacy-contextual"|"pdv-luna-overdue";
/** Distributed fence for expensive preparation as well as the paid work.
 * Existing per-sale reservations remain the authority for provider calls. */
export async function withPdvCronLease<T>(name:ReviewCron,work:()=>Promise<T>):Promise<T|{status:"busy"}>{
 const db=createAdminClient(),leaseId=randomUUID();
 const lease=await db.rpc("acquire_monitoria_cron_lease",{p_name:name,p_lease_id:leaseId,p_ttl_seconds:360}).abortSignal(AbortSignal.timeout(5000));
 if(lease.error)throw Error("pdv_cron_lease_unavailable");
 if(lease.data!==true)return {status:"busy"};
 try{return await work();}
 finally{
  try{
   const release=await db.rpc("release_monitoria_cron_lease",{p_name:name,p_lease_id:leaseId}).abortSignal(AbortSignal.timeout(5000));
   if(release.error)console.warn("pdv_cron_release_unavailable",name);
  }catch{console.warn("pdv_cron_release_unavailable",name);}
 }
}

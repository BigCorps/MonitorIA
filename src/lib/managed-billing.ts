import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";

export type ManagedBilling = {monthlyAmountCents:number;cameraCount:number;siteCount:number;operationalDashboard?:true};
export function parseManagedBilling(metadata:unknown):ManagedBilling|null {
 if(!metadata||typeof metadata!=="object")return null;
 const config=(metadata as Record<string,unknown>).managedMonthly;
 if(!config||typeof config!=="object")return null;
 const v=config as Record<string,unknown>;
 if(v.version!==1||!Number.isSafeInteger(v.monthlyAmountCents)||Number(v.monthlyAmountCents)<=0||
 !Number.isSafeInteger(v.cameraCount)||Number(v.cameraCount)<=0||!Number.isSafeInteger(v.siteCount)||Number(v.siteCount)<=0)return null;
 return {monthlyAmountCents:Number(v.monthlyAmountCents),cameraCount:Number(v.cameraCount),siteCount:Number(v.siteCount),...((metadata as Record<string,unknown>).managedOperationalDashboard===true?{operationalDashboard:true as const}:{})};
}
/** Caller must use the server-selected authenticated organization; never pass an organization from form or query parameters. */
export async function getManagedBilling(organizationId:string):Promise<ManagedBilling|null>{
 const db=createAdminClient();
 const r=await db.from("billing_accounts").select("metadata").eq("organization_id",organizationId).maybeSingle();
 if(r.error)throw new Error("managed_billing_unavailable");
 return parseManagedBilling(r.data?.metadata);
}

import "server-only";
import { createClient } from "@/src/lib/supabase/server";

export type ManagedBilling = {monthlyAmountCents:number;cameraCount:number;siteCount:number};
export function parseManagedBilling(metadata:unknown):ManagedBilling|null {
 if(!metadata||typeof metadata!=="object")return null;
 const config=(metadata as Record<string,unknown>).managedMonthly;
 if(!config||typeof config!=="object")return null;
 const v=config as Record<string,unknown>;
 if(v.version!==1||!Number.isSafeInteger(v.monthlyAmountCents)||Number(v.monthlyAmountCents)<=0||
 !Number.isSafeInteger(v.cameraCount)||Number(v.cameraCount)<=0||!Number.isSafeInteger(v.siteCount)||Number(v.siteCount)<=0)return null;
 return {monthlyAmountCents:Number(v.monthlyAmountCents),cameraCount:Number(v.cameraCount),siteCount:Number(v.siteCount)};
}
/** Caller uses server-selected authenticated organization; RLS also scopes billing data. */
export async function getManagedBilling(organizationId:string):Promise<ManagedBilling|null>{
 const db=await createClient();
 const r=await db.from("billing_accounts").select("metadata").eq("organization_id",organizationId).maybeSingle();
 if(r.error)throw new Error("managed_billing_unavailable");
 return parseManagedBilling(r.data?.metadata);
}

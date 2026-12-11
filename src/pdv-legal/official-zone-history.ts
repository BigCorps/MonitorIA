import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
type Scope=Readonly<{organizationId:string;cameraId:string;branchCode:string;terminalId:string;zoneId:string}>;
/** Historical zones remain visible only with the same current official
 * binding. Do not use a historical zone to grant a new camera or terminal. */
export async function officialCheckoutZoneIds(db:SupabaseClient,s:Scope):Promise<string[]>{
 const {data,error}=await db.rpc("pdv_official_checkout_zone_versions",{p_org:s.organizationId,p_camera:s.cameraId,p_branch:s.branchCode,p_terminal:s.terminalId,p_current_zone:s.zoneId});
 return [s.zoneId,...(!error&&Array.isArray(data)?data.map(r=>String(r.zone_id)).filter(id=>id!==s.zoneId):[])];
}
export async function authorizeHistoricalOfficialClip(db:SupabaseClient,org:string,c:{camera_id:string;branch_code:string;terminal_id:string;zone_id:string}){
 const b=await db.from("pdv_legal_camera_bindings").select("zone_id").eq("organization_id",org).eq("camera_id",c.camera_id).eq("branch_code",c.branch_code).eq("terminal_id",c.terminal_id).eq("status","draft").maybeSingle();
 if(b.error||!b.data)return false;
 return (await officialCheckoutZoneIds(db,{organizationId:org,cameraId:c.camera_id,branchCode:c.branch_code,terminalId:c.terminal_id,zoneId:b.data.zone_id})).includes(c.zone_id);
}

import type {SupabaseClient} from "@supabase/supabase-js";
import type {IntegrationCaptureAssignment} from "./integration-assignment";
import {isAuthorizedPdvTerminal} from "./authorized-terminals";
import {officialCheckoutZoneIds} from "./official-zone-history";

export type LocalCheckoutScope=Readonly<{branchId:string;terminalId:string;zoneIds:readonly string[]}>;
type OfficialBranch=Readonly<{branch_code:string;site_id:string;terminal_ids:string[];status:string;capture_enabled:boolean}>;

/** A configured official branch must remain enabled. The existing legacy
 * allowlist is only usable when no official branch row exists. Both paths
 * require the already validated camera/terminal assignment. */
export function checkoutGrantAllowed(g:Pick<IntegrationCaptureAssignment,"branchId"|"terminalId">,siteId:string,rows:readonly OfficialBranch[],legacy:boolean){
 const matching=rows.filter(b=>b.branch_code===g.branchId);
 if(matching.length===0)return legacy;
 return matching.length===1&&matching[0]!.site_id===siteId&&matching[0]!.status==="enabled"&&matching[0]!.capture_enabled===true&&matching[0]!.terminal_ids?.includes(g.terminalId)===true;
}
export function clipMatchesLocalCheckout(scopes:readonly LocalCheckoutScope[],c:{branch_code:string;terminal_id:string;zone_id:string}){
 return scopes.some(s=>s.branchId===c.branch_code&&s.terminalId===c.terminal_id&&s.zoneIds.includes(c.zone_id));
}
export async function loadLocalCheckoutScopes(db:SupabaseClient,org:string,camera:string,siteId:string,grants:readonly IntegrationCaptureAssignment[]):Promise<LocalCheckoutScope[]>{
 if(!grants.length||grants.length>4||grants.some(g=>g.cameraId!==camera||g.organizationId!==org||!/^\d{1,10}$/.test(g.branchId)||! /^[A-F0-9]{12}$/.test(g.terminalId)))return [];
 if(new Set(grants.map(g=>g.branchId+":"+g.terminalId)).size!==grants.length)return [];
 const branches=await db.from("pdv_legal_official_branches").select("branch_code,site_id,terminal_ids,status,capture_enabled").eq("organization_id",org).in("branch_code",[...new Set(grants.map(g=>g.branchId))]);
 if(branches.error||!branches.data)return [];
 const scopes:LocalCheckoutScope[]=[];
 for(const g of grants){
  const legacy=isAuthorizedPdvTerminal(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,org,g.branchId,g.terminalId);
  if(!checkoutGrantAllowed(g,siteId,branches.data,legacy))continue;
  const zoneIds=await officialCheckoutZoneIds(db,{organizationId:org,cameraId:camera,branchCode:g.branchId,terminalId:g.terminalId,zoneId:g.zoneId});
  if(!zoneIds.length||zoneIds.length>32||zoneIds.some(z=>! /^[a-f0-9-]{36}$/.test(z)))continue;
  scopes.push({branchId:g.branchId,terminalId:g.terminalId,zoneIds});
 }
 // Never accept a zone shared by different terminal scopes.
 const unique=scopes.flatMap(s=>s.zoneIds);
 return new Set(unique).size===unique.length?scopes:[];
}

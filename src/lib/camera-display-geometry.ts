import {createAdminClient} from "./supabase/admin";
import {loadLocalPdvBindings} from "./pdv-module-sales-data";
import {pdvGeometryForScope,type PdvMediaGeometry} from "../pdv-legal/media-geometry";
import {pdvPolicyScopes} from "../pdv-legal/module-policy";

/** The caller already authorized the organization and its camera rows.
 * Reuse only the existing explicit, camera/module-scoped correction. */
export async function loadCameraDisplayGeometry(organizationId:string,cameraIds:readonly string[]):Promise<Record<string,PdvMediaGeometry>>{
 if(!cameraIds.length)return {};
 try{
  const account=await createAdminClient().from("billing_accounts").select("metadata").eq("organization_id",organizationId).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
  if(account.error)return {};
  const configs=pdvPolicyScopes(account.data?.metadata,"pdvMediaGeometry").filter(c=>cameraIds.includes(c.cameraId));
  if(!configs.length)return {};
  const bindings=await loadLocalPdvBindings({organizationId,cameraIds:[...new Set(configs.map(c=>c.cameraId))]});
  const result:Record<string,PdvMediaGeometry>={};
  for(const config of configs){
   // A camera cannot receive geometry from two competing module policies.
   if(configs.filter(c=>c.cameraId===config.cameraId).length!==1||!bindings.some(b=>b.cameraId===config.cameraId&&b.moduleId===config.moduleId))continue;
   const geometry=pdvGeometryForScope(account.data?.metadata,{cameraId:config.cameraId,localReceipt:{moduleId:config.moduleId}});
   if(geometry)result[config.cameraId]=geometry;
  }
  return result;
 }catch{return {};}
}

import {createAdminClient} from "./supabase/admin";
import {loadLocalPdvBindings} from "./pdv-module-sales-data";
import {pdvGeometryForScope,type PdvMediaGeometry} from "../pdv-legal/media-geometry";

/** The caller already authorized the organization and its camera rows.
 * Reuse only the existing explicit, camera/module-scoped correction. */
export async function loadCameraDisplayGeometry(organizationId:string,cameraIds:readonly string[]):Promise<Record<string,PdvMediaGeometry>>{
 if(!cameraIds.length)return {};
 try{
  const account=await createAdminClient().from("billing_accounts").select("metadata").eq("organization_id",organizationId).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
  const config=account.data?.metadata?.pdvMediaGeometry;
  if(account.error||!config||config.enabled!==true||typeof config.cameraId!=="string"||!cameraIds.includes(config.cameraId))return {};
  const bindings=await loadLocalPdvBindings({organizationId,cameraIds:[config.cameraId]});
  const binding=bindings.find(b=>b.cameraId===config.cameraId&&b.moduleId===config.moduleId);
  if(!binding)return {};
  const geometry=pdvGeometryForScope(account.data?.metadata,{cameraId:binding.cameraId,localReceipt:{moduleId:binding.moduleId}});
  return geometry?{[binding.cameraId]:geometry}:{};
 }catch{return {};}
}

import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import type {PdvMonitoringSale} from "@/src/pdv-legal/monitoring-sales";
import type {PdvSaleVideo} from "@/src/pdv-legal/sale-visual-evidence";
import {oniiContextWindow,ONII_CONTEXT_MAX_CANDIDATES,selectOniiContextClips} from "./onii-context-window";
/** Recorded context around the ERP timestamp; never primary fiscal evidence.
 * Caller has already loaded the receipt in its authorized organization. */
export async function loadOniiContextVideos(organizationId:string,sale:PdvMonitoringSale,fiscal:readonly PdvSaleVideo[]=[]):Promise<PdvSaleVideo[]>{
 if(sale.localReceipt?.provider!=="onii"||(sale.cameraTerminalCount??1)>1)return [];
 const window=oniiContextWindow(sale.receivedAt);if(!window)return [];
 const admin=createAdminClient(),now=new Date().toISOString();
 try{
  const clips=await admin.from("clip_generation_requests").select("storage_asset_id,event_id,clip_starts_at,clip_ends_at")
   .eq("organization_id",organizationId).eq("camera_id",sale.cameraId).eq("status","ready")
   .lt("clip_starts_at",window.end).gt("clip_ends_at",window.start)
   .order("clip_starts_at",{ascending:true}).limit(ONII_CONTEXT_MAX_CANDIDATES+1);
  if(clips.error||!clips.data?.length||clips.data.length>ONII_CONTEXT_MAX_CANDIDATES)return [];
  const ids=[...new Set(clips.data.flatMap(c=>c.storage_asset_id?[c.storage_asset_id]:[]))];if(!ids.length)return [];
  const assets=await admin.from("storage_assets").select("id,event_id,content_sha256,byte_size").eq("organization_id",organizationId)
   .eq("camera_id",sale.cameraId).eq("kind","preserved_clip").eq("status","ready").is("deleted_at",null).gt("expires_at",now).in("id",ids);
  if(assets.error||!assets.data?.length)return [];
  const eligible=assets.data.filter(a=>a.event_id&&/^[0-9a-f]{64}$/i.test(a.content_sha256??"")&&Number(a.byte_size)>0);
  if(!eligible.length)return [];
  const events=await admin.from("events").select("id").eq("organization_id",organizationId).eq("camera_id",sale.cameraId)
   .is("deleted_at",null).gt("expires_at",now).in("id",eligible.map(a=>a.event_id));
  if(events.error||!events.data)return [];
  const valid=new Map(eligible.filter(a=>events.data.some(e=>e.id===a.event_id)).map(a=>[a.id,a.event_id]));
  return selectOniiContextClips(clips.data.filter(c=>c.storage_asset_id&&c.event_id&&valid.get(c.storage_asset_id)===c.event_id).map(c=>({assetId:c.storage_asset_id!,startedAt:c.clip_starts_at,endedAt:c.clip_ends_at})),
   {startedAt:window.start,endedAt:window.end},fiscal);
 }catch{return [];}
}

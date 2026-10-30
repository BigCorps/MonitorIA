import {createClient} from "@supabase/supabase-js";
import {runVisualServiceOnce} from "../../src/pdv-legal/visual-service";
import {makeVisualStorage} from "../../src/pdv-legal/visual-storage";
import {processPdvManifestSupervised} from "./supervised-process";
import {pilotManifestSchema} from "../../src/pdv-legal/pilot-manifest";
import {isAuthorizedPdvTerminal} from "../../src/pdv-legal/authorized-terminals";

/** Dedicated Linux worker. Explicit one-shot invocation; no cron or auto-start. */
async function main(){
 const env=process.env;
 if(env.PDV_VISUAL_WORKER_ENABLED!=="true"){process.stdout.write('{"status":"off"}\n');return;}
 const org=env.PDV_LEGAL_PILOT_ORGANIZATION_ID??"",url=env.NEXT_PUBLIC_SUPABASE_URL??"",key=env.SUPABASE_SERVICE_ROLE_KEY??"",model=env.PDV_VISUAL_MODEL_PATH??"";
 if(!/^[a-f0-9-]{36}$/i.test(org)||!url||!key||!model||env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true")throw new Error();
 const base=new URL(url);if(base.protocol!=="https:")throw new Error();
 let stageSignal:AbortSignal|undefined=AbortSignal.timeout(15000);
 const admin=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>fetch(input,{...init,signal:stageSignal??AbortSignal.timeout(10000)})}});
 const rpc=async(name:string,args:Record<string,unknown>)=>{const r=await admin.rpc(name,args);return {data:r.data,error:r.error};};
 const result=await runVisualServiceOnce({enabled:true,organizationId:org,modelPath:model,rpc,storage:makeVisualStorage(rpc,org),
  process:async(raw,deadline,path)=>{stageSignal=undefined;const localDeadline=new Date(Math.min(Date.parse(deadline),Date.now()+110000)).toISOString();const value=pilotManifestSchema.parse(raw);return processPdvManifestSupervised({...value,deadline:localDeadline},localDeadline,path);},
  openAuthorizedEvidence:async(spec,assetId,signal)=>{
   if(!isAuthorizedPdvTerminal(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,org,spec.branchId,spec.terminalId))return null;
   const [session,binding,rights,asset,connection]=await Promise.all([
    admin.from("operational_sessions").select("id,started_at,ended_at").eq("organization_id",org).eq("id",spec.sessionId).eq("camera_id",spec.cameraId).not("ended_at","is",null).abortSignal(signal).maybeSingle(),
    admin.from("pdv_legal_camera_bindings").select("zone_id").eq("organization_id",org).eq("camera_id",spec.cameraId).eq("branch_code",spec.branchId).eq("terminal_id",spec.terminalId).eq("status","draft").abortSignal(signal).maybeSingle(),
    admin.from("camera_entitlements").select("monitoring_allowed,capture_ends_at").eq("organization_id",org).eq("camera_id",spec.cameraId).abortSignal(signal).maybeSingle(),
    admin.from("storage_assets").select("event_id,bucket,storage_path,content_sha256,expires_at").eq("organization_id",org).eq("camera_id",spec.cameraId).eq("id",assetId).eq("kind","preserved_clip").eq("status","ready").is("deleted_at",null).abortSignal(signal).maybeSingle(),
    admin.from("pdv_legal_connections").select("status").eq("organization_id",org).abortSignal(signal).maybeSingle(),
   ]);
   if([session,binding,rights,asset,connection].some(r=>r.error)||!session.data||binding.data?.zone_id!==spec.zoneId||connection.data?.status!=="paused"||!rights.data?.monitoring_allowed)return null;
   if(Date.parse(session.data.started_at)!==Date.parse(spec.startedAt)||Date.parse(session.data.ended_at??"")!==Date.parse(spec.endedAt))return null;
   if(rights.data.capture_ends_at&&!(Date.parse(rights.data.capture_ends_at)>Date.now()))return null;
   const a=asset.data,clip=spec.clips.find(c=>c.assetId===assetId);
   if(!a||a.bucket!=="event-clips"||!clip||a.content_sha256!==clip.sha256||a.expires_at&&!(Date.parse(a.expires_at)>Date.now()))return null;
   const [chapter,event,zone]=await Promise.all([
    admin.from("operational_session_events").select("event_id").eq("organization_id",org).eq("session_id",spec.sessionId).eq("event_id",a.event_id).abortSignal(signal).maybeSingle(),
    admin.from("events").select("id").eq("organization_id",org).eq("camera_id",spec.cameraId).eq("id",a.event_id).is("deleted_at",null).gt("expires_at",new Date().toISOString()).abortSignal(signal).maybeSingle(),
    admin.from("camera_zones").select("camera_profile_id,polygon").eq("organization_id",org).eq("id",spec.zoneId).abortSignal(signal).maybeSingle(),
   ]);
   if(chapter.error||event.error||zone.error||!chapter.data||!event.data||!zone.data||JSON.stringify(zone.data.polygon)!==JSON.stringify(spec.zone))return null;
   const profile=await admin.from("camera_profiles").select("id").eq("organization_id",org).eq("camera_id",spec.cameraId).eq("id",zone.data.camera_profile_id).eq("is_active",true).abortSignal(signal).maybeSingle();
   if(profile.error||!profile.data||signal.aborted)return null;
   const signed=await admin.storage.from("event-clips").createSignedUrl(a.storage_path,60);
   if(signed.error||!signed.data)return null;
   const target=new URL(signed.data.signedUrl);
   if(target.origin!==base.origin||!target.pathname.startsWith("/storage/v1/object/sign/event-clips/"))return null;
   const response=await fetch(target,{signal,redirect:"error"});
   if(!response.ok||!response.body||Number(response.headers.get("content-length")??0)>100*1024*1024)throw new Error();
   return response.body as unknown as AsyncIterable<Uint8Array>;
  }});
 process.stdout.write(JSON.stringify(result)+"\n");
}
main().catch(()=>{process.stderr.write("pdv_visual_worker_unavailable\n");process.exitCode=1;});

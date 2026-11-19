import {createHash,randomUUID} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import type {AuthenticatedAgent} from '../lib/agent-auth';
import {authorizeTemporalIngestion} from './temporal-ingestion';
import type {PdvTemporalSequence} from './temporal-sequence';
/** Optional, server-owned capability. No POS credentials or client metadata authorize it. */
export async function androidTemporalConfig(admin:SupabaseClient,agent:AuthenticatedAgent,cameraId:string,env:Readonly<Record<string,string|undefined>>=process.env){
 if(!agent.androidAuthorization||!agent.androidAuthorization.cameraIds.includes(cameraId)||env.PDV_TEMPORAL_ANDROID_CAPTURE_ENABLED!=='true')return null;
 const signal=AbortSignal.timeout(5000);
 try{
  const policy=await admin.from('android_agent_project_authorizations').select('pdv_camera_id').eq('id',agent.androidAuthorization.id).eq('organization_id',agent.organizationId).eq('site_id',agent.siteId).abortSignal(signal).maybeSingle();
  if(policy.error||policy.data?.pdv_camera_id!==cameraId)return null;
  const [bindings,gate]=await Promise.all([
   admin.from('pdv_legal_camera_bindings').select('zone_id,branch_code,terminal_id').eq('organization_id',agent.organizationId).eq('camera_id',cameraId).eq('status','draft').limit(2).abortSignal(signal),
   admin.from('pdv_temporal_gates').select('enabled').eq('organization_id',agent.organizationId).abortSignal(signal).maybeSingle(),
  ]);
  if(bindings.error||bindings.data?.length!==1||gate.error||gate.data?.enabled!==true)return null;
  const b=bindings.data[0]!,now=Date.now();
  const sequence={version:1,organizationId:agent.organizationId,cameraId,sessionId:randomUUID(),zoneId:b.zone_id,branchId:b.branch_code,terminalId:b.terminal_id,startedAt:new Date(now).toISOString(),endedAt:new Date(now+1000).toISOString(),clock:{status:'unverified',offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:1000},frames:[]} as PdvTemporalSequence;
  if(!await authorizeTemporalIngestion(admin,sequence,env))return null;
  const {resolveTemporalZone}=await import('./temporal-zone');const zone=await resolveTemporalZone(admin,sequence);if(!zone)return null;
  return {version:1,mode:'pdv_temporal',organizationId:agent.organizationId,siteId:agent.siteId,cameraId,zoneId:b.zone_id,branchId:b.branch_code,terminalId:b.terminal_id,
   zonePolygon:zone.polygon,scopeRevision:createHash('sha256').update(JSON.stringify(zone.context)+b.branch_code+b.terminal_id).digest('hex'),expiresAt:new Date(now+60_000).toISOString(),
   sampleIntervalMs:250,maximumFrames:48,maximumWindowMs:12000,maximumJpegBytes:256*1024,maximumImageBytes:2500*1024,maximumRequestBytes:4*1024*1024,retentionHours:24};
 }catch{return null;}
}
/** Session/camera/site must remain owned by this authenticated installation. */
export async function authorizeAndroidTemporalSession(admin:SupabaseClient,agent:AuthenticatedAgent,cameraId:string,captureSessionId:string,startedAt:string,endedAt:string){
 if(!agent.androidAuthorization?.cameraIds.includes(cameraId)||!/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/.test(captureSessionId))return false;
 const {data,error}=await admin.from('capture_sessions').select('id,started_at,ended_at').eq('id',captureSessionId).eq('organization_id',agent.organizationId).eq('camera_id',cameraId).eq('agent_id',agent.id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 return !error&&!!data&&Date.parse(startedAt)>=Date.parse(data.started_at)-90_000&&(!data.ended_at||Date.parse(endedAt)<=Date.parse(data.ended_at)+90_000)&&Date.parse(endedAt)<=Date.now()+90_000&&Date.parse(endedAt)>Date.now()-86400_000;
}

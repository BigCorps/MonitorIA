import {createHash} from "node:crypto";

export type MultipartClip=Readonly<{
 id:string;organization_id?:string;camera_id:string;agent_id:string;zone_id:string;
 branch_code:string;terminal_id:string;sale_id:string;part_index:number;part_count:number;
 status:string;visual_submitted:boolean;local_module_id?:string|null;expires_at:string;
 content_sha256:string|null;byte_size:number|string|null;actual_duration_seconds:number|string|null;
 requested_start_at:string;requested_end_at:string;
}>;
export type MultipartPart=Readonly<{clipId:string;sha256:string;byteSize:number;partIndex:number;startMs:number;endMs:number;durationMs:number}>;
export const multipartEnabled=(org:string)=>(process.env.PDV_V4_MULTIPART_ORGANIZATIONS??"").split(",").map(x=>x.trim()).includes(org);
export function multipartManifest(rows:readonly MultipartClip[],now=Date.now()){
 const parts=[...rows].sort((a,b)=>a.part_index-b.part_index),first=parts[0];
 if(!first||parts.length<2||parts.length>8||first.part_count!==parts.length)return null;
 const start=Date.parse(first.requested_start_at),manifest:MultipartPart[]=[];
 if(!Number.isFinite(start))return null;
 for(const [i,c] of parts.entries()){
  if(c.part_index!==i||c.part_count!==parts.length||c.organization_id!==first.organization_id||c.camera_id!==first.camera_id||
   c.agent_id!==first.agent_id||c.zone_id!==first.zone_id||c.branch_code!==first.branch_code||c.terminal_id!==first.terminal_id||
   c.sale_id!==first.sale_id||c.local_module_id||c.visual_submitted||c.status!=="ready"||!(Date.parse(c.expires_at)>now)||
   !/^[a-f0-9]{64}$/.test(c.content_sha256??""))return null;
  const startMs=Date.parse(c.requested_start_at)-start,endMs=Date.parse(c.requested_end_at)-start;
  const size=Number(c.byte_size),durationMs=Math.round(Number(c.actual_duration_seconds)*1000),expected=endMs-startMs;
  if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs!==(manifest.at(-1)?.endMs??0)||
   expected<=0||expected>180000||endMs>1200000||!Number.isSafeInteger(size)||size<10000||size>100*1024*1024||
   !Number.isSafeInteger(durationMs)||durationMs<=0||durationMs>200000||durationMs/expected<.94||
   durationMs+Math.max(2000,Math.min(5000,expected*.06))<expected||durationMs>expected+Math.max(5000,expected*.1))return null;
  manifest.push({clipId:c.id,sha256:c.content_sha256!,byteSize:size,partIndex:i,startMs,endMs,durationMs});
 }
 if(new Set(manifest.map(p=>p.clipId)).size!==parts.length||new Set(manifest.map(p=>p.sha256)).size!==parts.length)return null;
 return {anchorId:first.id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+manifest.at(-1)!.endMs).toISOString(),
  manifest,manifestSha256:createHash("sha256").update(JSON.stringify({start,manifest})).digest("hex")};
}
/** The VM sends sample times against the frozen part boundaries, never
 * per-part totals. One ordered sequence must actually represent every part. */
export function multipartSamplesCover(parts:readonly MultipartPart[],samples:readonly {partIndex:number;offsetMs:number}[],limit:number){
 if(samples.length<2||samples.length>limit||!parts.length)return false;
 let previous=-1;const seen=new Set<number>();
 for(const f of samples){
  const p=parts[f.partIndex];
  if(!p||!Number.isSafeInteger(f.offsetMs)||f.offsetMs<=previous||f.offsetMs<p.startMs||
   f.offsetMs>=p.endMs||f.offsetMs>p.startMs+p.durationMs)return false;
  previous=f.offsetMs;seen.add(f.partIndex);
 }
 return seen.size===parts.length;
}

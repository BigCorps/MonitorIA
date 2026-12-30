import { createHash, randomBytes, randomUUID } from "node:crypto";

export const liteId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type LiteChannel = {channel:number; stream:0|1|2; cameraId:string};
export type LiteSettings = {id:string; agent_id:string; gateway_port:number; channels:LiteChannel[]; revision:number};
const hash = (text:string) => createHash("sha256").update(text, "ascii").digest("hex");

export function liteHost() {
  const host=process.env.MONITORIA_LITE_GATEWAY_HOST??"";
  return process.env.MONITORIA_ANDROID_LITE_ENABLED==="true" &&
    /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.monitoria\.cam$/.test(host) ? host : null;
}
export function issueLite() {
  const id=randomUUID(), secret=randomBytes(32).toString("base64url");
  return {id, key:id+"."+secret, token_sha256:hash(secret)};
}
export function liteAuthorization(header:string|null) {
  if (!header || header.length!==87 || !header.startsWith("Bearer ")) return null;
  const [id,secret]=header.slice(7).split(".");
  return liteId.test(id) && /^[A-Za-z0-9_-]{43}$/.test(secret??"") ? {p_id:id,p_hash:hash(secret)} : null;
}
function record(v:unknown):v is Record<string,unknown> {
  return !!v && typeof v==="object" && !Array.isArray(v);
}
function exact(v:Record<string,unknown>,names:string[]) {
  return Object.keys(v).length===names.length && names.every(name=>Object.hasOwn(v,name));
}
function integer(v:unknown, min=0, max=Number.MAX_SAFE_INTEGER):v is number {
  return typeof v==="number" && Number.isSafeInteger(v) && v>=min && v<=max;
}
export function litePayload(v:unknown) {
  if(!record(v)) return null;
  if(v.kind==="gateway" && exact(v,["kind","channel","cameraId"]) &&
     integer(v.channel,1,8) && typeof v.cameraId==="string" && liteId.test(v.cameraId)) {
    return {p_channel:v.channel,p_camera:v.cameraId,p_status:null};
  }
  if(v.kind!=="phone" || !exact(v,["kind","version","pssKb","status","cooling"]) || v.version!==1 || typeof v.cooling!=="boolean" ||
     !integer(v.pssKb,0,16777216) || !Array.isArray(v.status) || v.status.length>4) return null;
  const seen=new Set<number>();
  const status=[];
  for(const s of v.status) {
    if(!record(s) || !exact(s,["channel","live","bytes","retries"]) ||
       !integer(s.channel,1,8) || seen.has(s.channel) || typeof s.live!=="boolean" ||
       !integer(s.bytes) || !integer(s.retries,0,2147483647)) return null;
    seen.add(s.channel);
    status.push({channel:s.channel,live:s.live,bytes:s.bytes,retries:s.retries});
  }
  return {p_channel:null,p_camera:null,p_status:{version:1,pssKb:v.pssKb,cooling:v.cooling,status}};
}
export function liteBindings(data:FormData):LiteChannel[] {
  const channels:LiteChannel[]=[];
  for(let channel=1;channel<=8;channel++) {
    const cameraId=String(data.get("camera"+channel)??"").trim();
    if (!cameraId) continue;
    const stream=Number(data.get("stream"+channel));
    if(!liteId.test(cameraId) || (stream!==1 && stream!==2) || channels.some(c=>c.cameraId===cameraId)) return [];
    channels.push({channel,stream,cameraId});
  }
  return channels.length<=4 ? channels : [];
}

// Reconstruct the response from an allowlist. Never pass through the service-role RPC result.
export function liteReply(value:unknown,host:string,channel:number|null) {
  if(!record(value) || value.enabled!==true || !integer(value.port,21000,21999) ||
    !Array.isArray(value.channels) || !value.channels.length || value.channels.length>4) return null;
  const seen=new Set<number>();
  const channels=[];
  for (const row of value.channels) {
    if(!record(row) || !integer(row.channel,1,8) || seen.has(row.channel) ||
       (channel!==null && row.channel!==channel) || !integer(row.stream,1,2)) return null;
    seen.add(row.channel);
    channels.push({channel:row.channel,stream:row.stream});
  }
  return channel===null ? {enabled:true,host,port:value.port,channels} : {enabled:true,channels};
}

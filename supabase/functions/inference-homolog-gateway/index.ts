import Ajv2020 from "npm:ajv@8.17.1/dist/2020.js";
import addFormats from "npm:ajv-formats@3.0.1";
import schema from "./operations-telemetry.json" with { type: "json" };

const ORIGIN = "https://mmbsduknxpryupaftssf.supabase.co";
const BASE = "/inference-homolog-gateway";
const GATEWAY_SHA256 = "__GATEWAY_SHA256__";
const MAX_UPLOAD = 4_400_000;
const MAX_SAMPLE = 262_144;
const ajv = new Ajv2020({ strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);
const tables: Record<string, string[]> = {
  agents: ["GET","PATCH"], agent_cameras: ["GET"], cameras: ["GET","PATCH"], camera_entitlements: ["GET"],
  camera_profiles: ["GET"], camera_zones: ["GET"], camera_visual_entities: ["GET"], camera_staff_profiles: ["GET"],
  sites: ["GET"], retention_policies: ["GET"], discovery_runs: ["GET","PATCH"],
  agent_rtmp_setups: ["GET","PATCH"], capture_sessions: ["GET","POST","PATCH"],
  agent_installation_keys: ["GET","POST"], agent_installation_nonces: ["POST"],
  agent_installation_enrollment_grants: ["GET","PATCH"], agent_installation_recovery_grants: ["GET"],
  agent_health: ["POST"], analysis_jobs: ["GET","POST","PATCH","DELETE"],
  event_ingestions: ["GET","POST","PATCH","DELETE"], event_ingestion_frames: ["GET","POST"],
  storage_assets: ["GET","POST","DELETE"], events: ["GET"],
};
const functions = new Set([
  "inference_homolog_pair","inference_homolog_ready","inference_homolog_temporal_read","inference_hybrid_admit","inference_hybrid_claim",
  "inference_hybrid_station_scope","inference_hybrid_publish","inference_hybrid_sweep",
  "inference_homolog_reference_authority","inference_homolog_reference_reserve","inference_homolog_reference_read","inference_luna_finish",
]);
const forwardHeaders = ["accept","content-type","prefer","range","x-upsert","cache-control"];
const passthroughHeaders = ["content-type","content-range","content-profile","preference-applied"];
const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest(
  "SHA-256", new TextEncoder().encode(value))), x=>x.toString(16).padStart(2,"0")).join("");
function constantEquals(a: string, b: string) {
  if (a.length !== b.length) return false;
  let x=0;
  for (let i=0; i<a.length; i++) x|=a.charCodeAt(i)^b.charCodeAt(i);
  return x===0;
}
function reject(status: number, code: string) {
  return new Response(JSON.stringify({code}),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
}
function allows(path: string, method: string) {
  const rest = /^\/rest\/v1\/([a-z_]+)$/.exec(path);
  if (rest) return Object.hasOwn(tables,rest[1]) && tables[rest[1]].includes(method);
  const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(path);
  if (rpc) return method==="POST" && functions.has(rpc[1]);
  return ["POST","DELETE"].includes(method) &&
    /^\/storage\/v1\/object\/event-keyframes(?:\/[0-9a-zA-Z_.\/-]+)?$/.test(path) &&
    !path.split("/").some(part=>part==="."||part==="..");
}
async function forward(path: string, request: Request, data?: string) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key || Deno.env.get("SUPABASE_URL")?.replace(/\/$/,"")!==ORIGIN) return reject(503,"project_guard");
  const headers = new Headers({apikey:key,authorization:"Bearer "+key});
  for (const name of forwardHeaders) {
    const value=request.headers.get(name);
    if(value) headers.set(name,value);
  }
  const response = await fetch(ORIGIN+path, {
    method:request.method, headers, body:data ?? (request.body ? await request.arrayBuffer() : undefined),
    redirect:"error", signal:AbortSignal.timeout(12_000),
  });
  const outgoing=new Headers({"cache-control":"no-store"});
  for(const field of passthroughHeaders) {
    const value=response.headers.get(field);
    if(value) outgoing.set(field,value);
  }
  return new Response(response.body,{status:response.status,headers:outgoing});
}
Deno.serve(async (request: Request) => {
  const secret=request.headers.get("x-monitoria-pilot-gateway")??"";
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret) || !constantEquals(await hash(secret),GATEWAY_SHA256)) {
    return reject(401,"gateway_unauthorized");
  }
  const url=new URL(request.url);
  const pathname = url.pathname.replace(/^\/functions\/v1(?=\/)/, "");
  if (!pathname.startsWith(BASE+"/")) return reject(404,"gateway_path");
  const path=pathname.slice(BASE.length);
  if (Number(request.headers.get("content-length")??0)>MAX_UPLOAD) return reject(413,"payload_limit");
  try {
    if(path==="/pilot-telemetry" && request.method==="POST") {
      const authorization=request.headers.get("x-monitoria-station-authorization")??"";
      const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization)?.[1];
      if(!token) return reject(401,"station_unauthorized");
      const body=await request.text();
      if (new TextEncoder().encode(body).length>MAX_SAMPLE) return reject(413,"telemetry_limit");
      const item=JSON.parse(body);
      if(!validate(item) || new Set(item.cameras.map((s:{cameraId:string})=>s.cameraId)).size!==item.cameras.length)
        return reject(400,"telemetry_contract");
      const response=await forward("/rest/v1/rpc/inference_homolog_telemetry",request,
        JSON.stringify({p_digest:await hash(token),p_sample:item}));
      if(!response.ok) return reject(503,"telemetry_unavailable");
      const result=await response.json();
      if(!result?.accepted) return reject(result?.limited?429:403,"telemetry_refused");
      return Response.json(result,{headers:{"cache-control":"no-store"}});
    }
    if(path==="/pilot-reference-media" && request.method==="POST") {
      const raw=await request.text();
      if(raw.length>1024)return reject(413,"reference_limit");
      const body=JSON.parse(raw);
      const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      if(Object.keys(body).length!==4||!(/^[0-9a-f]{64}$/).test(body.p_digest)||!uuid.test(body.p_ingestion)||!uuid.test(body.p_asset)||!Number.isInteger(body.p_revision)||body.p_revision<1)return reject(400,"reference_contract");
      const bound=await forward("/rest/v1/rpc/inference_homolog_reference_path",request,JSON.stringify(body));
      if(!bound.ok)return reject(403,"reference_unavailable");
      const asset=await bound.json();
      if(!asset||typeof asset.path!=="string"||!asset.path.split("/").every((part:string)=>/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part))||Date.parse(asset.expiresAt)<=Date.now()||!Number.isInteger(asset.bytes)||asset.bytes>1000000)return reject(403,"reference_scope");
      const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
      if(!key||Deno.env.get("SUPABASE_URL")?.replace(/\/$/,"")!==ORIGIN)return reject(503,"project_guard");
      const media=await fetch(ORIGIN+"/storage/v1/object/authenticated/event-keyframes/"+asset.path.split("/").map(encodeURIComponent).join("/"),{headers:{apikey:key,authorization:"Bearer "+key},redirect:"error",signal:AbortSignal.timeout(12000)});
      if(!media.ok||!media.headers.get("content-type")?.startsWith("image/jpeg"))return reject(403,"reference_missing");
      const bytes=await media.arrayBuffer();
      if(bytes.byteLength!==asset.bytes)return reject(409,"reference_size");
      return new Response(bytes,{headers:{"content-type":"image/jpeg","cache-control":"private, no-store","x-reference-expires-at":asset.expiresAt}});
    }
    if(!allows(path,request.method)) return reject(404,"gateway_scope");
    return await forward(path+url.search,request);
  } catch {
    return reject(503,"gateway_unavailable");
  }
});

import {POST as androidPdvUpload} from "../app/api/agent/android/cameras/[cameraId]/pdv/sequences/route";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { authenticateAgent } from "../src/lib/agent-auth";
import { authenticateAgentCamera } from "../src/lib/agent-camera";
import { generateInstallationIdentity, signInstallationRequest } from "../src/lib/agent-installation-proof";
import { POST as cameraSession } from "../app/api/agent/cameras/[cameraId]/session/route";
import { hashAgentToken } from "../src/lib/agent-security";
const agentId="77777777-7777-4777-8777-777777777777";
const own="55555555-5555-4555-8555-555555555555";
const other="66666666-6666-4666-8666-666666666666";
const token="android_"+"x".repeat(64);
const trace:string[]=[];
function transport(db:PGlite):typeof fetch {return async (input,init)=>{
  const req=new Request(input,init);const url=new URL(req.url);assert.equal(url.hostname,"127.0.0.1","never contact a real database");
  if(url.pathname==='/rest/v1/rpc/consume_api_rate_limit_v1'){
    assert.equal(req.method,'POST');const body=await req.json();assert.ok(['pdv-temporal-ingestion','pdv-temporal-ingestion-org'].includes(body.p_scope));assert.equal(body.p_limit,6);assert.equal(body.p_window_seconds,60);
    return Response.json({allowed:true,remaining:5,resetAt:new Date(Date.now()+60000).toISOString(),retryAfterSeconds:1});
  }
  const table=url.pathname.split("/")[3];trace.push(`${req.method} ${table}`);assert.ok(["agents","agent_installation_keys","agent_installation_nonces","android_agent_project_authorizations","cameras","agent_cameras","camera_entitlements","capture_sessions"].includes(table));
  const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
  if(req.method==="POST"){
    const row=await req.json() as Record<string,unknown>;const fields=Object.keys(row);assert.ok(fields.every(k=>/^[a-z_]+$/.test(k)));
    try {const result=await db.query(`INSERT INTO public.${table} (${fields.join(",")}) VALUES (${fields.map((_,i)=>`$${i+1}`).join(",")}) RETURNING *`,Object.values(row));return req.headers.get("prefer")?.includes("return=representation")?json(req.headers.get("accept")?.includes("vnd.pgrst.object")?result.rows[0]:result.rows,201):json(null,201)}catch{return json({code:"23505"},409)}
  }
  if(req.method==="PATCH"){
    const body=await req.json() as Record<string,unknown>;const fields=Object.keys(body);assert.ok(fields.every(k=>/^[a-z_]+$/.test(k)));const args:unknown[]=Object.values(body);const where:string[]=[];
    for(const [key,value]of url.searchParams){if(key==="select")continue;assert.match(key,/^[a-z_]+$/);if(value==="is.null"){where.push(`${key} IS NULL`);continue}assert.ok(value.startsWith("eq."));args.push(value.slice(3));where.push(`${key}=$${args.length}`)}
    const result=await db.query(`UPDATE public.${table} SET ${fields.map((key,i)=>`${key}=$${i+1}`).join(",")} WHERE ${where.join(" AND ")} RETURNING *`,args);
    return req.headers.get("prefer")?.includes("return=representation")?json(req.headers.get("accept")?.includes("vnd.pgrst.object")?result.rows[0]:result.rows):json(null);
  }
  const clauses:string[]=[];const params:unknown[]=[];
  for(const [key,value] of url.searchParams){if(key==="select")continue;assert.match(key,/^[a-z_]+$/);const match=value.match(/^(eq|neq|in)\.(.*)$/);assert.ok(match);params.push(match[1]==="in"?match[2].slice(1,-1).split(","):match[2]==="true"?true:match[2]==="false"?false:match[2]);clauses.push(match[1]==="in"?`${key}=ANY($${params.length}::uuid[])`:`${key}${match[1]==="eq"?"=":"<>"}$${params.length}`)}
  const result=await db.query(`SELECT * FROM public.${table}${clauses.length?" WHERE "+clauses.join(" AND "):""}`,params).catch(e=>{trace.push(String(e.message));throw e});
  if(req.headers.get("accept")?.includes("vnd.pgrst.object"))return result.rows.length===1?json(result.rows[0]):json({code:"PGRST116",details:`The result contains ${result.rows.length} rows`},406);
  return json(result.rows);
}}
test("Android HTTP auth enforces authoritative platform, project, camera, PoP, revocation and missing-key denial",async()=>{
  const env={...process.env};const fetch=globalThis.fetch;const db=new PGlite();
  process.env.MONITORIA_AGENT_SECRET="synthetic-android-http-secret-not-for-real-use";
  process.env.NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321";process.env.SUPABASE_SERVICE_ROLE_KEY="synthetic-test-only";
  try{
    await db.exec(await readFile(new URL("../android-agent/tools/postgres-fixture.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20260828195500_repair_pairing_preserves_cameras.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261018152120_agent_v104_installation_proof.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261020193837_android_private_agent_authorization_off.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261119170100_android_sk210_code3_pairing_compat.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261119194000_android_sk210_code4_pairing_compat.sql",import.meta.url),"utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261119211500_android_local_discovery_code5_pairing.sql",import.meta.url),"utf8"));
    await db.exec("CREATE TABLE camera_entitlements(organization_id uuid,camera_id uuid,plan_code text,monitoring_allowed boolean);CREATE TABLE capture_sessions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid,camera_id uuid,agent_id uuid,started_at timestamptz,ended_at timestamptz,ended_reason text,metadata jsonb,frames_observed integer DEFAULT 0,events_created integer DEFAULT 0);");
    const identity=generateInstallationIdentity();
    await db.query("INSERT INTO agents(id,organization_id,site_id,name,status,agent_token_hash,android_private) VALUES($1,'11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','Synthetic Android','online',$2,true)",[agentId,hashAgentToken(token)]);
    await db.exec(`INSERT INTO android_agent_project_authorizations(id,organization_id,site_id,enabled,expires_at,camera_ids) VALUES('${agentId}','11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333',true,now()+interval '1 day',ARRAY['${own}']::uuid[]);`);
    await db.query("INSERT INTO agent_installation_keys(agent_id,key_id,public_key_pem,installation_platform,android_authorization_id) VALUES($1,$2,$3,'android',$1)",[agentId,identity.keyId,identity.publicKeyPem]);
    await db.query("INSERT INTO agent_cameras(agent_id,camera_id,enabled) VALUES($1,$2,true)",[agentId,own]);
    globalThis.fetch=transport(db);
    function request(path="/api/agent/android/config",signed=true){const url="https://monitoria.cam"+path;const proof=signInstallationRequest({...identity,agentId,method:"GET",pathAndQuery:path,body:Buffer.alloc(0)});return new NextRequest(url,{headers:{Authorization:`Bearer ${token}`,...(signed?{"x-monitoria-installation-proof":Buffer.from(JSON.stringify(proof)).toString("base64url")}: {})}})}
    function post(path:string,payload:unknown){const body=JSON.stringify(payload);const proof=signInstallationRequest({...identity,agentId,method:"POST",pathAndQuery:path,body:Buffer.from(body)});return new NextRequest("https://monitoria.cam"+path,{method:"POST",body,headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json","x-monitoria-installation-proof":Buffer.from(JSON.stringify(proof)).toString("base64url")}})}
    process.env.MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED="false";assert.equal(await authenticateAgent(request()),null,"OFF must deny even a valid signed key");
    process.env.MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED="true";
    assert.equal((await authenticateAgent(request()))?.androidAuthorization?.maximumCameras,1);
    const sessionPath=`/api/agent/cameras/${own}/session`;
    const healthy = globalThis.fetch;
    const attempt = () => cameraSession(post(sessionPath,{action:"start"}),{params:Promise.resolve({cameraId:own})});
    for (const failed of ["android_agent_project_authorizations", "cameras/in", "agent_cameras", "cameras/eq", "camera_entitlements"]) {
      globalThis.fetch = async (input, init) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        const [table, operator] = failed.split("/");
        if (url.pathname.endsWith("/" + table) && (!operator || url.searchParams.get("id")?.startsWith(operator + "."))) {
          return new Response("unavailable", {status: 522});
        }
        return healthy(req);
      };
      const response = await attempt();
      assert.equal(response.status, 503, failed);
      assert.equal(response.headers.get("retry-after"), "30");
    }
    globalThis.fetch = healthy;
    await db.exec("UPDATE agent_cameras SET enabled=false");
    assert.equal((await attempt()).status, 403, "a genuinely disabled link is forbidden");
    await db.exec("UPDATE agent_cameras SET enabled=true");
    assert.equal((await db.query("SELECT * FROM capture_sessions")).rows.length, 0);
    const started=await cameraSession(post(sessionPath,{action:"start",metadata:{platform:"android",version:"0.1.0-private"}}),{params:Promise.resolve({cameraId:own})});assert.equal(started.status,200,trace.join("\n"));
    const startedBody=await started.json();assert.match(startedBody.sessionId,/^[a-f0-9-]{36}$/);
    assert.equal((await db.query<{n:number}>("SELECT count(*)::int AS n FROM capture_sessions WHERE id=$1 AND agent_id=$2 AND camera_id=$3",[startedBody.sessionId,agentId,own])).rows[0].n,1,"Android must use the server-confirmed capture_session, not an invented local UUID");
    // Actual thin Android wrapper: auth precedes parse, and a signed body cannot move to a different camera URL.
    process.env.PDV_TEMPORAL_API_ENABLED='true';
    const pdvPath=`/api/agent/android/cameras/${other}/pdv/sequences`;
    assert.equal((await androidPdvUpload(new NextRequest('https://monitoria.cam'+pdvPath,{method:'POST',body:'{'}))).status,401);
    const pdvContext={captureSessionId:startedBody.sessionId,streamId:agentId,scopeRevision:'a'.repeat(64),windowIndex:0,previousSequenceId:null,monotonicStartMs:0,monotonicEndMs:250,closeReason:'quiet',captureGapReason:null,continuousFromPrevious:false,sourceTiming:{status:'reported_unverified',source:'surface_texture',frames:[own,other].map(evidenceId=>({evidenceId,sha256:'b'.repeat(64),sourcePtsNs:null}))}};
    const wrongCamera=await androidPdvUpload(post(pdvPath,{sequence:{cameraId:own},images:[{},{}],android:pdvContext}));
    assert.equal(wrongCamera.status,400,trace.join('\n'));assert.equal((await wrongCamera.json()).error,'invalid_sequence');
    const ended=await cameraSession(post(sessionPath,{action:"end",sessionId:startedBody.sessionId,endedReason:"android_paused"}),{params:Promise.resolve({cameraId:own})});assert.equal(ended.status,200);
    assert.equal((await db.query<{ended_reason:string}>("SELECT ended_reason FROM capture_sessions WHERE id=$1",[startedBody.sessionId])).rows[0].ended_reason,"android_paused");
    assert.equal(await authenticateAgent(request(undefined,false)),null,"bearer without key cannot authenticate");
    assert.equal(await authenticateAgent(request("/api/agent/config")),null,"legacy discovery is forbidden");
    assert.equal(await authenticateAgentCamera(request(`/api/agent/android/cameras/${other}/events`),other),null,"camera outside pilot cannot authenticate");
    await db.exec("UPDATE android_agent_project_authorizations SET enabled=false");assert.equal(await authenticateAgent(request()),null);
    await db.exec("UPDATE android_agent_project_authorizations SET enabled=true,camera_ids=ARRAY['66666666-6666-4666-8666-666666666666']::uuid[]");assert.equal(await authenticateAgent(request()),null,"policy misconfiguration must not cross organizations");
    await db.exec(`UPDATE android_agent_project_authorizations SET camera_ids=ARRAY['${own}']::uuid[],created_at=now()-interval '2 days',expires_at=now()-interval '1 day'`);assert.equal(await authenticateAgent(request()),null);
    await db.exec("UPDATE android_agent_project_authorizations SET expires_at=now()+interval '1 day'");
    const renewed=await authenticateAgent(request());
    assert.equal(renewed?.id,agentId,"technical renewal accepts the original signed installation");
    assert.ok(Date.parse(renewed?.androidAuthorization?.expiresAt ?? "")>Date.now());
    await db.exec("DELETE FROM agent_installation_keys");assert.equal(await authenticateAgent(request(undefined,false)),null,"deleting a key must never downgrade Android to bearer-only legacy auth");
    await assert.rejects(()=>db.exec("UPDATE agents SET android_private=false"),/android identity cannot become legacy/);
  }finally{globalThis.fetch=fetch;process.env=env;await db.close()}
});

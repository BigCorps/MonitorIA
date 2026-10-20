import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { NextRequest } from "next/server";
import { authenticateAgent } from "../src/lib/agent-auth";
import { authenticateAgentCamera } from "../src/lib/agent-camera";
import { generateInstallationIdentity, signInstallationRequest } from "../src/lib/agent-installation-proof";
import { hashAgentToken } from "../src/lib/agent-security";
const agentId="77777777-7777-4777-8777-777777777777";
const own="55555555-5555-4555-8555-555555555555";
const other="66666666-6666-4666-8666-666666666666";
const token="android_"+"x".repeat(64);
function transport(db:PGlite):typeof fetch {return async (input,init)=>{
  const req=new Request(input,init);const url=new URL(req.url);assert.equal(url.hostname,"127.0.0.1","never contact a real database");
  const table=url.pathname.split("/")[3];assert.ok(["agents","agent_installation_keys","agent_installation_nonces","android_agent_project_authorizations","cameras"].includes(table));
  const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
  if(req.method==="POST"){
    const row=await req.json() as Record<string,unknown>;const fields=Object.keys(row);assert.ok(fields.every(k=>/^[a-z_]+$/.test(k)));
    try {await db.query(`INSERT INTO public.${table} (${fields.join(",")}) VALUES (${fields.map((_,i)=>`$${i+1}`).join(",")})`,Object.values(row));return json(null,201)}catch{return json({code:"23505"},409)}
  }
  const clauses:string[]=[];const params:unknown[]=[];
  for(const [key,value] of url.searchParams){if(key==="select")continue;assert.match(key,/^[a-z_]+$/);const match=value.match(/^(eq|neq|in)\.(.*)$/);assert.ok(match);params.push(match[1]==="in"?match[2].slice(1,-1).split(","):match[2]);clauses.push(match[1]==="in"?`${key}=ANY($${params.length}::uuid[])`:`${key}${match[1]==="eq"?"=":"<>"}$${params.length}`)}
  const result=await db.query(`SELECT * FROM public.${table}${clauses.length?" WHERE "+clauses.join(" AND "):""}`,params);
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
    const identity=generateInstallationIdentity();
    await db.query("INSERT INTO agents(id,organization_id,site_id,name,status,agent_token_hash,android_private) VALUES($1,'11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','Synthetic Android','online',$2,true)",[agentId,hashAgentToken(token)]);
    await db.exec(`INSERT INTO android_agent_project_authorizations(id,organization_id,site_id,enabled,expires_at,camera_ids) VALUES('${agentId}','11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333',true,now()+interval '1 day',ARRAY['${own}']::uuid[]);`);
    await db.query("INSERT INTO agent_installation_keys(agent_id,key_id,public_key_pem,installation_platform,android_authorization_id) VALUES($1,$2,$3,'android',$1)",[agentId,identity.keyId,identity.publicKeyPem]);
    globalThis.fetch=transport(db);
    function request(path="/api/agent/android/config",signed=true){const url="https://monitoria.cam"+path;const proof=signInstallationRequest({...identity,agentId,method:"GET",pathAndQuery:path,body:Buffer.alloc(0)});return new NextRequest(url,{headers:{Authorization:`Bearer ${token}`,...(signed?{"x-monitoria-installation-proof":Buffer.from(JSON.stringify(proof)).toString("base64url")}: {})}})}
    process.env.MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED="false";assert.equal(await authenticateAgent(request()),null,"OFF must deny even a valid signed key");
    process.env.MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED="true";
    assert.equal((await authenticateAgent(request()))?.androidAuthorization?.maximumCameras,1);
    assert.equal(await authenticateAgent(request(undefined,false)),null,"bearer without key cannot authenticate");
    assert.equal(await authenticateAgent(request("/api/agent/config")),null,"legacy discovery is forbidden");
    assert.equal(await authenticateAgentCamera(request(`/api/agent/android/cameras/${other}/events`),other),null,"camera outside pilot cannot authenticate");
    await db.exec("UPDATE android_agent_project_authorizations SET enabled=false");assert.equal(await authenticateAgent(request()),null);
    await db.exec("UPDATE android_agent_project_authorizations SET enabled=true,camera_ids=ARRAY['66666666-6666-4666-8666-666666666666']::uuid[]");assert.equal(await authenticateAgent(request()),null,"policy misconfiguration must not cross organizations");
    await db.exec(`UPDATE android_agent_project_authorizations SET camera_ids=ARRAY['${own}']::uuid[],created_at=now()-interval '2 days',expires_at=now()-interval '1 day'`);assert.equal(await authenticateAgent(request()),null);
    await db.exec("UPDATE android_agent_project_authorizations SET expires_at=now()+interval '1 day';DELETE FROM agent_installation_keys");assert.equal(await authenticateAgent(request(undefined,false)),null,"deleting a key must never downgrade Android to bearer-only legacy auth");
    await assert.rejects(()=>db.exec("UPDATE agents SET android_private=false"),/android identity cannot become legacy/);
  }finally{globalThis.fetch=fetch;process.env=env;await db.close()}
});

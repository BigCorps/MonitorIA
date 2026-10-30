import test from "node:test";
import assert from "node:assert/strict";
import {loadPdvSessionEvidence,type EvidenceDependencies} from "../src/pdv-legal/session-evidence";
const org="11111111-1111-4111-8111-111111111111",session="22222222-2222-4222-8222-222222222222";
const camera="33333333-3333-4333-8333-333333333333",zone="44444444-4444-4444-8444-444444444444";
function fixture(options:{foreign?:boolean;outage?:boolean;bindingBranch?:string;profile?:boolean}={}){
  const calls:{table:string;filters:[string,unknown][]}[]=[];
  let admins=0;
  const rows:Record<string,unknown>={operational_sessions:{id:session,camera_id:camera,started_at:"2026-10-27T12:00:00Z",ended_at:"2026-10-27T12:00:02Z",status:"closed"},
    pdv_legal_camera_bindings:{camera_id:camera,branch_code:options.bindingBranch??"37766",terminal_id:"AABBCCDDEEFF",zone_id:zone,status:"draft"},
    camera_zones:{id:zone,camera_profile_id:"p",polygon:[{x:0,y:0},{x:1,y:0},{x:1,y:1}]},camera_profiles:options.profile===false?null:{id:"p"},operational_session_events:[]};
  const from=(table:string)=>{
    const log={table,filters:[] as [string,unknown][]};calls.push(log);
    const result=()=>{
      if(options.outage)throw new Error("private vendor exception");
      return {data:options.foreign&&table==="operational_sessions"?null:(table in rows?rows[table]:[]),error:null};
    };
    const query={select:()=>query,eq:(key:string,value:unknown)=>{log.filters.push([key,value]);return query;},limit:()=>query,
      maybeSingle:async()=>result(),then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>Promise.resolve().then(result).then(resolve,reject)};
    return query;
  };
  const deps={env:{PDV_LEGAL_PILOT_CONFIG_ENABLED:"true",PDV_LEGAL_PILOT_ORGANIZATION_ID:org,PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED:"true",PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED:"true",PDV_LEGAL_VERIFIED_TERMINALS_JSON:JSON.stringify([{organizationId:org,branchId:"37766",terminalIds:["AABBCCDDEEFF"]}])},
    createUserClient:async()=>({from}),createAdminClient:()=>{admins++;return {from};}} as unknown as EvidenceDependencies;
  return {deps,calls,admins:()=>admins};
}
test("gate OFF e organização diferente não acessam banco",async()=>{
  const f=fixture();f.deps.env.PDV_LEGAL_PILOT_CONFIG_ENABLED="false";
  assert.equal(await loadPdvSessionEvidence(org,session,f.deps),null);assert.equal(f.calls.length,0);
  f.deps.env.PDV_LEGAL_PILOT_CONFIG_ENABLED="true";
  assert.equal(await loadPdvSessionEvidence(camera,session,f.deps),null);assert.equal(f.calls.length,0);
});
test("sessão não autorizada por RLS nunca cria cliente privilegiado",async()=>{
  const f=fixture({foreign:true});assert.equal(await loadPdvSessionEvidence(org,session,f.deps),null);assert.equal(f.admins(),0);
});
test("exceção de rede preserva página e não expõe erro técnico",async()=>{
  const f=fixture({outage:true});assert.equal(await loadPdvSessionEvidence(org,session,f.deps),null);assert.equal(f.admins(),0);
});
test("filial errada e perfil inativo não liberam evidências",async()=>{
  for(const options of [{bindingBranch:"37651"},{profile:false}]){
    const f=fixture(options);assert.equal(await loadPdvSessionEvidence(org,session,f.deps),null);
    assert.ok(!f.calls.some(c=>c.table==="storage_assets"));
  }
});
test("leituras privilegiadas mantêm tenant e câmera; ausência de vídeo é inconclusiva",async()=>{
  const f=fixture(),result=await loadPdvSessionEvidence(org,session,f.deps);
  assert.equal(result?.coverage.reason,"clip_gap");
  for(const c of f.calls)assert.ok(c.filters.some(([k,v])=>k==="organization_id"&&v===org),c.table);
  assert.ok(f.calls.find(c=>c.table==="camera_profiles")?.filters.some(([k,v])=>k==="camera_id"&&v===camera));
});

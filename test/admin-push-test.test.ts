import test from "node:test";
import assert from "node:assert/strict";
import { runAdminPushTest } from "../src/avisos/admin-push-test";
const binding={app_id:"6857c8d2-8ed4-407c-962c-5ed295cebddd",origin:"https://vip.monitoria.cam",subscription_id:"11111111-1111-4111-8111-111111111111",external_alias:"synthetic-owner"};
function fixture(options:{enabled?:boolean;token?:string;reserve?:boolean;uncertain?:boolean;bindings?:typeof binding[];kind?:"welcome"}={}) {
 let claimed=false;const calls:{name:string;args?:Record<string,unknown>}[]=[];const sends:Record<string,unknown>[]=[];
 const db={rpc:async(name:string,args?:Record<string,unknown>)=>{calls.push({name,args});
  if(name.endsWith("claim")){if(claimed)return{data:null,error:null};claimed=true;return{data:{id:"synthetic-request",kind:options.kind,bindings:options.bindings??[binding]},error:null};}
  return{data:options.reserve!==false,error:null};}};
 const fetchProvider=(async(_url:unknown,init?:RequestInit)=>{
  if(init?.method!=="POST")return Response.json({identity:{external_id:binding.external_alias},subscriptions:[{id:binding.subscription_id,enabled:options.enabled!==false,type:"ChromePush",token:options.token??"synthetic-native-token"}]});
  sends.push(JSON.parse(String(init.body)));
  if(options.uncertain)throw Error("synthetic-timeout");
  return Response.json({id:"synthetic-provider-receipt"});
 }) as typeof fetch;
 return{input:{db,keyForApp:()=>"synthetic-key",fetchProvider},calls,sends};
}
test("one operator request sends only exact enabled native subscription and records acceptance, never delivery",async()=>{
 const f=fixture();assert.deepEqual(await runAdminPushTest(f.input),{status:"completed",targets:1});
 assert.equal(f.sends.length,1);assert.deepEqual(f.sends[0].include_subscription_ids,[binding.subscription_id]);
 assert.equal(f.sends[0].include_aliases,undefined);assert.equal(f.sends[0].included_segments,undefined);
 const results=f.calls.at(-1)?.args?.p_results as {status:string}[];assert.equal(results[0].status,"accepted");
 await runAdminPushTest(f.input);assert.equal(f.sends.length,1);
});
test("disabled or tokenless subscriptions are never sent nor reserved",async()=>{
 for(const o of [{enabled:false},{token:""}]){const f=fixture(o);assert.equal((await runAdminPushTest(f.input)).status,"no_eligible_subscriptions");assert.equal(f.sends.length,0);assert.ok(!f.calls.some(c=>c.name.endsWith("reserve")));}
});
test("revocation or daily cap rejection before reserve prevents send",async()=>{
 const f=fixture({reserve:false});assert.equal((await runAdminPushTest(f.input)).status,"not_authorized_or_limit");assert.equal(f.sends.length,0);
});
test("unknown provider acceptance is durably uncertain and never retried",async()=>{
 const f=fixture({uncertain:true});assert.equal((await runAdminPushTest(f.input)).status,"uncertain");
 assert.equal(f.sends.length,1);await runAdminPushTest(f.input);assert.equal(f.sends.length,1);
 assert.equal((f.calls.find(c=>c.name.endsWith("finish"))?.args?.p_results as {status:string}[])[0].status,"uncertain");
});
test("foreign origin and more than pilot quota never send",async()=>{
 for(const bindings of [[{...binding,origin:"https://foreign.invalid"}],Array(4).fill(binding)]){const f=fixture({bindings});await runAdminPushTest(f.input);assert.equal(f.sends.length,0);}
});
test("confirmed welcome uses only the selected device, its own copy and a stable idempotency key",async()=>{
 const f=fixture({kind:"welcome"});await runAdminPushTest(f.input);
 assert.equal((f.sends[0].headings as {pt:string}).pt,"Bem-vindo ao MonitorIA");
 assert.deepEqual(f.sends[0].include_subscription_ids,[binding.subscription_id]);
 const same=fixture({kind:"welcome"});await runAdminPushTest(same.input);
 assert.equal(f.sends[0].idempotency_key,same.sends[0].idempotency_key);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createVipPushTestHandlers } from "../src/avisos/vip-push-test";
import { pushAppForOrigin, AVISOS_DELIVERY_ENABLED } from "../src/avisos/push-config";
import { readFileSync } from "node:fs";

const vip="https://vip.monitoria.cam",standard="https://monitoria.cam";
const app=pushAppForOrigin(vip)!;
const bindingId="11111111-1111-4111-8111-111111111111";
const subscriptionId="22222222-2222-4222-8222-222222222222";
const actor={userId:"synthetic-test-user",organizationId:"synthetic-test-organization",sessionId:"synthetic-session"};
const binding={
 id:bindingId, app_id:app.appId,origin:vip,subscription_id:subscriptionId,
 external_alias:"synthetic-verified-alias",user_id:actor.userId,organization_id:actor.organizationId
};
const env={
 MONITORIA_AVISOS_TEST_PUSH_BINDING_ID:bindingId,
 ONESIGNAL_VIP_REST_API_KEY:"synthetic-secret-key",
 MONITORIA_PUSH_IDENTITY_SECRET:"synthetic-identity-secret-for-tests-only-32-character-string"
};
const post=(origin=vip,headers:Record<string,string>={})=>new Request(origin+"/api/avisos/push-test",{
 method:"POST",headers:{origin,"Content-Type":"application/json",...headers},body:"{}"
});
function fixture(input:{returnedBinding?:typeof binding|null;claim?:boolean;remoteEnabled?:boolean;wrongWebType?:boolean;customEnv?:Record<string,string>;actor?:typeof actor}={}) {
 const calls:{url:string;init?:RequestInit}[]=[];
 const value=input.returnedBinding===undefined?binding:input.returnedBinding;
 const handlers=createVipPushTestHandlers({
  env: input.customEnv??env,
  actor: async()=>input.actor??actor,
  binding:async()=>value,
  claim:async()=>input.claim!==false,
  fetchProvider:async(url,init)=>{
   calls.push({url:String(url),init});
   if(String(url).includes("/users/by/external_id/"))
    return Response.json({identity:{external_id:binding.external_alias},
      subscriptions:[{id:subscriptionId,enabled:input.remoteEnabled!==false,type:input.wrongWebType?"SMS":"ChromePush"}]});
   return Response.json({id:"99999999-9999-4999-8999-999999999999",recipients:1});
  }
 });
 return {handlers,calls};
}

test("one authenticated VIP binding only; no general notifications or cross-origin send", async()=>{
 const f=fixture();
 assert.deepEqual(await (await f.handlers.GET(new Request(vip+"/api/avisos/push-test"))).json(),{available:true});
 assert.equal(f.calls.length,0,"GET must never cause provider traffic");
 const sent=await f.handlers.POST(post());
 assert.equal(sent.status,200);
 assert.deepEqual(await sent.json(),{ok:true,accepted:true,deliveryConfirmed:false});
 assert.equal(f.calls.length,2);
 const payload=JSON.parse(String(f.calls[1].init?.body));
 assert.equal(payload.app_id,app.appId);
 assert.equal(payload.target_channel,"push");
 assert.deepEqual(payload.include_subscription_ids,[subscriptionId]);
 assert.equal(payload.included_segments,undefined);
 assert.equal(payload.include_aliases,undefined);
 assert.equal(payload.web_url,vip+"/dashboard/avisos");
 assert.match(payload.idempotency_key,/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
 assert.equal(f.calls[1].init?.headers instanceof Object,true);
 assert.equal(AVISOS_DELIVERY_ENABLED,false);
 for(const origin of [standard,"https://preview.vercel.app"]) {
  assert.equal((await f.handlers.POST(post(origin))).status,404);
 }
 assert.equal(f.calls.length,2);
});

test("forged origin and unexpected account or binding do not send a message",async()=>{
 const f=fixture({returnedBinding:{...binding,user_id:"synthetic-foreign-user"}});
 assert.equal((await f.handlers.POST(post())).status,404);
 assert.equal(f.calls.length,0);
 const normal=fixture();
 assert.equal((await normal.handlers.POST(post(vip,{origin:standard}))).status,403);
 assert.equal(normal.calls.length,0);
});

test("provider disabled or unexpected web channel cannot receive test",async()=>{
 for(const props of [{remoteEnabled:false},{wrongWebType:true}]) {
  const f=fixture(props);
  const reply=await f.handlers.POST(post());
  assert.equal(reply.status,409);
  assert.equal((await reply.json()).error,"subscription_not_active");
  assert.equal(f.calls.length,1,"never call create notification");
 }
});

test("daily atomic quota and missing allowlist block provider dispatch",async()=>{
 const exhausted=fixture({claim:false});
 assert.equal((await exhausted.handlers.POST(post())).status,429);
 assert.equal(exhausted.calls.length,0);
 const disabled=fixture({customEnv:{...env,MONITORIA_AVISOS_TEST_PUSH_BINDING_ID:""}});
 assert.equal((await disabled.handlers.POST(post())).status,404);
 assert.equal(disabled.calls.length,0);
 assert.deepEqual(await (await disabled.handlers.GET(new Request(vip+"/api/avisos/push-test"))).json(),{available:false});
});

test("same subscription same UTC day has stable idempotency key",async()=>{
 const f=fixture();
 await f.handlers.POST(post());
 await f.handlers.POST(post());
 const posts=f.calls.filter(x=>x.url.endsWith("/notifications"));
 assert.equal(posts.length,2);
 assert.equal(JSON.parse(String(posts[0].init?.body)).idempotency_key,JSON.parse(String(posts[1].init?.body)).idempotency_key);
});

test("test route has no paid dispatch and keeps the integration gated",()=>{
 const handler=readFileSync("app/api/avisos/push-test/route.ts","utf8");
 const source=readFileSync("src/avisos/vip-push-test.ts","utf8");
 const frontend=readFileSync("app/dashboard/avisos/push-panel.tsx","utf8");
 assert.match(handler,/limit:1,windowSeconds:86400/);
 assert.match(handler,/\.eq\("user_id",actor.userId\)/);
 assert.match(handler,/\.eq\("organization_id",actor.organizationId\)/);
 assert.match(handler,/\.gt\("expires_at",new Date\(\).toISOString\(\)\)/);
 assert.match(source,/assertSameOrigin\(request\)/);
 assert.match(source,/app\?\.variant!=="vip"/);
 assert.match(frontend,/Enviar notificação de teste/);
 assert.match(frontend,/setTestAvailable\(false\);/);
 assert.match(frontend,/Se você recebeu a notificação, o teste funcionou/);
 assert.doesNotMatch(source,/aviso_dispatches|aviso_outbox|reserve_assistant_interaction|credit_usage|gateway/);
});

import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {POST} from "../app/api/agent/lite/route";
import {issueLite,liteDestination,liteHost,liteRouting} from "../src/lib/android-lite";

const enabled = {MONITORIA_ANDROID_LITE_ENABLED:"true",MONITORIA_LITE_GATEWAY_HOST:"legacy-test.monitoria.cam"};
const first = issueLite(), other = issueLite(), unmapped=issueLite();
const camera=randomUUID();
const firstRoute=[first.id,"one-test.monitoria.cam",21000] as const;
const secondRoute=[other.id,"two-test.monitoria.cam",21999] as const;
const phone={kind:"phone",version:1,pssKb:30000,status:[],cooling:false};
const gateway={kind:"gateway",channel:1,cameraId:camera};
const channels=[{channel:1,stream:2}];

test("O mapa estrito é fechado por padrão, inclusive com destino legado configurado",t=>{
  const env=process.env;
  t.after(()=>{process.env=env;});
  process.env={...env,...enabled,MONITORIA_LITE_GATEWAY_ROUTES:"[]"};
  assert.ok(liteRouting());
  assert.equal(liteDestination(liteRouting(),first.id),null);
  assert.equal(liteHost(),null);
  for(const raw of [
    "", "null", "{}", "false", "[", " ".repeat(65537), JSON.stringify([firstRoute,firstRoute]),
    JSON.stringify([firstRoute,[first.id,secondRoute[1],secondRoute[2]]]),
    JSON.stringify([firstRoute,[other.id,secondRoute[1],firstRoute[2]]]),
    ...[null,[],{id:first.id},["invalid",firstRoute[1],21001], [...firstRoute,"extra"],
      ...["", "http://one-test.monitoria.cam","localhost","127.0.0.1","foreign.invalid",
        "one-test.monitoria.cam.invalid","abc.def.monitoria.cam","one-test.monitoria.cam:21000",
        ".monitoria.cam","two-test.monitoria.cam/path",["one-test.monitoria.cam"]]
        .map(host=>[other.id,host,21001]),
      ...[20999,22000,"21001",21001.5,true,null].map(port=>[other.id,firstRoute[1],port]),
    ].map(row=>JSON.stringify([firstRoute,row])),
  ]) {
    process.env.MONITORIA_LITE_GATEWAY_ROUTES=raw;
    assert.equal(liteRouting(),null);
  }
  process.env.MONITORIA_LITE_GATEWAY_ROUTES=JSON.stringify([firstRoute,secondRoute]);
  process.env.MONITORIA_ANDROID_LITE_ENABLED="false";
  assert.equal(liteRouting(),null);
});

test("A API confere o acesso uma vez por pedido, isola destinos e troca a VM sem mudar o código",async t=>{
  const env=process.env;
  t.after(()=>{process.env=env;});
  process.env={...env,...enabled,MONITORIA_LITE_GATEWAY_ROUTES:JSON.stringify([firstRoute,secondRoute]),
    NEXT_PUBLIC_SUPABASE_URL:"https://db.invalid",SUPABASE_SERVICE_ROLE_KEY:"offline"};
  const calls: {p_id:string;p_hash:string;p_channel:number|null;p_camera:string|null}[]=[];
  let wrongPort=false;
  t.mock.method(globalThis,"fetch",async (url: URL|string,init:RequestInit)=>{
    assert.equal(String(url),"https://db.invalid/rest/v1/rpc/android_lite_lease");
    assert.equal(init.method,"POST");
    const body=JSON.parse(String(init.body));
    calls.push(body);
    const matching=body.p_id===first.id?first:other;
    if(body.p_id!==matching.id || body.p_hash!==matching.token_sha256)
      return Response.json(null);
    return Response.json({enabled:true,channels,port:wrongPort?21010:
      matching===first?firstRoute[2]:secondRoute[2],host:"untrusted.invalid"});
  });
  async function attempt(key:string,payload:unknown,status:number,expected:unknown={enabled:false}){
    const body=JSON.stringify(payload);
    const result=await POST(new Request("https://api.invalid/api/agent/lite?host=invalid",{
      method:"POST",headers:{"content-type":"application/json","content-length":String(Buffer.byteLength(body)),
      authorization:"Bearer "+key,"x-forwarded-host":"invalid"},body}));
    assert.equal(result.status,status);
    assert.equal(result.headers.get("cache-control"),"private, no-store");
    assert.deepEqual(await result.json(),expected);
  }
  const plan=(host:string,port:number)=>({enabled:true,channels,host,port});
  await attempt(unmapped.key,phone,403);
  await attempt(unmapped.key,gateway,403);
  await attempt(first.key,{...phone,host:secondRoute[1]},400);
  await attempt(first.key,{...gateway,port:secondRoute[2]},400);
  assert.equal(calls.length,0);
  await attempt(first.id+"."+other.key.split(".")[1],phone,403);
  await attempt(first.key,phone,200,plan(firstRoute[1],firstRoute[2]));
  await attempt(other.key,phone,200,plan(secondRoute[1],secondRoute[2]));
  await attempt(first.key,gateway,200,{enabled:true,channels});
  assert.equal(calls.length,4);
  assert.equal(calls[3].p_camera,camera);
  assert.equal(calls[3].p_channel,1);
  assert.equal(calls[3].p_id,first.id);
  wrongPort=true;
  await attempt(first.key,phone,403);
  await attempt(first.key,gateway,403);
  wrongPort=false;
  process.env.MONITORIA_LITE_GATEWAY_ROUTES=JSON.stringify([[first.id,"new-test.monitoria.cam",firstRoute[2]],secondRoute]);
  await attempt(first.key,phone,200,plan("new-test.monitoria.cam",firstRoute[2]));
  await attempt(other.key,phone,200,plan(secondRoute[1],secondRoute[2]));
  delete process.env.MONITORIA_LITE_GATEWAY_ROUTES;
  await attempt(first.key,phone,200,plan(enabled.MONITORIA_LITE_GATEWAY_HOST,firstRoute[2]));
  assert.equal(calls.length,9);
});

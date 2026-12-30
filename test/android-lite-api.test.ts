import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash,randomUUID} from "node:crypto";
import {issueLite,liteAuthorization,liteBindings,liteHost,litePayload,liteReply} from "../src/lib/android-lite";

test("Credencial Lite tem domínio separado, sem trafegar o segredo ao banco",()=>{
 const first=issueLite(), next=issueLite();
 assert.notEqual(first.key,next.key);
 assert.equal(first.key.length,80);
 assert.deepEqual(liteAuthorization("Bearer "+first.key),{
   p_id:first.id,p_hash:createHash("sha256").update(first.key.split(".")[1]).digest("hex")});
 assert.equal(liteAuthorization("Bearer "+next.key)?.p_hash,next.token_sha256);
 for(const invalid of [null,"","Bearer "+first.key+" ","Bearer mta_"+first.key,"Bearer "+first.key.slice(1),
                      "Basic "+first.key,"Bearer "+first.key.replace(".","/")]) assert.equal(liteAuthorization(invalid),null);
});

test("Somente telemetria limitada e canal autorizado. Sem imagens ou endereços da rede",()=>{
 const body={kind:"phone",version:1,pssKb:30500,cooling:false,status:[{channel:5,live:true,retries:2,bytes:70000}]};
 const verified=litePayload(body);
 assert.equal(verified?.p_status?.status[0].channel,5);
 const cameraId=randomUUID();
 const vm={kind:"gateway",cameraId,channel:5};
 assert.deepEqual(litePayload(vm),{p_channel:5,p_camera:cameraId,p_status:null});
 for(const bad of [null,{},[],{...vm,channel:9},{...vm,cameraId:""},{...vm,endpoint:"bad"},
   {...body,version:2},{...body,password:"bad"},{...body,pssKb:-1},{...body,cooling:"yes"},
   {...body,status:[...body.status,...body.status]},{...body,status:[{...body.status[0],image:"bad"}]},
   {...body,status:[{...body.status[0],live:0}]},{...body,status:[{...body.status[0],retries:-1}]}]) {
   assert.equal(litePayload(bad),null);
 }
 const host="lite.monitoria.cam";
 const r={enabled:true,port:21555,untrusted:"bad",channels:[{channel:5,stream:2,cameraId}]};
 assert.deepEqual(liteReply(r,host,5),{enabled:true,channels:[{channel:5,stream:2}]});
 assert.deepEqual(liteReply(r,host,null),{enabled:true,port:21555,host,channels:[{channel:5,stream:2}]});
 assert.equal(liteReply(r,host,4),null);
 for(const bad of [null,{...r,enabled:false},{...r,port:554},{...r,channels:[]},{...r,channels:[{channel:5,stream:0}]}])
   assert.equal(liteReply(bad,host,null),null);
});

test("Piloto desativado por padrão, destino reservado à MonitorIA e sem redirecionamento arbitrário",()=>{
 const orig=process.env;
 try{
  process.env={...orig,MONITORIA_ANDROID_LITE_ENABLED:"",MONITORIA_LITE_GATEWAY_HOST:"lite.monitoria.cam"};
  assert.equal(liteHost(),null);
  process.env.MONITORIA_ANDROID_LITE_ENABLED="true";
  assert.equal(liteHost(),"lite.monitoria.cam");
  for(const host of ["","localhost","127.0.0.1","https://lite.monitoria.cam","other.com","lite.monitoria.cam.invalid"]){
   process.env.MONITORIA_LITE_GATEWAY_HOST=host;assert.equal(liteHost(),null);
  }
 } finally {process.env=orig;}
});

test("Vínculos exigem câmeras distintas e no máximo quatro canais",()=>{
 const f=new FormData(),id=randomUUID();
 f.set("camera5",id);f.set("stream5","2");
 assert.deepEqual(liteBindings(f),[{cameraId:id,channel:5,stream:2}]);
 f.set("camera1",id);f.set("stream1","1");
 assert.deepEqual(liteBindings(f),[]);
 for(let n=1;n<=4;n++){ f.set("camera"+n,randomUUID()); f.set("stream"+n,"1"); }
 assert.deepEqual(liteBindings(f),[]);
 f.delete("camera5");
 assert.equal(liteBindings(f).length,4);
});

import test from "node:test";
import assert from "node:assert/strict";
import { nativeRecoveryConfig, publicConfigBody, recoverNativeSubscription, nativePushFailure } from "../src/avisos/native-recovery";
import { pushAppForOrigin } from "../src/avisos/push-config";
const origin="https://vip.monitoria.cam";
const key=Buffer.from([4,...Array(64).fill(1)]).toString("base64url");
const config={origin,appId:pushAppForOrigin(origin)!.appId,vapidPublicKey:key};
test("public VAPID configuration must match exact app and origin; JSONP is parsed without execution",()=>{
 const body={success:true,app_id:config.appId,config:{origin,vapid_public_key:key}};
 assert.deepEqual(nativeRecoveryConfig(publicConfigBody("monitoriaNativeRecovery("+JSON.stringify(body)+");"),origin),config);
 assert.deepEqual(nativeRecoveryConfig(publicConfigBody("/**/monitoriaNativeRecovery("+JSON.stringify(body)+")"),origin),config);
 assert.throws(()=>publicConfigBody("/**/foreignCallback("+JSON.stringify(body)+")"));
 assert.throws(()=>publicConfigBody("/**/monitoriaNativeRecovery("+JSON.stringify(body)+");globalThis.steal()"));
 assert.throws(()=>nativeRecoveryConfig(body,"https://monitoria.cam"));
 assert.throws(()=>publicConfigBody("globalThis.steal();"));
 assert.throws(()=>nativeRecoveryConfig({...body,app_id:"foreign"},origin));
});
function worker(options:{existing?:boolean;scope?:string;error?:string}={}){
 let subscribes=0,reads=0;
 const registration={scope:options.scope??origin+"/onesignal/",active:{state:"activated",scriptURL:origin+"/onesignal/OneSignalSDKWorker.js"},pushManager:{
  getSubscription:async()=>{reads++;return options.existing?{endpoint:"synthetic"}:null;},
  subscribe:async(input:PushSubscriptionOptionsInit)=>{subscribes++;assert.equal(input.userVisibleOnly,true);assert.equal(new Uint8Array(input.applicationServerKey as ArrayBuffer)[0],4);if(options.error)throw {name:options.error};return {endpoint:"synthetic"};}
 }};
 return {api:{getRegistration:async()=>registration} as unknown as Pick<ServiceWorkerContainer,"getRegistration">,subscribes:()=>subscribes,reads:()=>reads};
}
test("native repair creates only a missing scoped subscription and preserves healthy and root workers",async()=>{
 const missing=worker();assert.equal(await recoverNativeSubscription(missing.api,origin,config),"created");assert.equal(missing.subscribes(),1);
 const healthy=worker({existing:true});assert.equal(await recoverNativeSubscription(healthy.api,origin,config),"existing");assert.equal(healthy.subscribes(),0);
 const root=worker({scope:origin+"/"});await assert.rejects(()=>recoverNativeSubscription(root.api,origin,config),/worker_not_ready/);assert.equal(root.reads(),0);assert.equal(root.subscribes(),0);
});
test("browser push-service, permission and key failures remain explicit pending states",async()=>{
 for(const [name,category] of [["AbortError","service_unavailable"],["NotAllowedError","permission_blocked"],["InvalidAccessError","configuration_invalid"]]){
  const w=worker({error:name});await assert.rejects(()=>recoverNativeSubscription(w.api,origin,config),new RegExp(category));assert.equal(w.subscribes(),1);
 }
});
test("native failures preserve exact bounded cause without leaking DOM messages or endpoints",()=>{
 for(const [name,message,reason] of [
  ["AbortError","Registration failed - push service error","service_error"],
  ["AbortError","Registration failed - push service not available","service_not_available"],
  ["AbortError","Registration failed - registration limit has been reached","registration_limit"],
  ["NetworkError","private URL https://synthetic.invalid/secret","network_error"],
 ]) {
  const failure=nativePushFailure({name,message});assert.equal(failure.nativeErrorName,name);assert.equal(failure.nativeReason,reason);
  assert.ok(!JSON.stringify(failure).includes(message));assert.ok(!failure.message.includes("synthetic.invalid"));
 }
});

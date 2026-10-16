import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {nativePushWorkerHealth} from "../src/avisos/push-browser";

test("Passkey sign-in waits for SSR session before full navigation to MFA",()=>{
 const login=readFileSync("app/login/auth-buttons.tsx","utf8");
 assert.match(login,/await supabase\.auth\.signInWithPasskey\(\)/);
 assert.match(login,/await supabase\.auth\.getSession\(\)/);
 assert.match(login,/if \(!sessionData\.session\)/);
 assert.match(login,/window\.location\.assign\(next\)/);
 assert.doesNotMatch(login,/router\.replace\(next\)/);
});
test("TOTP must return AAL2 before navigating, no MFA bypass",()=>{
 const mfa=readFileSync("app/auth/mfa/mfa-challenge.tsx","utf8");
 assert.match(mfa,/challengeAndVerify/);
 assert.match(mfa,/getAuthenticatorAssuranceLevel/);
 assert.match(mfa,/assurance\.data\.currentLevel !== "aal2"/);
 assert.match(mfa,/mfa_session_pending/);
 assert.match(mfa,/window\.location\.replace\(next\)/);
 assert.doesNotMatch(mfa,/router\.replace\(next\)/);
 assert.match(mfa,/await enterWithVerifiedMfa\(\)/);
});
test("Scoped worker health only inspects OneSignal scope and not root PWA",async()=>{
 const origin="https://vip.monitoria.cam";
 const requests:string[]=[];
 const make=(active:boolean,correct=true)=>{
  const worker={
   getRegistration:async(scope:string)=>{
    requests.push(scope);
    return {scope,active:active?{
     state:"activated",scriptURL:origin+(correct?"/onesignal/OneSignalSDKWorker.js":"/old-worker.js"),
    }:null,pushManager:{permissionState:async()=> "granted"}};
   },
  } as unknown as Pick<ServiceWorkerContainer,"getRegistration">;
  return worker;
 };
 const valid=await nativePushWorkerHealth(make(true),origin);
 assert.deepEqual(valid,{workerActive:true,workerScriptMatch:true,nativePermission:"granted"});
 const bad=await nativePushWorkerHealth(make(true,false),origin);
 assert.equal(bad.workerScriptMatch,false);
 const installing=await nativePushWorkerHealth(make(false),origin);
 assert.equal(installing.workerActive,false);
 assert.deepEqual(requests,[origin+"/onesignal/",origin+"/onesignal/",origin+"/onesignal/"]);
});
test("Push diagnostics expose only coarse booleans, never tokens or endpoints",()=>{
 const route=readFileSync("app/api/avisos/push-native-diagnostic/route.ts","utf8");
 const browser=readFileSync("src/avisos/push-browser.ts","utf8");
 assert.match(route,/workerScriptMatch:z\.boolean\(\)\.optional\(\)/);
 assert.match(route,/nativePermission:z\.enum/);
 assert.match(browser,/new URL\(active\.scriptURL\)\.pathname===PUSH_WORKER_PATH/);
 assert.doesNotMatch(route,/console\.log\(request/);
 assert.doesNotMatch(browser,/sdkToken:\s*sdk/);
});

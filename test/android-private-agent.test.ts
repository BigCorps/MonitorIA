import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import test from "node:test";
import { ANDROID_AGENT_VERSION, androidPathAllowed, androidPilotEnabled, validAndroidAuthorization } from "../src/lib/android-agent-policy";
import { verifyAndroidPairProof } from "../src/lib/android-agent-pair-proof";
import { installationKeyId, canonicalInstallationMessage } from "../src/lib/agent-installation-proof";
const camera="22222222-2222-4222-8222-222222222222";
const policy={enabled:true,expires_at:"2030-01-01T00:00:00Z",maximum_cameras:1,camera_ids:[camera]};
test("Android is default OFF and never uses desktop rollout",()=>{assert.equal(ANDROID_AGENT_VERSION,"0.2.10-private");assert.equal(androidPilotEnabled(""),false);assert.equal(androidPilotEnabled("TRUE"),false);assert.equal(androidPilotEnabled("true"),true);});
test("private project expiry, camera cap and second physical gate fail closed",()=>{
  const now=1700000000000;assert.equal(validAndroidAuthorization(policy,now),true);
  for(const patch of [{enabled:false},{expires_at:"invalid"},{expires_at:"2000-01-01"},{maximum_cameras:3},{maximum_cameras:2},{camera_ids:[]},{camera_ids:[camera,camera]},{camera_ids:["*"]}])assert.equal(validAndroidAuthorization({...policy,...patch},now),false,JSON.stringify(patch));
  assert.equal(validAndroidAuthorization({...policy,maximum_cameras:2,second_camera_validated_at:"2026-10-20T00:00:00Z"},now),true);
});
test("Android cannot reach legacy discovery, enrollment, recovery or arbitrary cameras route",()=>{
  assert.equal(androidPathAllowed("/api/agent/android/config"),true);
  assert.equal(androidPathAllowed(`/api/agent/cameras/${camera}/session`),true);
  assert.equal(androidPathAllowed(`/api/agent/cameras/${camera}/status`),true);
  assert.equal(androidPathAllowed(`/api/agent/android/cameras/${camera}/events`),true);
  for(const path of ["/api/agent/config","/api/agent/discovery","/api/agent/installation/enroll","/api/agent/installation/recover",`/api/agent/cameras/${camera}/events`,`/api/agent/v2/cameras/${camera}/events`])assert.equal(androidPathAllowed(path),false);
});
test("RFC8032 Node fixture is verified by Android and retains UTF8/raw query contract",async()=>{
  const v=JSON.parse(await readFile(new URL("../android-agent/app/src/test/resources/node-pop-v1.json",import.meta.url),"utf8"));
  const key=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.from(v.seedHex,"hex")]),format:"der",type:"pkcs8"});
  assert.equal(createPublicKey(key).export({format:"der",type:"spki"}).toString("hex"),v.publicDerHex);
  assert.equal(canonicalInstallationMessage({...v,pathAndQuery:v.target}).toString(),v.canonical);
  assert.equal(sign(null,Buffer.from(v.canonical),key).toString("base64url"),v.signature);
  assert.equal(verify(null,Buffer.from(v.canonical),createPublicKey(key),Buffer.from(v.signature,"base64url")),true);
});
test("Android pairing proves possession, bearer and code without Windows impersonation",async()=>{
  const v=JSON.parse(await readFile(new URL("../android-agent/app/src/test/resources/node-pop-v1.json",import.meta.url),"utf8"));
  const privateKey=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.from(v.seedHex,"hex")]),format:"der",type:"pkcs8"});
  const pub=createPublicKey(privateKey).export({format:"pem",type:"spki"}).toString();
  const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
  const input={code:"MTR-ABCD-EFGH-JKLM",agentToken:"android_"+"a".repeat(64),publicKeyPem:pub,timestampMs:1700000000000,nonce:"b".repeat(32),signature:""};
  const keyId=installationKeyId(pub);const message=`MONITORIA-ANDROID-PAIR-V1\n${hash("MTRABCDEFGHJKLM")}\n${keyId}\n${hash(input.agentToken)}\n${input.timestampMs}\n${input.nonce}\n`;
  input.signature=sign(null,Buffer.from(message),privateKey).toString("base64url");
  assert.equal(verifyAndroidPairProof(input,input.timestampMs),keyId);
  assert.equal(verifyAndroidPairProof(input,input.timestampMs+90001),null);
  for(const patch of [{agentToken:"android_"+"c".repeat(64)},{code:"MTR-AAAA-BBBB-CCCC"},{nonce:"c".repeat(32)},{signature:"d".repeat(86)}])assert.equal(verifyAndroidPairProof({...input,...patch},input.timestampMs),null);
});

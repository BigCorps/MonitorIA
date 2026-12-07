import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { canonicalPdvOrigin, enrollPdvForPairedInstallation } from "../agent/src/v104/pdv-enrollment";
import { setInstallationSigner } from "../agent/src/v104/signer-state";

const scope={connectorId:"11111111-1111-4111-8111-111111111111",
  organizationId:"22222222-2222-4222-8222-222222222222",siteId:"33333333-3333-4333-8333-333333333333"};
const credential="mtp_"+"a".repeat(43);
test("canonical PDV origin accepts only first-party HTTPS",()=>{
  assert.equal(canonicalPdvOrigin("https://monitoria.cam"),"https://www.monitoria.cam");
  assert.equal(canonicalPdvOrigin("https://vip.monitoria.cam"),"https://vip.monitoria.cam");
  for(const url of ["http://monitoria.cam","https://other.monitoria.cam","https://monitoria.cam@evil.example","https://monitoria.cam/api"]){
    assert.throws(()=>canonicalPdvOrigin(url));
  }
});
test("paired proof is used for enrollment, only PDV identity is delivered",async()=>{
  const {privateKey}=generateKeyPairSync("ed25519");
  setInstallationSigner({agentId:scope.connectorId,keyId:"a".repeat(64),privateKeyPem:privateKey.export({type:"pkcs8",format:"pem"}).toString()});
  try{
    let delivered:unknown;
    const input={baseUrl:"https://monitoria.cam",agentToken:"camera-test",site:{organizationId:scope.organizationId,siteId:scope.siteId},
      deliverToService:async(r:unknown)=>{delivered=r;}};
    const fake:typeof fetch=async(url,init)=>{
      assert.equal(url,"https://www.monitoria.cam/api/agent/pdv-module");
      const headers=new Headers(init?.headers);
      assert.equal(headers.get("authorization"),"Bearer camera-test");
      assert.ok(headers.get("x-monitoria-installation-proof"));
      assert.equal(init?.redirect,"error");
      assert.equal(init?.body,'{"action":"enroll"}');
      return Response.json({scope,credential});
    };
    const r=await enrollPdvForPairedInstallation(input,fake);
    assert.deepEqual(delivered,{scope,credential});
    assert.deepEqual(r,{connectorId:scope.connectorId,state:"waiting_configuration"});
    delivered=undefined;
    await assert.rejects(enrollPdvForPairedInstallation(input,async()=>Response.json({scope:{...scope,siteId:scope.connectorId},credential})));
    assert.equal(delivered,undefined);
  }finally{setInstallationSigner(null);}
});

test("automatic enrollment accepts server-derived site only for exact signed installation",async()=>{
  const {privateKey}=generateKeyPairSync("ed25519");
  setInstallationSigner({agentId:scope.connectorId,keyId:"a".repeat(64),privateKeyPem:privateKey.export({type:"pkcs8",format:"pem"}).toString()});
  try{
    let delivered=0;
    const input={baseUrl:"https://monitoria.cam",agentToken:"camera-test",expectedAgentId:scope.connectorId,
      deliverToService:async()=>{delivered++;}};
    await assert.rejects(enrollPdvForPairedInstallation(input,async()=>Response.json({scope,credential,agentId:scope.siteId})));
    assert.equal(delivered,0);
    await enrollPdvForPairedInstallation(input,async()=>Response.json({scope,credential,agentId:scope.connectorId}));
    assert.equal(delivered,1);
  }finally{setInstallationSigner(null);}
});

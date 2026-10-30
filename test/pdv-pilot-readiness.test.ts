import test from "node:test";
import assert from "node:assert/strict";
import {assessPdvPilotReadiness} from "../src/pdv-legal/pilot-readiness";
const configured = {schemaAvailable:true,privateEvidence:true,backendEnabled:true,organizationEnabled:true,authorizedCameras:1,providerConfigured:true,lastAcceptedAt:null};
test("configured diagnostic pilot never claims signed package, provider verification or automatic reconciliation",()=>{
 const result=assessPdvPilotReadiness(configured);
 assert.equal(result.readyForControlledCapture,true);assert.equal(result.automaticReconciliationReady,false);
 assert.equal(result.signedPackageVerified,false);assert.equal(result.providerConnectionVerified,false);
});
test("missing schema, public evidence, revoked gate or absent camera blocks controlled readiness",()=>{
 for(const field of ["schemaAvailable","privateEvidence","backendEnabled","organizationEnabled","providerConfigured"] as const)assert.equal(assessPdvPilotReadiness({...configured,[field]:false}).readyForControlledCapture,false);
 for(const authorizedCameras of [0,-1,NaN,Infinity])assert.equal(assessPdvPilotReadiness({...configured,authorizedCameras}).readyForControlledCapture,false);
 assert.equal(assessPdvPilotReadiness({...configured,lastAcceptedAt:"invalid"}).lastAcceptedAt,null);
});

import test from "node:test";import assert from "node:assert/strict";
import {loadIntegrationCaptureZones} from "../src/pdv-legal/integration-capture-zones";
import type {IntegrationCaptureAssignment} from "../src/pdv-legal/integration-assignment";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const assignment:IntegrationCaptureAssignment={contractVersion:1,integrationId:id(8),organizationId:id(1),cameraId:id(2),zoneId:id(3),branchId:"37766",terminalId:"8CFE728B0857",enabled:true,validFrom:new Date().toISOString(),expiresAt:new Date(Date.now()+300000).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:id(8),maxGapMs:500};
test("capture geometry is OFF unless its assignment is authorized for this organization",async()=>{
 let reads=0;const admin={from(){reads++;throw new Error();}} as never;
 assert.deepEqual(await loadIntegrationCaptureZones(admin,id(1),{[id(2)]:assignment},{}),{});
 assert.deepEqual(await loadIntegrationCaptureZones(admin,id(9),{[id(2)]:assignment},{PDV_TEMPORAL_API_ENABLED:"true",PDV_LEGAL_PILOT_ORGANIZATION_ID:id(9)}),{});assert.equal(reads,0);
});
test("only the assigned camera active profile receives validated current polygon",async()=>{
 const filters:{table:string;values:Record<string,unknown>}[]=[];
 const polygon=[{x:0,y:0},{x:1,y:0},{x:0,y:1}];
 const admin={from(table:string){const values:Record<string,unknown>={};filters.push({table,values});const q={select(){return q;},eq(k:string,v:unknown){values[k]=v;return q;},abortSignal(){return q;},async maybeSingle(){return {error:null,data:table==="camera_zones"?{camera_profile_id:id(4),polygon}:{id:id(4)}};}};return q;}};
 const result=await loadIntegrationCaptureZones(admin as never,id(1),{[id(2)]:assignment},{PDV_TEMPORAL_API_ENABLED:"true",PDV_LEGAL_PILOT_ORGANIZATION_ID:id(1)});
 assert.deepEqual(result,{[id(2)]:{version:1,zoneId:id(3),profileId:id(4),polygon}});assert.equal(filters[1]!.values.camera_id,id(2));assert.equal(filters[1]!.values.organization_id,id(1));assert.equal(filters[1]!.values.is_active,true);
});

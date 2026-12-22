import test from "node:test";import assert from "node:assert/strict";
import {legacyJpegHints,loadIntegrationCaptureZones,loadIntegrationCaptureSlots} from "../src/pdv-legal/integration-capture-zones";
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

test("multi-zone payload carries two distinct zone capabilities without changing the singleton contract",async()=>{
 const otherId=id(5),otherTerminal="FC77706E2048";
 const other={...assignment,zoneId:otherId,terminalId:otherTerminal};
 const polygon=[{x:0,y:0},{x:1,y:0},{x:0,y:1}];
 const admin={from(table:string){const q={select(){return q;},eq(){return q;},abortSignal(){return q;},async maybeSingle(){return {error:null,data:table==="camera_zones"?{camera_profile_id:id(4),polygon}:{id:id(4)}};}};return q;}};
 const slots=await loadIntegrationCaptureSlots(admin as never,id(1),{[id(2)]:[assignment,other]},{
  PDV_TEMPORAL_API_ENABLED:"true",PDV_LEGAL_PILOT_ORGANIZATION_ID:id(1)
 });
 assert.deepEqual(slots[id(2)]?.map(s=>s.assignment.zoneId),[id(3),otherId]);
 assert.deepEqual(slots[id(2)]?.map(s=>s.assignment.terminalId),["8CFE728B0857",otherTerminal]);
 assert.equal(slots[id(2)]?.length,2);
});

test("5C: Linux capture-only terminal keeps MP4 grant, omits unusable JPEG hint",()=>{
 const grants={[id(2)]:[assignment]};
 const verified=JSON.stringify([{organizationId:id(1),branchId:assignment.branchId,terminalIds:[assignment.terminalId]}]);
 assert.deepEqual(legacyJpegHints("linux",id(1),grants,"[]"),{});
 assert.deepEqual(legacyJpegHints("linux",id(1),grants,verified),grants);
 assert.deepEqual(legacyJpegHints("linux",id(1),grants,verified.replace(id(1),id(7))),{});
 assert.equal(legacyJpegHints("win32",id(1),grants,"[]"),grants);
 assert.equal(legacyJpegHints("android",id(1),grants,"[]"),grants);
 const multi={[id(2)]:[assignment,{...assignment,zoneId:id(9),terminalId:"FC77706E2048"}]};
 assert.deepEqual(legacyJpegHints("linux",id(1),multi,verified),multi);
 assert.equal(grants[id(2)]?.length,1);
});

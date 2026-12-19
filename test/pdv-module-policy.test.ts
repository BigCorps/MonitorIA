import assert from "node:assert/strict";
import test from "node:test";
import {pdvModulePolicy,pdvPolicyScopes} from "../src/pdv-legal/module-policy";
import {continuousCountingEnabled} from "../src/pdv-legal/continuous-counting-profile";
import {adaptiveVideoSamplingEnabled} from "../src/pdv-legal/adaptive-video-profile";
import {pdvGeometryForScope} from "../src/pdv-legal/media-geometry";
import {receiptRecoveryScope} from "../src/pdv-legal/receipt-processing-state";
import {selectAttendedBounds} from "../src/pdv-legal/attended-context";

const id=(n:number)=>"20000000-0000-4000-8000-"+String(n).padStart(12,"0");
const from="2026-12-19T15:00:00Z",startedAt="2026-12-19T17:00:00Z";
const scope=(n:number)=>({organizationId:id(90),cameraId:id(n+10),profileId:id(n+20),zoneId:id(n+30),sessionId:id(n+40),terminalId:"2",branchId:"1",startedAt,endedAt:"2026-12-19T17:01:00Z",localReceipt:{moduleId:id(n),saleId:"123",provider:"syndata" as const}});
const a=scope(1),b=scope(2);
const config=(s:ReturnType<typeof scope>)=>({version:1,enabled:true,moduleId:s.localReceipt.moduleId,cameraId:s.cameraId,effectiveFrom:from});
const p=(s:ReturnType<typeof scope>)=>({...config(s),pdvCountingProfile:{...config(s),mode:"continuous_passage_v1"},pdvAdaptiveVideoSampling:config(s),pdvMediaGeometry:{...config(s),sourceAspect:1,displayAspect:1.5},pdvLegacyMultipartHistoricalSales:["123"],pdvAttendedContexts:[{version:1,profileId:s.profileId,cameraId:s.cameraId,moduleId:s.localReceipt.moduleId,terminalId:s.terminalId,zoneId:s.zoneId,effectiveFrom:from,bounds:{left:.1,top:.1,right:.5,bottom:.5}}]});
const legacy=p(a),explicit=p(b);
const env={MONITORIA_AGENT_PDV_PILOT_ENABLED:"true",PDV_SALE_CLIPS_ENABLED:"true",PDV_TEMPORAL_API_ENABLED:"true"};

test("legacy profile remains byte-for-byte, explicit module uses only its own policy",()=>{
 const second={...explicit,pdvLegacyMultipartHistoricalSales:[],pdvMediaGeometry:{...explicit.pdvMediaGeometry,displayAspect:1.25}};
 const m={...legacy,pdvModuleProfiles:{[b.localReceipt.moduleId]:second}};
 assert.equal(pdvModulePolicy(m,a.localReceipt.moduleId,a.cameraId),m);
 assert.equal(pdvModulePolicy(m,b.localReceipt.moduleId,b.cameraId),second);
 assert.deepEqual(pdvModulePolicy(m,b.localReceipt.moduleId,b.cameraId)?.pdvLegacyMultipartHistoricalSales,[]);
 assert.equal(continuousCountingEnabled(m,a),true);assert.equal(continuousCountingEnabled(m,b),true);
 assert.equal(adaptiveVideoSamplingEnabled(m,a),true);assert.equal(adaptiveVideoSamplingEnabled(m,b),true);
 assert.deepEqual(pdvGeometryForScope(m,a),{sourceAspect:1,displayAspect:1.5});
 assert.deepEqual(pdvGeometryForScope(m,b),{sourceAspect:1,displayAspect:1.25});
 assert.deepEqual(pdvPolicyScopes(m,"pdvMediaGeometry"),[{moduleId:a.localReceipt.moduleId,cameraId:a.cameraId},{moduleId:b.localReceipt.moduleId,cameraId:b.cameraId}]);
 assert.deepEqual(receiptRecoveryScope(pdvModulePolicy(m,b.localReceipt.moduleId,b.cameraId),env),{moduleId:b.localReceipt.moduleId,cameraId:b.cameraId,from:new Date(from).toISOString()});
 assert.deepEqual(selectAttendedBounds(m,b),explicit.pdvAttendedContexts[0]!.bounds);
 assert.equal(selectAttendedBounds(m,{...b,zoneId:a.zoneId}),null);
 const mixed={...b,cameraId:a.cameraId};assert.equal(continuousCountingEnabled(m,mixed),false);assert.equal(pdvGeometryForScope(m,mixed),undefined);
});

test("missing, malformed, disabled or wrong-camera overrides never inherit features",()=>{
 const base={...legacy,pdvModuleProfiles:{[b.localReceipt.moduleId]:{moduleId:b.localReceipt.moduleId,cameraId:b.cameraId}}};
 assert.equal(continuousCountingEnabled(base,b),false);assert.equal(adaptiveVideoSamplingEnabled(base,b),false);
 assert.equal(pdvGeometryForScope(base,b),undefined);assert.equal(selectAttendedBounds(base,b),null);
 assert.equal(continuousCountingEnabled(base,a),true);
 for(const entry of [null,[],{...explicit,cameraId:a.cameraId},{...explicit,moduleId:a.localReceipt.moduleId}]){
  const m={...legacy,pdvModuleProfiles:{[b.localReceipt.moduleId]:entry}};
  assert.equal(continuousCountingEnabled(m,b),false);assert.equal(pdvPolicyScopes(m,"pdvMediaGeometry").length,1);
 }
 const disabled={...legacy,pdvModuleProfiles:{[a.localReceipt.moduleId]:{moduleId:a.localReceipt.moduleId,cameraId:a.cameraId,pdvCountingProfile:{...legacy.pdvCountingProfile,enabled:false}}}};
 assert.equal(continuousCountingEnabled(disabled,a),false);assert.equal(pdvGeometryForScope(disabled,a),undefined);
 assert.equal(continuousCountingEnabled({...legacy,pdvModuleProfiles:[]},a),false);
});

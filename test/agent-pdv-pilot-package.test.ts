import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {configurePdvPilotEnvironment,pdvPilotPackageInfo,pdvPilotReadiness,installPdvPilotStatus} from "../agent/src/integrations/pilot-package";
test("dedicated pilot enables capture only, never source timing or unrelated environment",()=>{
 const env={UNCHANGED:"private",MONITORIA_PDV_TIMING_ENABLED:"true",MONITORIA_INTEGRATIONS_EXPERIMENTAL:"true"} as Record<string,string|undefined>;
 configurePdvPilotEnvironment(env);assert.equal(env.UNCHANGED,"private");assert.deepEqual(Object.keys(env).sort(),["UNCHANGED","MONITORIA_PDV_TIMING_ENABLED","MONITORIA_INTEGRATIONS_EXPERIMENTAL","MONITORIA_PDV_TEMPORAL_ENABLED","MONITORIA_PDV_ACTIVITY_ENABLED","MONITORIA_PDV_SOURCE_TIMING_ENABLED"].sort());
 assert.equal(pdvPilotPackageInfo(env).experimentalTimingEnabled,false);assert.equal(pdvPilotPackageInfo(env).productionReconciliationReady,false);
 assert.doesNotMatch(readFileSync("agent/src/index-v106.ts","utf8"),/pilot-package|configurePdvPilotEnvironment/);
});
test("real pilot-info entrypoint is offline JSON and never starts ordinary service",()=>{
 const result=JSON.parse(execFileSync(process.execPath,["--import","tsx","agent/src/index-v106-pdv-pilot.ts","pdv-pilot-info"],{encoding:"utf8",timeout:10000}));
 assert.equal(result.variant,"pdv-diagnostic-pilot");assert.equal(result.temporalEnabled,true);assert.equal(result.activityEnabled,true);assert.equal(result.productionReconciliationReady,false);
});
test("readiness distinguishes actual service identity and local capture from unreported server acceptance",async()=>{
 const env:Record<string,string|undefined>={};configurePdvPilotEnvironment(env);
 class Service{async statusPayload(){return {paired:true};}async diagnosePayload(){return {paired:true};}}
 installPdvPilotStatus(Service,env);installPdvPilotStatus(Service,env);
 const status=await new Service().statusPayload() as Record<string,unknown>;assert.equal((status.pdvPilot as {variant:string}).variant,"pdv-diagnostic-pilot");
 const now=Date.parse("2026-10-29T00:00:00Z"),observed={...status,lastSyncAt:new Date(now).toISOString(),pdvActivity:{watching:1,activityFrames:40}};
 const report=pdvPilotReadiness(observed,now);assert.equal(report.status,"local_observation_only");assert.equal(report.endToEndReady,false);assert.equal(report.lastServerAcceptance,"not_reported");
 assert.equal(pdvPilotReadiness({...observed,pdvPilot:undefined},now).status,"blocked");assert.equal(pdvPilotReadiness({...observed,unauthorized:true},now).status,"blocked");
 assert.equal(pdvPilotReadiness({...observed,lastSyncAt:new Date(now-600001).toISOString()},now).status,"blocked");
 assert.doesNotMatch(JSON.stringify(pdvPilotReadiness({...observed,apiBaseUrl:"rtsp://secret:password@camera"},now)),/secret|password|rtsp/);
});
test("pilot build is manual-only, source-pinned and does not spend signing costs by default",()=>{
 const source=readFileSync(".github/workflows/build-agent-pdv-diagnostic-pilot.yml","utf8");
 assert.match(source,/on:\r?\n  workflow_dispatch:/);assert.doesNotMatch(source,/^  (push|pull_request|schedule|workflow_run|repository_dispatch):/m);
 assert.match(source,/^  workflow_call:/m);
 assert.match(source,/publish_draft:[\s\S]*?default: false/);assert.match(source,/inputs\.publish_draft && inputs\.acknowledge_actions_costs/);
 assert.match(source,/refs\/heads\/feature\/pdv-integration-agent/);assert.match(source,/EXPECTED_SOURCE_SHA.*GITHUB_SHA/);
 assert.match(source,/bun build \.\/src\/index-v106-pdv-pilot\.ts/);assert.doesNotMatch(source,/actions\/upload-artifact|--latest|gh release edit/);
 assert.match(source,/gh release create[\s\S]*?--draft --prerelease/);assert.match(source,/productionReconciliationReady = \$false/);
 assert.match(source,/gh release download \$tag/);assert.match(source,/uninstaller\.TimeStamperCertificate/);
});
test("existing registered manual workflow is a branch-only bridge to the same-commit reusable pilot",()=>{
 const source=readFileSync(".github/workflows/build-agent-v106-windows-pilot.yml","utf8");
 assert.match(source,/on:\r?\n  workflow_dispatch:/);assert.doesNotMatch(source,/^  (push|pull_request|schedule|workflow_run|repository_dispatch):/m);
 assert.match(source,/github\.repository == 'BigCorps\/MonitorIA'/);assert.match(source,/github\.event_name == 'workflow_dispatch'/);assert.match(source,/refs\/heads\/feature\/pdv-integration-agent/);
 assert.match(source,/uses: \.\/.github\/workflows\/build-agent-pdv-diagnostic-pilot.yml/);
 assert.match(source,/expected_source_sha: \$\{\{ github.sha \}\}/);assert.match(source,/publish_draft: true/);
 assert.doesNotMatch(source,/secrets: inherit|pull_request\.head|runs-on:|actions\/upload-artifact/);
});
test("offline package verifier has no execution or unsigned bypass and checks publisher/hash/expiry",()=>{
 const source=readFileSync("scripts/verify-pdv-pilot-package.ps1","utf8");
 assert.match(source,/Get-AuthenticodeSignature/);assert.match(source,/TimeStamperCertificate/);assert.match(source,/Get-FileHash/);assert.match(source,/expires -le \$now/);
 assert.match(source,/BIGCORPS TECNOLOGIA/);assert.doesNotMatch(source,/Start-Process|Invoke-Expression|ExecutionPolicy\s+Bypass|SkipCertificate|SkipSignature/);
});

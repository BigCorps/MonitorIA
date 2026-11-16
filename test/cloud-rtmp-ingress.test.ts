import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
test("Cloud RTMP publish firewall requires origin allowlist, tenant-specific NAT and denies other sources",()=>{
 const result=spawnSync("python3",["-m","unittest","discover",
   "-s","tests/cloud-assisted-infra","-p","test_cloud_rtmp_ingress.py"],
   {encoding:"utf8",timeout:15000});
 assert.equal(result.error,undefined);
 assert.equal(result.status,0,(result.stderr||result.stdout).slice(-2500));
});

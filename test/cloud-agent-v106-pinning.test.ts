import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Cloud uses only official pinned Agent Linux 1.0.6 for new services", () => {
  const stage = readFileSync("infra/cloud-assisted/stage-artifacts.py","utf8");
  const runtime = readFileSync("infra/cloud-assisted/cloudctl.py","utf8");
  const windows = readFileSync("infra/cloud-assisted/Prepare-Windows.ps1","utf8");
  const hash = "13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e";
  assert.ok(stage.includes(hash));
  assert.ok(stage.includes("(agent,'agent-1.0.6',AGENT_SHA)"));
  assert.ok(runtime.includes("BIN = '/opt/monitoria-cloud/agent-1.0.6'"));
  assert.ok(windows.includes("agent-v1.0.6/monitoria-agent-linux-x64.tar.gz"));
  assert.ok(windows.includes(hash));
  assert.doesNotMatch(stage + runtime + windows, /agent-1\.0\.5|agent-v1\.0\.5/);
});
test("Cloud keeps scoped RTSP discovery instead of generic LAN scanning", () => {
  const ipc=readFileSync("infra/cloud-assisted/runtime-ipc.py","utf8");
  assert.ok(ipc.includes("'hosts':['10.253.0.1']"));
  assert.ok(ipc.includes("'channels':[1]"));
  assert.doesNotMatch(ipc, /'manualRtspUrl':/);
});
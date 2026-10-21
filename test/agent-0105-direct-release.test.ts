import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow=readFileSync(".github/workflows/build-agent-v105-direct-release.yml","utf8");
for (const file of [".github/workflows/build-agent.yml",".github/workflows/build-agent-linux.yml"]) {
  test("legacy 1.0.2 does not run when tagging agent-v1.0.5: "+file,()=>{
    const s=readFileSync(file,"utf8");
    assert.doesNotMatch(s,/push:\s*\n\s*tags:\s*\n\s*-\s*["']?agent-v\*/);
  });
}
test("official 1.0.5 release has no Actions artifacts and requires full QA",()=>{
  assert.doesNotMatch(workflow,/uses:\s*actions\/(?:upload|download)-artifact/);
  assert.match(workflow,/needs:\s*\[contract, prepare, windows, linux\]/);
  assert.match(workflow,/needs: contract/);
  assert.match(workflow,/agent-stage-v1\.0\.5/);
  assert.match(workflow,/store-prep-v1\.0\.5/);
  assert.match(workflow,/Get-AuthenticodeSignature/);
  assert.match(workflow,/systemd-analyze verify/);
  assert.match(workflow,/SHA256SUMS\.sig/);
  assert.match(workflow,/TRUSTED_RELEASE_FINGERPRINT/);
  assert.match(workflow,/gh release create agent-v1\.0\.5/);
  assert.match(workflow,/workflow_dispatch:/);
  assert.doesNotMatch(workflow,/--clobber|allowOverwrite: true/);
});

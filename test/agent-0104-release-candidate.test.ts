import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("v104 Release Candidate stays manual, signed and non-publishing", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/build-release-candidate-v104.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^  push:/m);
  assert.doesNotMatch(workflow, /^  pull_request:/m);
  assert.match(workflow, /AGENT_VERSION: "1\.0\.4"/);
  assert.match(workflow, /bun build \.\/src\/index-v104\.ts --compile/);
  assert.match(workflow, /get-authenticode|Get-AuthenticodeSignature/i);
  assert.match(workflow, /ESIGNER_CREDENTIAL_ID/);
  assert.match(workflow, /agent-0104-\*\.test\.ts/);
  assert.match(workflow, /MONITORIA_AGENT_RELEASE_SIGNING_KEY_B64/);
  assert.match(workflow, /MONITORIA_AGENT_RELEASE_KEY_SHA256/);
  assert.ok(workflow.includes("cp final-manifest/RELEASE-CANDIDATE.json rc-artifacts/RELEASE-CANDIDATE.json"));
  assert.ok(workflow.includes("find . -type f -print0 | sort -z | xargs -0 sha256sum"));
  assert.doesNotMatch(workflow, /find \\. -type f ! -name MANIFEST-RC\\.json/);
  assert.match(workflow, /openssl pkeyutl -sign -rawin/);
  assert.match(workflow, /openssl pkeyutl -verify -rawin/);
  assert.ok(workflow.includes("SHA256SUMS.sig"));
  assert.ok(workflow.includes("RELEASE-PUBLIC-KEY.pem"));
  assert.ok(workflow.includes('test "$DER_SHA" = "$TRUSTED_RELEASE_FINGERPRINT"'));
  assert.match(workflow, /"publication": false/);
  assert.match(workflow, /"tagCreated": false/);
  assert.doesNotMatch(workflow, /gh release create|softprops\/action-gh-release|vercel deploy|create-deployment/);
});

test("v104 Candidate still preserves the tested v103 installer host templates", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/build-release-candidate-v104.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /installer\\monitoria-service-v103\.iss/);
  assert.match(workflow, /installer\\monitoria-store-v103\.iss/);
  assert.match(workflow, /monitoria-agent-linux-x64\.tar\.gz/);
  assert.match(workflow, /monitoria-agent-linux-arm64\.tar\.gz/);
  assert.match(workflow, /MonitorIA-Setup\.exe/);
  assert.match(workflow, /MonitorIA-Store-Setup\.exe/);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("initial enrollment is default-disabled, scoped to a grant and never downgrades existing PoP", async () => {
  const route = await readFile(
    new URL("../app/api/agent/installation/enroll/route.ts", import.meta.url), "utf8",
  );
  const auth = await readFile(
    new URL("../src/lib/agent-auth.ts", import.meta.url), "utf8",
  );
  assert.match(route, /AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED/);
  assert.match(route, /agent_installation_enrollment_grants/);
  assert.match(route, /\.gt\("expires_at", new Date\(\)\.toISOString\(\)\)/);
  assert.match(route, /installation_enrollment_paused/);
  assert.match(route, /installation_enrollment_not_authorized/);
  const existingKey = route.indexOf("if (existing)");
  const newEnrollmentGate = route.indexOf("AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED");
  assert.ok(existingKey >= 0 && existingKey < newEnrollmentGate,
    "existing protected installation must not lose PoP because enrollment gate was disabled");
  assert.match(auth, /if \(installation\) \{/);
  assert.match(auth, /verifyInstallationHttpRequest\(/);
});

test("only legitimate one-time pairing and owner/admin repair can authorize an installation", async () => {
  const pair = await readFile(new URL("../app/api/agent/pair/route.ts", import.meta.url), "utf8");
  const recovery = await readFile(new URL("../app/dashboard/installer/pair/actions.ts", import.meta.url), "utf8");
  const agent = await readFile(new URL("../agent/src/api.ts", import.meta.url), "utf8");
  assert.match(pair, /consume_agent_pairing_code/);
  assert.match(pair, /body\.version === "1\.0\.4"/);
  assert.match(pair, /AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED/);
  assert.match(pair, /agent_installation_enrollment_grants/);
  assert.ok(pair.indexOf("consume_agent_pairing_code") < pair.indexOf("agent_installation_enrollment_grants"),
    "grant must never be created before pairing code was consumed");
  assert.match(recovery, /authorizeV104InstallationEnrollmentAction/);
  assert.match(recovery, /getCurrentOrganization/);
  assert.match(recovery, /\["owner", "admin"\]/);
  assert.match(recovery, /\.eq\("organization_id", context\.organization\.id\)/);
  assert.match(recovery, /already_protected/);
  assert.match(recovery, /AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED/);
  assert.match(agent, /version: getReportedRuntimeVersion\(\) \?\? input\.version/);
});


test("assisted Syndata enrollment permits only the two exact registered Bom Preço installations",async()=>{
  const {isAssistedSyndataInstallation}=await import("../src/lib/agent-installation-rollout");
  const agent={id:"366c6849-2646-450a-9f22-4c43afc157ba",siteId:"7a736b2b-793a-4299-ae41-699123322f60",organizationId:"f7f8a517-9101-48c6-a352-f1c9144c2d15",platform:"win32",version:"1.0.9"};
  assert.equal(isAssistedSyndataInstallation(agent),true);
  for(const patch of [{id:"other"},{siteId:"wrong"},{organizationId:"wrong"},{platform:"linux"},{version:"1.0.8"}]){
    assert.equal(isAssistedSyndataInstallation({...agent,...patch}),false);
  }
  assert.equal(isAssistedSyndataInstallation({...agent,id:"f17b478f-5284-409c-b751-3a7899e256da",siteId:"11ea971f-c193-4a87-b3a7-bdcdef2e25d7"}),true);
  const route=await readFile(new URL("../app/api/agent/installation/enroll/route.ts",import.meta.url),"utf8");
  assert.ok(route.indexOf("isAssistedSyndataInstallation(agent)")<route.indexOf('const { data: grant'));
  assert.match(route,/await hasSyndataAssistedSetup\(agent\.organizationId\)/);
  assert.match(route,/verifyInstallationHttpRequest\(/);
});

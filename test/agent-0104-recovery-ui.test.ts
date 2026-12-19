import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("owner-only v104 recovery stays inside existing Agent card and behind default-off rollout", async () => {
  const page = await readFile(
    new URL("../app/dashboard/installer/page.tsx", import.meta.url), "utf8",
  );
  const control = await readFile(
    new URL("../app/dashboard/installer/installation-key-recovery.tsx", import.meta.url), "utf8",
  );
  const actions = await readFile(
    new URL("../app/dashboard/installer/pair/actions.ts", import.meta.url), "utf8",
  );
  assert.match(page, /\["owner", "admin"\]\.includes\(organization\.role\)/);
  const policy = await readFile(
    new URL("../src/lib/agent-installation-rollout.ts", import.meta.url), "utf8",
  );
  assert.match(page, /installationControlAvailability\(agent\)/);
  assert.match(policy, /AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED/);
  assert.match(policy, /AGENT_V104_INSTALLATION_RECOVERY_ENABLED/);
  assert.match(policy, /agent\.version === "1\.0\.4"/);
  assert.match(page, /<InstallationKeyRecovery\s+agentId=\{agent\.id\}/);
  assert.match(control, /authorizeV104InstallationEnrollmentAction\(agentId\)/);
  assert.match(control, /Concluir proteção do computador/);
  assert.match(control, /Recuperar chave de segurança/);
  assert.match(control, /window\.confirm\(/);
  assert.match(control, /authorizeV104LostKeyRecoveryAction\(agentId\)/);
  assert.match(actions, /\.eq\("organization_id", context\.organization\.id\)/);
  assert.match(actions, /already_protected/);
  assert.match(actions, /expiresAt = new Date\(Date\.now\(\) \+ 30 \* 60_000\)/);
});

test("the v104 enrollment action never exposes public-key replacement or reset", async () => {
  const actions = await readFile(
    new URL("../app/dashboard/installer/pair/actions.ts", import.meta.url), "utf8",
  );
  const idx = actions.indexOf("export async function authorizeV104InstallationEnrollmentAction");
  assert.ok(idx >= 0);
  const tail = actions.slice(idx);
  assert.doesNotMatch(tail, /\.from\("agent_installation_keys"\)\s*\.delete/);
  assert.doesNotMatch(tail, /\.from\("agent_installation_keys"\)\s*\.update/);
  assert.match(tail, /\.from\("agent_installation_enrollment_grants"\)/);
});

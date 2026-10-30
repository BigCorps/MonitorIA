import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../app/api/agent/", import.meta.url));
async function routesIn(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await routesIn(fullPath));
    else if (entry.name === "route.ts") result.push(fullPath);
  }
  return result;
}

test("all Agent API endpoints enforce PoP via central auth, except narrow pairing/enrollment/recovery", async () => {
  const paths = await routesIn(root);
  assert.ok(paths.length >= 19, "Agent API inventory unexpectedly shrank");
  const exceptions = new Map([
    ["pair", /consume_agent_pairing_code/],
    ["installation/enroll", /authenticateAgent\(request\)/],
    ["installation/recover", /verifyInstallationHttpRequest\(/],
    ["android/pair", /verifyAndroidPairProof\(input\)/],
    ["android/config", /import \{ GET as sharedConfig \} from "\.\.\/\.\.\/config\/route"/],
    ["android/cameras/[cameraId]/pdv/sequences", /import \{POST as ingest\} from '@\/app\/api\/agent\/pdv\/sequences\/route'/],
    ["android/cameras/[cameraId]/events", /import \{ POST as ingest \} from "\.\.\/\.\.\/\.\.\/\.\.\/v2\/cameras\/\[cameraId\]\/events\/route"/],
  ]);
  let checked = 0;
  for (const file of paths) {
    const relative = path.relative(root, path.dirname(file)).split(path.sep).join("/");
    const source = await readFile(file, "utf8");
    assert.match(source, /export async function (POST|GET|PATCH|PUT|DELETE)/,
      `Route without HTTP handler: ${relative}`);
    const exception = exceptions.get(relative);
    if (exception) {
      assert.match(source, exception, `Security exception changed: ${relative}`);
      if (relative === "android/pair") { assert.match(source, /if \(!androidPilotEnabled\(\)\)/); assert.match(source, /pair_android_private_agent/); }
      if (relative === "android/config") assert.match(source, /return sharedConfig\(request\)/);
      if (relative === "android/cameras/[cameraId]/events") assert.match(source, /await ingest\(request, context\)/);
      if (relative === "android/cameras/[cameraId]/pdv/sequences") {
        assert.match(source,/return ingest\(request\)/);
        assert.doesNotMatch(source,/request\.(json|text|arrayBuffer)\(/,"Wrapper must not read an unbounded unauthenticated body");
        const shared=await readFile(new URL("../app/api/agent/pdv/sequences/route.ts",import.meta.url),"utf8");
        assert.match(shared,/await authenticateAgent\(request\)/);
        assert.ok(shared.indexOf("await authenticateAgent(request)")<shared.indexOf("await boundedJson(request)"));
        assert.match(shared,/pathCamera!==cameraId/);
      }
      checked += 1;
      continue;
    }
    assert.match(source, /authenticateAgent\(|authenticateAgentCamera\(/,
      `Agent route bypassed central PoP-enabled authentication: ${relative}`);
    checked += 1;
  }
  assert.equal(checked, paths.length);
  const cameraAuth = await readFile(new URL("../src/lib/agent-camera.ts", import.meta.url), "utf8");
  assert.match(cameraAuth, /await authenticateAgent\(request\)/,
    "Camera auth must delegate to central PoP enforcement");
  const core = await readFile(new URL("../src/lib/agent-auth.ts", import.meta.url), "utf8");
  assert.match(core, /from\("agent_installation_keys"\)/);
  assert.match(core, /if \(installation\) \{/);
  assert.match(core, /verifyInstallationHttpRequest\(/);
  assert.match(core, /if \(!allowed\) return null/);
  const recovery = await readFile(new URL("../app/api/agent/installation/recover/route.ts", import.meta.url), "utf8");
  assert.match(recovery, /AGENT_V104_INSTALLATION_RECOVERY_ENABLED/);
  assert.match(recovery, /agent_installation_recovery_grants/);
  assert.match(recovery, /rotate_agent_installation_key/);
});

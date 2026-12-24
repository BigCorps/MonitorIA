import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

/** Regression for migration of one camera between Agents in same organization.
 * Invalid bearer => 401. Valid bearer but no enabled camera binding => 403.
 * Camera data must NEVER be accessible to the former Agent.
 */
const routes = [
  "app/api/agent/cameras/[cameraId]/health/route.ts",
  "app/api/agent/cameras/[cameraId]/status/route.ts",
  "app/api/agent/cameras/[cameraId]/session/route.ts",
  "app/api/agent/cameras/[cameraId]/snapshot/route.ts",
  "app/api/agent/cameras/[cameraId]/events/route.ts",
  "app/api/agent/v2/cameras/[cameraId]/events/route.ts",
  "app/api/agent/v103/cameras/[cameraId]/evidence-gaps/route.ts",
];

test("valid Agent + unlinked camera is a forbidden camera request, not a revoked bearer", async () => {
  const source = await readFile(new URL("../src/lib/agent-camera.ts", import.meta.url), "utf8");
  assert.match(source, /const agent = await authenticateAgent\(request\)/);
  assert.match(source, /if \(!agent\) \{\s*if \(rejection\) rejection\.status = 401;\s*return null;/);
  assert.match(source, /if \(rejection\) rejection\.status = 403/);
  assert.match(source, /data: link \} = await authLookup\(supabase/);
  assert.match(source, /if \(!link\) return null/);
  assert.match(source, /data: camera \} = await authLookup\(supabase/);
  assert.match(source, /if \(!camera\) return null/);
  assert.match(source, /\.eq\("agent_id", agent\.id\)/);
  assert.match(source, /\.eq\("enabled", true\)/);
  assert.match(source, /\.eq\("site_id", agent\.siteId\)/);
  assert.equal((source.match(/await authenticateAgent\(request\)/g) ?? []).length, 1,
    "must authenticate once: proof-of-possession request nonce cannot be replayed");
});

test("all camera-specific Agent endpoints preserve 401 vs 403", async () => {
  for (const route of routes) {
    const source = await readFile(new URL(`../${route}`, import.meta.url), "utf8");
    assert.match(source, /const authRejection = \{ status: 401 as 401 \| 403 \}/, route);
    assert.match(source, /authenticateAgentCamera\(request, cameraId, authRejection\)/, route);
    assert.match(source, /if \(!authenticated\)[\s\S]{0,200}status: authRejection\.status/, route);
    assert.doesNotMatch(source, /if \(!authenticated\)[\s\S]{0,200}status: 401/, route);
  }
});

test("legacy queued event classifies removed-camera 403 as terminal rejection, not token revocation", async () => {
  const source = await readFile(new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8");
  assert.match(source, /if \(error\.status === 401\) return "unauthorized"/);
  assert.match(source, /if \(error\.status >= 400\) return "reject"/);
  assert.match(source, /await service\.queue\.reject\(entry\.id, message, entry\.leaseToken\)/);
  assert.match(source, /service\.handleUnauthorized\(\)/);
});

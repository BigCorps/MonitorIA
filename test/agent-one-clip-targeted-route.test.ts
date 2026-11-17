import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("rota de clipe único fica desativada e vinculada a Agent e request exatos", async () => {
  const source = await readFile(
    new URL("../app/api/agent/v2/clips/claim-one/route.ts", import.meta.url), "utf8",
  );
  assert.match(source, /MONITORIA_ONE_CLIP_CANARY_ENABLED === "true"/);
  assert.match(source, /MONITORIA_ONE_CLIP_CANARY_AGENT_ID/);
  assert.match(source, /MONITORIA_ONE_CLIP_CANARY_REQUEST_ID/);
  assert.match(source, /authenticateAgent\(request\)/);
  assert.match(source, /agent\.id\)\.toLowerCase\(\) !== allowAgentId\.toLowerCase\(\)/);
  assert.match(source, /parsed\.data\.requestId\.toLowerCase\(\) !== allowRequestId\.toLowerCase\(\)/);
  assert.match(source, /z\.object\(\{ requestId: z\.string\(\)\.uuid\(\) \}\)\.strict\(\)/);
  assert.doesNotMatch(source, /claim_monitoria_clip_request["']/);
});

test("reserva direcionada é atomicamente restrita e não mexe em pedidos antigos", async () => {
  const source = await readFile(
    new URL("../app/api/agent/v2/clips/claim-one/route.ts", import.meta.url), "utf8",
  );
  const segment = source.slice(source.indexOf("const claimToken ="), source.indexOf("if (claimError)"));
  for (const condition of [
    '.eq("id", parsed.data.requestId)',
    '.eq("agent_id", agent.id)',
    '.eq("organization_id", agent.organizationId)',
    '.eq("status", "pending")',
    '.eq("attempt_count", 0)',
    '.is("claim_token", null)',
    '.is("claim_expires_at", null)',
    '.is("next_attempt_at", null)',
  ]) {
    assert.ok(segment.includes(condition), `guard ausente: ${condition}`);
  }
  assert.match(source, /status: "uploading"/);
  assert.match(source, /claim_token: claimToken/);
  assert.match(source, /claim_expires_at: leaseExpiresAt/);
  assert.match(source, /attempt_count: 1/);
  assert.match(source, /if \(!row\?\.id\)/);
  assert.match(source, /No fallback to the oldest pending request/);
  assert.match(source, /createSignedUploadUrl\(storagePath, \{ upsert: true \}\)/);
  assert.match(source, /"Cache-Control": "no-store"/);
});

test("rota normal FIFO não é modificada pela homologação dirigida", async () => {
  const normal = await readFile(
    new URL("../app/api/agent/v2/clips/pending/route.ts", import.meta.url), "utf8",
  );
  assert.match(normal, /claim_monitoria_clip_request/);
  assert.doesNotMatch(normal, /MONITORIA_ONE_CLIP_CANARY_/);
});

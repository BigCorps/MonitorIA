import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { verifyInstallationHttpRequest, INSTALLATION_PROOF_HEADER } from "../src/lib/agent-proof-request";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../agent/src/v104/request-proof";

const id = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const url = "https://monitoria.cam/api/agent/installation/recover";

test("lost key rotation is denied without owner grant and atomically consumes one approved grant", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
    await db.exec("CREATE TABLE public.agents (id uuid PRIMARY KEY);");
    await db.query("INSERT INTO public.agents(id) VALUES ($1)", [id]);
    await db.exec(await readFile(
      new URL("../supabase/migrations/20261018152120_agent_v104_installation_proof.sql", import.meta.url),
      "utf8",
    ));
    const old = generateInstallationIdentity();
    const replacement = generateInstallationIdentity();
    const other = generateInstallationIdentity();
    await db.query(
      "INSERT INTO public.agent_installation_keys(agent_id,key_id,public_key_pem) VALUES ($1,$2,$3)",
      [id, old.keyId, old.publicKeyPem],
    );

    const rotate = async (priorKeyId: string, nextKeyId: string, publicKey: string) => {
      const row = await db.query<{ accepted: boolean }>(
        "SELECT public.rotate_agent_installation_key($1::uuid,$2::text,$3::text,$4::text) AS accepted",
        [id, priorKeyId, nextKeyId, publicKey],
      );
      return row.rows[0]?.accepted;
    };

    assert.equal(await rotate(old.keyId, replacement.keyId, replacement.publicKeyPem), false,
      "bearer without an owner grant cannot rotate");
    await db.query(
      "INSERT INTO public.agent_installation_recovery_grants(agent_id,prior_key_id,expires_at) VALUES ($1,$2,now()+interval '15 minutes')",
      [id, other.keyId],
    );
    assert.equal(await rotate(old.keyId, replacement.keyId, replacement.publicKeyPem), false,
      "grant pinned to different prior key cannot rotate");
    await db.query(
      "UPDATE public.agent_installation_recovery_grants SET prior_key_id=$1,created_at=now()-interval '1 day', expires_at=now()-interval '1 hour'",
      [old.keyId],
    );
    assert.equal(await rotate(old.keyId, replacement.keyId, replacement.publicKeyPem), false,
      "expired grant must fail");
    await db.query(
      "UPDATE public.agent_installation_recovery_grants SET expires_at=now()+interval '15 minutes' WHERE agent_id=$1",
      [id],
    );

    const body = JSON.stringify({
      priorKeyId: old.keyId, keyId: replacement.keyId, publicKeyPem: replacement.publicKeyPem,
    });
    const nowMs = 1_800_000_000_000;
    const newSigner = { agentId: id, keyId: replacement.keyId, privateKeyPem: replacement.privateKeyPem };
    const proof = signInstallationHttpRequest(newSigner, "POST", url, body, nowMs);
    const req = new Request(url, {
      method: "POST",
      headers: { [INSTALLATION_PROOF_HEADER]: encodeInstallationProofHeader(proof) },
      body,
    });
    assert.equal(await verifyInstallationHttpRequest(req, {
      agentId: id, keyId: replacement.keyId, publicKeyPem: replacement.publicKeyPem,
    }, async (agentId, nonce, timestampMs) => {
      try {
        await db.query(
          "INSERT INTO public.agent_installation_nonces(agent_id,nonce,timestamp_ms) VALUES ($1,$2,$3)",
          [agentId, nonce, timestampMs],
        );
        return true;
      } catch { return false; }
    }, { nowMs }), true);

    assert.equal(await rotate(old.keyId, replacement.keyId, replacement.publicKeyPem), true,
      "new-key proof and owner grant permit one atomic rotation");
    assert.equal(await rotate(old.keyId, other.keyId, other.publicKeyPem), false,
      "grant replay and old-key rollback must fail");

    const record = await db.query<{ key_id: string; public_key_pem: string }>(
      "SELECT key_id,public_key_pem FROM public.agent_installation_keys WHERE agent_id=$1", [id],
    );
    assert.equal(record.rows[0]?.key_id, replacement.keyId);
    assert.equal(record.rows[0]?.public_key_pem, replacement.publicKeyPem);
    const grants = await db.query<{count: number}>(
      "SELECT count(*)::integer AS count FROM public.agent_installation_recovery_grants WHERE agent_id=$1",
      [id],
    );
    assert.equal(grants.rows[0]?.count, 0);
  } finally {
    await db.close();
  }
});

test("owner-approved lost-key route never removes PoP from general Agent authentication", async () => {
  const route = await readFile(
    new URL("../app/api/agent/installation/recover/route.ts", import.meta.url), "utf8",
  );
  const auth = await readFile(new URL("../src/lib/agent-auth.ts", import.meta.url), "utf8");
  const adminAction = await readFile(
    new URL("../app/dashboard/installer/pair/actions.ts", import.meta.url), "utf8",
  );
  assert.match(route, /AGENT_V104_INSTALLATION_RECOVERY_ENABLED/);
  assert.match(route, /agent_installation_recovery_grants/);
  assert.match(route, /verifyInstallationHttpRequest\(/);
  assert.match(route, /rotate_agent_installation_key/);
  assert.match(route, /existing\.key_id !== input\.priorKeyId/);
  assert.match(auth, /if \(installation\) \{/);
  assert.match(auth, /verifyInstallationHttpRequest\(/);
  assert.match(adminAction, /authorizeV104LostKeyRecoveryAction/);
  assert.match(adminAction, /\.eq\("organization_id", context\.organization\.id\)/);
  assert.match(adminAction, /AGENT_V104_INSTALLATION_RECOVERY_ENABLED/);
});

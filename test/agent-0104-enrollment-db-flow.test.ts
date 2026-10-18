import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import {
  generateInstallationIdentity,
} from "../src/lib/agent-installation-proof";
import {
  INSTALLATION_PROOF_HEADER,
  verifyInstallationHttpRequest,
} from "../src/lib/agent-proof-request";
import {
  encodeInstallationProofHeader,
  signInstallationHttpRequest,
} from "../agent/src/v104/request-proof";

const agentId = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const target = "https://monitoria.cam/api/agent/installation/enroll";
const api = "https://monitoria.cam/api/agent/heartbeat";

test("PoP end-to-end: enroll key in local PostgreSQL and reject replay, unregistered key, and bearer-only", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
    await db.exec("CREATE TABLE public.agents (id uuid PRIMARY KEY);");
    await db.query("INSERT INTO public.agents(id) VALUES ($1)", [agentId]);
    await db.exec(await readFile(
      new URL("../supabase/migrations/20261018152120_agent_v104_installation_proof.sql", import.meta.url),
      "utf8",
    ));

    const identity = generateInstallationIdentity();
    const other = generateInstallationIdentity();
    const signer = { agentId, keyId: identity.keyId, privateKeyPem: identity.privateKeyPem };
    const nowMs = 1_800_000_000_000;

    async function signedRequest(url: string, body: string | null, keys = signer): Promise<Request> {
      const method = body === null ? "GET" : "POST";
      const proof = signInstallationHttpRequest(keys, method, url, body, nowMs);
      return new Request(url, {
        method,
        headers: {
          Authorization: "Bearer sample-legacy-token",
          [INSTALLATION_PROOF_HEADER]: encodeInstallationProofHeader(proof),
        },
        ...(body !== null ? { body } : {}),
      });
    }

    async function claimNonce(id: string, nonce: string, timestamp: number) {
      try {
        await db.query(
          "INSERT INTO public.agent_installation_nonces (agent_id, nonce, timestamp_ms) VALUES ($1,$2,$3)",
          [id, nonce, timestamp],
        );
        return true;
      } catch (e) {
        const pgError = e as { code?: string };
        if (pgError.code === "23505") return false;
        throw e;
      }
    }

    const enrollBody = JSON.stringify({ keyId: identity.keyId, publicKeyPem: identity.publicKeyPem });
    const initial = await signedRequest(target, enrollBody);
    const unsignedBodyRead = initial.clone();
    const parsed = await initial.json() as { keyId: string; publicKeyPem: string };
    assert.equal(parsed.keyId, identity.keyId);
    assert.equal(await verifyInstallationHttpRequest(
      unsignedBodyRead,
      { agentId, keyId: identity.keyId, publicKeyPem: identity.publicKeyPem },
      claimNonce,
      { nowMs, maxBodyBytes: 4096 },
    ), true);

    await db.query(
      "INSERT INTO public.agent_installation_keys (agent_id, key_id, public_key_pem) VALUES ($1,$2,$3)",
      [agentId, identity.keyId, identity.publicKeyPem],
    );
    const registered = await db.query<{ key_id: string; public_key_pem: string }>(
      "SELECT key_id, public_key_pem FROM public.agent_installation_keys WHERE agent_id = $1",
      [agentId],
    );
    assert.equal(registered.rows.length, 1);
    const key = {
      agentId,
      keyId: registered.rows[0]!.key_id,
      publicKeyPem: registered.rows[0]!.public_key_pem,
    };

    const heartbeat = await signedRequest(api, JSON.stringify({ version: "1.0.4" }));
    assert.equal(await verifyInstallationHttpRequest(heartbeat, key, claimNonce, { nowMs }), true);
    assert.equal(await verifyInstallationHttpRequest(heartbeat, key, claimNonce, { nowMs }), false,
      "replay must fail atomically in the database");

    const noProof = new Request(api, {
      method: "POST", headers: { Authorization: "Bearer sample-legacy-token" },
      body: JSON.stringify({ version: "1.0.4" }),
    });
    assert.equal(await verifyInstallationHttpRequest(noProof, key, claimNonce, { nowMs }), false,
      "bearer-only must not authorize protected installations");

    const clonedBearer = await signedRequest(
      api, JSON.stringify({ version: "1.0.4" }),
      { agentId, keyId: key.keyId, privateKeyPem: other.privateKeyPem },
    );
    assert.equal(await verifyInstallationHttpRequest(clonedBearer, key, claimNonce, { nowMs }), false,
      "a token and public key cannot replace possession of the registered private key");

    const differentAgent = "50a24312-3326-4a9d-b4cc-33df232b5500";
    const crossAgent = await signedRequest(api, JSON.stringify({ version: "1.0.4" }),
      { agentId: differentAgent, keyId: identity.keyId, privateKeyPem: identity.privateKeyPem });
    assert.equal(await verifyInstallationHttpRequest(crossAgent, key, claimNonce, { nowMs }), false);
  } finally {
    await db.close();
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";

const migrationFile = new URL("../supabase/migrations/20261018152120_agent_v104_installation_proof.sql", import.meta.url);

test("v1.0.4 schema enforces one registered key and atomic nonce uniqueness", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
    await db.exec("CREATE TABLE public.agents (id uuid PRIMARY KEY);");
    await db.exec("INSERT INTO public.agents (id) VALUES ('6a933147-77ba-4b44-8b90-a52dd119bad3');");
    await db.exec(await readFile(migrationFile, "utf8"));
    // No 1.0.3 bearer can enroll without an explicit short-lived grant.
    const noGrant = await db.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM public.agent_installation_enrollment_grants WHERE agent_id='6a933147-77ba-4b44-8b90-a52dd119bad3' AND expires_at > now()",
    );
    assert.equal(noGrant.rows[0]?.count, 0);
    await db.query(
      "INSERT INTO public.agent_installation_enrollment_grants(agent_id,expires_at) VALUES ($1, now() + interval '30 minutes')",
      ["6a933147-77ba-4b44-8b90-a52dd119bad3"],
    );
    const validGrant = await db.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM public.agent_installation_enrollment_grants WHERE agent_id='6a933147-77ba-4b44-8b90-a52dd119bad3' AND expires_at > now()",
    );
    assert.equal(validGrant.rows[0]?.count, 1);
    await db.query(
      "UPDATE public.agent_installation_enrollment_grants SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day'",
    );
    const expired = await db.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM public.agent_installation_enrollment_grants WHERE expires_at > now()",
    );
    assert.equal(expired.rows[0]?.count, 0, "expired grants cannot authorize fresh installation binding");
    const keys = generateInstallationIdentity();
    await db.query(
      "INSERT INTO public.agent_installation_keys(agent_id,key_id,public_key_pem) VALUES ($1,$2,$3)",
      ["6a933147-77ba-4b44-8b90-a52dd119bad3", keys.keyId, keys.publicKeyPem],
    );
    await assert.rejects(() => db.query(
      "INSERT INTO public.agent_installation_keys(agent_id,key_id,public_key_pem) VALUES ($1,$2,$3)",
      ["6a933147-77ba-4b44-8b90-a52dd119bad3", keys.keyId, keys.publicKeyPem],
    ));
    await db.query(
      "INSERT INTO public.agent_installation_nonces(agent_id,nonce,timestamp_ms) VALUES ($1,$2,$3)",
      ["6a933147-77ba-4b44-8b90-a52dd119bad3", "0123456789abcdefghijklmn", 1800000000000],
    );
    await assert.rejects(() => db.query(
      "INSERT INTO public.agent_installation_nonces(agent_id,nonce,timestamp_ms) VALUES ($1,$2,$3)",
      ["6a933147-77ba-4b44-8b90-a52dd119bad3", "0123456789abcdefghijklmn", 1800000000000],
    ));
    const firstPurge = await db.query<{ deleted: number }>(
      "SELECT public.purge_expired_agent_installation_nonces(500) AS deleted",
    );
    assert.equal(firstPurge.rows[0]?.deleted, 0, "fresh nonces must remain");
    await db.query(
      "UPDATE public.agent_installation_nonces SET accepted_at=now() - interval '2 days'",
    );
    const expiredPurge = await db.query<{ deleted: number }>(
      "SELECT public.purge_expired_agent_installation_nonces(500) AS deleted",
    );
    assert.equal(expiredPurge.rows[0]?.deleted, 1, "expired nonces must be purged");
    const afterPurge = await db.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM public.agent_installation_nonces",
    );
    assert.equal(afterPurge.rows[0]?.count, 0);
    const flags = await db.query<{ table_name: string; rowsecurity: boolean }>(
      "SELECT relname AS table_name, relrowsecurity AS rowsecurity FROM pg_class WHERE relname IN ('agent_installation_keys','agent_installation_nonces','agent_installation_enrollment_grants') ORDER BY relname",
    );
    assert.equal(flags.rows.length, 3);
    assert.ok(flags.rows.every((row) => row.rowsecurity));
  } finally {
    await db.close();
  }
});

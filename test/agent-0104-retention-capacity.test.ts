import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = new URL("../supabase/migrations/20261018010000_agent_v104_installation_proof.sql", import.meta.url);
const cron = new URL("../app/api/cron/retention/route.ts", import.meta.url);
const vercel = new URL("../vercel.json", import.meta.url);

test("once-daily retention can purge at least 80,000 old PoP nonces instead of only 2,000", async () => {
  const source = await readFile(cron, "utf8");
  const jobs = JSON.parse(await readFile(vercel, "utf8")) as {
    crons: { path: string; schedule: string }[];
  };
  assert.deepEqual(jobs.crons.filter(job => job.path === "/api/cron/retention"),
    [{ path: "/api/cron/retention", schedule: "20 3 * * *" }]);
  const batch = Number(source.match(/const AGENT_NONCE_PURGE_BATCH = ([\d_]+);/)?.[1]?.replaceAll("_", ""));
  const loops = Number(source.match(/const AGENT_NONCE_PURGE_MAX_BATCHES = ([\d_]+);/)?.[1]?.replaceAll("_", ""));
  assert.ok(batch * loops >= 80_000, "a once-daily cleanup must handle multi-camera installations");
  assert.ok(source.includes("agentProofNonceBacklogPossible"),
    "backlog at the cleanup cap must be exposed to operators");
  assert.ok(source.includes("agentProofNoncesDeleted"));
  assert.match(source, /CRON_SECRET/);
});

test("PostgreSQL cleanup deletes 1200 expired nonces in bounded 1000+200 batches", async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
    await db.exec("CREATE TABLE public.agents(id uuid PRIMARY KEY);");
    await db.exec("INSERT INTO public.agents(id) VALUES ('6a933147-77ba-4b44-8b90-a52dd119bad3');");
    await db.exec(await readFile(migration, "utf8"));
    await db.exec(`
      INSERT INTO public.agent_installation_nonces(agent_id,nonce,timestamp_ms,accepted_at)
      SELECT '6a933147-77ba-4b44-8b90-a52dd119bad3', 'nonce' || lpad(i::text, 20, '0'),
        1800000000000, now() - interval '2 days'
      FROM generate_series(1, 1200) AS i;
      INSERT INTO public.agent_installation_nonces(agent_id,nonce,timestamp_ms,accepted_at)
      VALUES ('6a933147-77ba-4b44-8b90-a52dd119bad3', 'nonce00000000000000000000',
        1800000000000, now());
    `);
    const first = await db.query<{ removed: number }>(
      "SELECT public.purge_expired_agent_installation_nonces(1000) AS removed",
    );
    const second = await db.query<{ removed: number }>(
      "SELECT public.purge_expired_agent_installation_nonces(1000) AS removed",
    );
    const third = await db.query<{ removed: number }>(
      "SELECT public.purge_expired_agent_installation_nonces(1000) AS removed",
    );
    assert.equal(first.rows[0]?.removed, 1000);
    assert.equal(second.rows[0]?.removed, 200);
    assert.equal(third.rows[0]?.removed, 0);
    const fresh = await db.query<{ remaining: number }>(
      "SELECT count(*)::integer AS remaining FROM public.agent_installation_nonces",
    );
    assert.equal(fresh.rows[0]?.remaining, 1, "fresh nonces cannot be pruned");
  } finally {
    await db.close();
  }
});

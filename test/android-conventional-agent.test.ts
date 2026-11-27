import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { androidConventionalEnabled, androidConventionalPathAllowed, androidPathAllowed } from "../src/lib/android-agent-policy";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";

const firstOrg = "11111111-1111-4111-8111-111111111111";
const firstSite = "33333333-3333-4333-8333-333333333333";
const firstCamera = "55555555-5555-4555-8555-555555555555";
const foreignCamera = "66666666-6666-4666-8666-666666666666";
const activeAgent = "77777777-7777-4777-8777-777777777777";
const { keyId: key, publicKeyPem: pem } = generateInstallationIdentity();

test("conventional Android is independently gated and excludes fiscal routes", () => {
  assert.equal(androidConventionalEnabled("false"), false);
  assert.equal(androidConventionalEnabled("true"), true);
  assert.equal(androidConventionalPathAllowed(`/api/agent/android/cameras/${firstCamera}/events`), true);
  assert.equal(androidConventionalPathAllowed("/api/agent/v2/clips/pending"), true);
  assert.equal(androidConventionalPathAllowed(`/api/agent/cameras/${firstCamera}/snapshot`), true);
  assert.equal(androidPathAllowed(`/api/agent/cameras/${firstCamera}/snapshot`), false);
  assert.equal(androidConventionalPathAllowed("/api/agent/pdv/sale-clips/pending"), false);
  assert.equal(androidPathAllowed("/api/agent/pdv/sale-clips/pending"), true);
});

test("conventional pairing is atomic, scoped and retryable, and clip claims follow renewed rights", async () => {
  const db = new PGlite();
  try {
    for (const file of [
      "../android-agent/tools/postgres-fixture.sql",
      "../supabase/migrations/20260828195500_repair_pairing_preserves_cameras.sql",
      "../supabase/migrations/20261018152120_agent_v104_installation_proof.sql",
      "../supabase/migrations/20261020193837_android_private_agent_authorization_off.sql",
    ]) await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
    await db.exec(`
      CREATE TABLE camera_entitlements(organization_id uuid, camera_id uuid, monitoring_allowed boolean, clip_enabled boolean);
      CREATE TABLE clip_generation_requests(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, agent_id uuid, camera_id uuid,
        storage_asset_id uuid, event_id uuid, agent_event_id uuid, storage_path text, clip_starts_at timestamptz,
        clip_ends_at timestamptz, duration_seconds integer, attempt_count integer DEFAULT 0,
        status text DEFAULT 'pending', created_at timestamptz DEFAULT now(), updated_at timestamptz,
        claim_token uuid, claimed_at timestamptz, claim_expires_at timestamptz, upload_expires_at timestamptz,
        next_attempt_at timestamptz, error_code text, error_message text
      );
      GRANT SELECT, INSERT, UPDATE ON camera_entitlements, clip_generation_requests TO service_role;
      INSERT INTO agent_pairing_codes(organization_id,site_id,camera_id,code_hash,expires_at) VALUES
        ('${firstOrg}','${firstSite}',NULL,'first',now()+interval '15 minutes'),
        ('${firstOrg}','${firstSite}','${foreignCamera}','wrong-camera',now()+interval '15 minutes'),
        ('${firstOrg}','${firstSite}',NULL,'second',now()+interval '15 minutes');
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261127224412_android_conventional_agent_and_channel_version_alerts_v109.sql", import.meta.url), "utf8"));
    const pair = (code: string, token = "first-token") => db.query<{ agent_id: string }>(
      "SELECT * FROM pair_android_conventional_agent($1,$2,$3,$4,'arm64')", [code, token, key, pem],
    );
    await db.exec("SET ROLE authenticated");
    await assert.rejects(pair("first"), /permission denied/);
    await db.exec("SET ROLE service_role");
    await assert.rejects(pair("wrong-camera"), /authorized cameras/);
    const agentId = (await pair("first")).rows[0].agent_id;
    assert.equal((await pair("first")).rows[0].agent_id, agentId);
    await assert.rejects(pair("first", "different-token"), /already used/);
    await assert.rejects(pair("second"), /site unavailable/);
    await assert.rejects(db.query("UPDATE agents SET android_conventional=false WHERE id=$1", [agentId]), /cannot become legacy/);
    assert.deepEqual((await db.query("SELECT camera_id FROM agent_cameras WHERE agent_id=$1", [agentId])).rows, [{ camera_id: firstCamera }]);
    assert.deepEqual((await db.query("SELECT installation_platform,android_authorization_id FROM agent_installation_keys WHERE agent_id=$1", [agentId])).rows,
      [{ installation_platform: "android-conventional", android_authorization_id: null }]);
    await db.query("INSERT INTO camera_entitlements VALUES ($1,$2,false,true)", [firstOrg, firstCamera]);
    await db.query("INSERT INTO clip_generation_requests(organization_id,agent_id,camera_id) VALUES ($1,$2,$3),($1,$2,$4)", [firstOrg, agentId, firstCamera, foreignCamera]);
    const claim = (ids: string[] | null = null) => db.query<{ camera_id: string }>(
      "SELECT * FROM claim_android_monitoria_clip_request($1,$2,$3,$4)", [agentId, firstOrg, firstSite, ids],
    );
    assert.equal((await claim()).rows.length, 0);
    await db.query("UPDATE camera_entitlements SET monitoring_allowed = true WHERE camera_id=$1", [firstCamera]);
    assert.equal((await claim([foreignCamera])).rows.length, 0);
    assert.equal((await claim()).rows[0].camera_id, firstCamera);
    assert.equal((await claim()).rows.length, 0);
    assert.equal((await db.query<{ attempt_count: number }>(
      "SELECT attempt_count FROM clip_generation_requests WHERE camera_id=$1", [foreignCamera],
    )).rows[0].attempt_count, 0);
    await db.query("INSERT INTO agents(id,organization_id,site_id,name,status) VALUES($1,$2,$3,'active other site','online')",
      [activeAgent, "22222222-2222-4222-8222-222222222222", "44444444-4444-4444-8444-444444444444"]);
    assert.equal((await pair("first")).rows[0].agent_id, agentId);
  } finally {
    await db.close();
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync("supabase/migrations/20261230230500_android_lite_relay.sql", "utf8");
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1), otherOrg = id(2), site = id(11), otherSite = id(12), sameOrgSite = id(13);
const agent = id(21), otherAgent = id(22), actor = id(31), relay = id(41);
const cameraA = id(51), cameraB = id(52), foreignCamera = id(53), otherSiteCamera = id(54);
const hash = "a".repeat(64), otherHash = "b".repeat(64);
const first = { channel: 1, stream: 1, cameraId: cameraA };
const second = { channel: 5, stream: 2, cameraId: cameraB };
const mapping = [second, first];
const setup = { enabled: true, port: 21555, channels: [{ channel: 1, stream: 1 }, { channel: 5, stream: 2 }] };
const health = { version: 1, pssKb: 24000, status: [] };

// Only the columns used by the migration. The entitlement view is represented by
// mutable rows so that the commercial decision can change after provisioning.
async function prepare(db: PGlite) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table organizations (id uuid primary key);
    create table sites (id uuid primary key, organization_id uuid not null references organizations);
    create table agents (
      id uuid primary key, organization_id uuid references organizations, site_id uuid references sites,
      platform text, status text default 'online', android_private boolean default false,
      android_conventional boolean default false
    );
    create table cameras (
      id uuid primary key, organization_id uuid references organizations, site_id uuid references sites,
      status text default 'online'
    );
    create table agent_cameras (
      agent_id uuid references agents, camera_id uuid references cameras,
      enabled boolean default true, primary key (agent_id, camera_id)
    );
    create table camera_entitlements (
      camera_id uuid primary key references cameras, organization_id uuid references organizations,
      monitoring_allowed boolean default true, enforcement_enabled boolean default true, capture_ends_at timestamptz
    );
    create table audit_logs (
      id bigint generated always as identity primary key, organization_id uuid references organizations,
      actor_user_id uuid, action text, entity_type text, entity_id text, metadata jsonb
    );
    grant select on all tables in schema public to service_role;
    grant insert on audit_logs to service_role;
    insert into organizations values ('${org}'), ('${otherOrg}');
    insert into sites values ('${site}','${org}'), ('${otherSite}','${otherOrg}'), ('${sameOrgSite}','${org}');
    insert into agents (id, organization_id, site_id, platform) values
      ('${agent}','${org}','${site}','linux'), ('${otherAgent}','${otherOrg}','${otherSite}','linux');
    insert into cameras (id, organization_id, site_id) values
      ('${cameraA}','${org}','${site}'), ('${cameraB}','${org}','${site}'),
      ('${foreignCamera}','${otherOrg}','${otherSite}'), ('${otherSiteCamera}','${org}','${sameOrgSite}');
    -- Deliberately inconsistent links. A link by itself must not authorize another store.
    insert into agent_cameras (agent_id, camera_id) select '${agent}',id from cameras;
    insert into agent_cameras (agent_id, camera_id) values ('${otherAgent}','${foreignCamera}');
    insert into camera_entitlements (camera_id, organization_id) select id, organization_id from cameras;
  `);
  await db.exec(migration);
  await db.exec("set role service_role");
}

test("Android Lite • isolamento, autorização por canal e ciclo do acesso", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await prepare(db);
  const defaults = { id: relay, org, site, agent, hash, port: setup.port, channels: mapping, ttl: "1 day", enabled: true, revision: 1 };
  function provision(input: Partial<typeof defaults> = {}) {
    const r = { ...defaults, ...input };
    return db.query(`insert into android_lite_relays
      (id, organization_id, site_id, agent_id, token_sha256, gateway_port, channels, enabled, expires_at, updated_by, revision)
      values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,now()+$9::interval,$10,$11)`,
    [r.id, r.org, r.site, r.agent, r.hash, r.port, JSON.stringify(r.channels), r.enabled, r.ttl, actor, r.revision]);
  }
  async function lease(channel: number | null, camera: string | null, status: unknown = null,
                       digest = hash, relayId = relay) {
    const row = await db.query<{ result: typeof setup | null }>(
      "select android_lite_lease($1::uuid,$2::text,$3::integer,$4::uuid,$5::jsonb) as result",
      [relayId, digest, channel, camera, status === null ? null : JSON.stringify(status)]);
    return row.rows[0].result;
  }
  const phone = () => lease(null, null, health);
  const configure = (channels: typeof mapping) => db.query(
    "update android_lite_relays set channels=$1::jsonb, revision=revision+1 where id=$2",
    [JSON.stringify(channels), relay]);
  async function decision(sql: string) {
    await db.exec("reset role; " + sql + "; set role service_role;");
  }

  await t.test("nega acesso direto de navegadores e mapeamentos entre lojas", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(db.query("select * from android_lite_relays"), /permission denied/);
      await assert.rejects(provision(), /permission denied/);
      await assert.rejects(phone(), /permission denied/);
    }
    await db.exec("set role service_role");
    for (const bad of [
      { org: otherOrg }, { site: otherSite }, { agent: otherAgent },
      // A disabled INSERT must never log a fictitious revocation in another tenant.
      { org: otherOrg, enabled: false }, { enabled: false }, { revision: 0 }, { revision: 2 },
      { channels: [{ ...first, cameraId: foreignCamera }] },
      { channels: [{ ...first, cameraId: otherSiteCamera }] },
      { channels: [{ ...first, stream: 0 }] }, { ttl: "-1 second" }, { ttl: "32 days" },
    ]) await assert.rejects(provision(bad), /lite_not_authorized/);
    for (const channels of [
      [first, { ...second, cameraId: cameraA }], [first, { ...second, channel: 1 }],
      [{ ...first, channel: 9 }], [{ ...first, stream: 3 }], [{ ...first, extra: "unapproved" }],
    ]) await assert.rejects(provision({ channels }), /lite_channels/);
    await assert.rejects(provision({port:17777}), /check constraint/);
    await assert.rejects(provision({ hash: "not-a-digest" }), /check constraint/);
    assert.equal((await db.query("select * from audit_logs")).rows.length, 0);
  });

  await t.test("provisiona uma única associação e só devolve os canais autorizados", async () => {
    await provision();
    await assert.rejects(provision({ id: id(42), hash: otherHash, port: 21777 }), /android_lite_agent/);
    await assert.rejects(provision({ id: id(43), org: otherOrg, site: otherSite, agent: otherAgent,
      hash: otherHash, channels: [{ ...first, cameraId: foreignCamera }] }), /android_lite_port/);
    assert.equal(await lease(null, null, health, otherHash), null);
    assert.equal(await lease(null, null, health, hash, id(49)), null);
    assert.equal(await lease(1, cameraB), null);
    assert.equal(await lease(5, cameraA), null);
    assert.equal(await lease(1, foreignCamera), null);
    assert.equal(await lease(1, null), null);
    assert.equal(await lease(null, cameraA), null);
    assert.equal(await lease(null, null), null);
    assert.equal(await lease(1, cameraA, health), null);
    assert.deepEqual(await lease(5, cameraB), { ...setup, channels: [setup.channels[1]] });
    assert.deepEqual((await db.query("select last_status from android_lite_relays")).rows, [{ last_status: null }]);
    assert.deepEqual(await phone(), setup);
    await lease(null, null, { ...health, pssKb: 26000 });
    assert.deepEqual((await db.query("select last_status from android_lite_relays")).rows, [{ last_status: health }]);
  });

  await t.test("revalida a identidade da VM, vínculo e direitos a cada renovação", async () => {
    for (const denied of ["platform='windows'", "android_private=true", "android_conventional=true", "status='disabled'"]) {
      await decision("update agents set " + denied);
      assert.equal(await phone(), null);
      await decision("update agents set platform='linux', android_private=false, android_conventional=false, status='online'");
    }
    const one = { ...setup, channels: [setup.channels[0]] };
    for (const [table, key, denied, restore] of [
      ["cameras", "id", "status='disabled'", "status='online'"],
      ["agent_cameras", "camera_id", "enabled=false", "enabled=true"],
      ["camera_entitlements", "camera_id", "enforcement_enabled=false", "enforcement_enabled=true"],
      ["camera_entitlements", "camera_id", "monitoring_allowed=false", "monitoring_allowed=true"],
      ["camera_entitlements", "camera_id", "capture_ends_at=now()-interval '1 second'", "capture_ends_at=null"],
    ]) {
      await decision(`update ${table} set ${denied} where ${key}='${cameraB}'`);
      assert.deepEqual(await phone(), one);
      assert.equal(await lease(5, cameraB), null);
      await decision(`update ${table} set ${restore} where ${key}='${cameraB}'`);
    }
    assert.deepEqual(await phone(), setup);
  });

  await t.test("pausa e retoma sem permitir mudança de identidade, segredo ou mapeamento", async () => {
    for (const change of [`token_sha256='${otherHash}'`, "gateway_port=21556", `site_id='${sameOrgSite}'`]) {
      await assert.rejects(db.query("update android_lite_relays set revision=revision+1," + change), /lite_immutable/);
    }
    await assert.rejects(db.query("update android_lite_relays set revision=revision+2"), /lite_immutable/);
    await assert.rejects(configure([{ ...first, channel: 5 }, { ...second, channel: 1 }]), /lite_immutable/);
    await configure([first, { ...second, stream: 0 }]);
    assert.deepEqual(await phone(), { ...setup, channels: [setup.channels[0]] });
    assert.equal(await lease(5, cameraB), null);
    await configure(mapping.map((c) => ({ ...c, stream: 0 })));
    assert.equal(await phone(), null);
    await decision("update camera_entitlements set monitoring_allowed=false");
    await assert.rejects(configure(mapping), /lite_not_authorized/);
    await decision("update camera_entitlements set monitoring_allowed=true");
    await configure(mapping);
    assert.deepEqual(await phone(), setup);
  });

  await t.test("expira, revoga sem reativação e audita apenas as mudanças confirmadas", async () => {
    await db.query("update android_lite_relays set revision=revision+1, expires_at=now()+interval '1 millisecond'");
    await delay(20);
    assert.equal(await phone(), null);
    assert.equal(await lease(1, cameraA), null);
    await db.query("update android_lite_relays set revision=revision+1, enabled=false");
    assert.equal(await phone(), null);
    await assert.rejects(db.query("update android_lite_relays set revision=revision+1, enabled=true"), /lite_immutable/);
    const rows = (await db.query<{ action: string; metadata: { revision: number } }>(
      "select action,metadata from audit_logs where entity_id=$1 and entity_type='android_lite_relay' " +
      "and actor_user_id=$2 and organization_id=$3 order by id", [relay, actor, org])).rows;
    assert.deepEqual(rows.map((r) => r.action), ["lite.provision", "lite.configure", "lite.configure",
      "lite.configure", "lite.configure", "lite.revoke"]);
    assert.deepEqual(rows.map((r) => r.metadata.revision), [1, 2, 3, 4, 5, 6]);
    assert.doesNotMatch(JSON.stringify(rows), /token|password|last_status|[a-f0-9]{64}/i);
  });

  await t.test("a nova instalação pode reutilizar a porta mas nunca a credencial antiga", async () => {
    const replacement = id(71);
    await assert.rejects(provision({ id: replacement }), /unique constraint/);
    await provision({ id: replacement, hash: otherHash });
    const newPhone = () => lease(null, null, health, otherHash, replacement);
    assert.deepEqual(await newPhone(), setup);
    assert.equal(await lease(null, null, health, hash, replacement), null);
    assert.equal(await lease(null, null, health, otherHash, relay), null);
    await db.query("update android_lite_relays set enabled=false, revision=revision+1 where id=$1", [replacement]);
    assert.equal(await newPhone(), null);
    assert.equal(await lease(1, cameraA, null, otherHash, replacement), null);
  });
});

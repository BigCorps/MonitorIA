import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { runTouchPaySetup } from "../src/touchpay/setup";
import { touchPayVault, type Preview } from "../src/touchpay/vault";
import type { TouchPayConnection } from "../src/touchpay/contract";

const day = "2025-02-14";
const scope = { userId: randomUUID(), organizationId: randomUUID(), siteId: randomUUID() };
const material = randomBytes(32).toString("base64");
const origin = "https://fixture.touchpay.market";
const token = "DEMO_PRIVATE_TOKEN";
const preview: Preview = {
  organizationId: scope.organizationId,
  siteId: scope.siteId,
  id: randomUUID(),
  revision: null,
  pointId: 1,
  machineBoxId: 20,
  localName: "Loja",
  summary: { day, saleCount: 1, lineCount: 1, unitCount: 2, totalCents: 730 },
};
const vault = touchPayVault(material, origin);

test("TouchPay credential and confirmation cannot move between accounts, stores or terminals", () => {
  const ciphertext = vault.seal(preview, token);
  assert.equal(vault.open(preview, ciphertext), token);
  assert.notEqual(ciphertext, vault.seal(preview, token));
  assert.ok(!ciphertext.includes(token));
  for (const change of [
    { organizationId: randomUUID() },
    { siteId: randomUUID() },
    { id: randomUUID() },
    { machineBoxId: 21 },
    { pointId: 2 },
  ]) {
    assert.throws(() => vault.open({ ...preview, ...change }, ciphertext));
  }
  assert.throws(() => touchPayVault(material, "https://example.touchpay.market").open(preview, ciphertext));
  assert.throws(() => touchPayVault("wrong", origin));
  assert.throws(() => vault.open(preview, ciphertext + "x"));
  const proof = vault.issue(scope.userId, preview, token, 1000);
  assert.ok(!Buffer.from(proof.split(".")[0]!, "base64url").toString().includes(token));
  assert.deepEqual(vault.verify(scope.userId, scope, token, proof, 1001), preview);
  for (const other of [
    { ...scope, userId: randomUUID() },
    { ...scope, siteId: randomUUID() },
    { ...scope, organizationId: randomUUID() },
  ])
    assert.equal(vault.verify(other.userId, other, token, proof, 1001), null);
  assert.equal(vault.verify(scope.userId, scope, token + "x", proof, 1001), null);
  assert.equal(vault.verify(scope.userId, scope, token, proof, 301000), null);
  assert.equal(vault.verify(scope.userId, scope, token, "a" + proof, 1001), null);
});

function form(data: Record<string, string>) {
  const f = new FormData();
  Object.entries({ siteId: scope.siteId, day, ...data }).forEach(([k, v]) => f.set(k, v));
  return f;
}

test("TouchPay setup verifies, confirms, rechecks and revokes without leaking credentials or customer data", async (t) => {
  const env = { TOUCHPAY_API_ORIGIN: origin, MONITORIA_TOUCHPAY_CREDENTIALS_KEY_B64: material };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous == null) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const connections: TouchPayConnection[] = [];
  let box = 20,
    writes = 0,
    calls = 0,
    encrypted = "",
    multi = false,
    empty = false,
    mismatch = false;
  const store = {
    connections: async () => connections,
    record: async (x: Preview, cipher: string | null) => {
      if (x.revision !== (connections[0]?.revision ?? null)) return false;
      connections[0] = {
        id: x.id,
        revision: randomUUID(),
        siteId: x.siteId,
        summary: x.summary,
        point: { id: x.pointId, machineBoxId: x.machineBoxId, localName: x.localName },
      };
      writes++;
      if (cipher) encrypted = cipher;
      return true;
    },
    credential: async () => encrypted,
    remove: async () => {
      connections.length = 0;
      return true;
    },
  };
  const page = (items: unknown[]) =>
    Response.json({
      items,
      totalPages: items.length ? 1 : 0,
      pageSize: 1000,
      pageIndex: 1,
      totalItems: items.length,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  const request: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
    const point = { id: 1, machineBoxId: box, localName: "Loja" };
    if (String(url).includes("pointsOfSale"))
      return Response.json(multi ? [point, { ...point, id: 2, machineBoxId: 21 }] : [point]);
    if (empty) return page([]);
    return String(url).includes("/totals")
      ? page([{ pointOfSaleId: 1, totalPaymentAmount: mismatch ? 9 : 7.3 }])
      : page([
          {
            uuid: randomUUID(),
            pointOfSaleId: 1,
            date: day + "T14:00:11-03:00",
            userInfo: { email: "PRIVATE" },
            paymentMethod: "Pix",
            paymentAmount: 7.3,
            items: [{ productId: 3, quantity: 2, price: 7.3 }],
          },
        ]);
  };
  const run = (data: Record<string, string>, s = scope) => runTouchPaySetup(form(data), s, store, request);
  const check = { intent: "check", bearer: token };
  multi = true;
  assert.equal((await run(check)).status, "choose");
  assert.equal((await run({ ...check, pointId: "9" })).status, "error");
  const review = await run({ ...check, pointId: "1" });
  assert.equal(review.status, "review");
  assert.deepEqual(review.summary, preview.summary);
  assert.doesNotMatch(JSON.stringify(review), /PRIVATE|email|userInfo/);
  assert.equal(writes, 0);
  const before = calls;
  const save = { intent: "save", bearer: token, proof: review.proof, confirmed: "yes" };
  for (const bad of [
    { confirmed: "no" },
    { day: "2025-02-15" },
    { bearer: "another" },
    { proof: "broken" },
  ] as Record<string, string>[])
    assert.equal((await run({ ...save, ...bad })).status, "error");
  assert.equal((await run(save, { ...scope, userId: randomUUID() })).status, "error");
  assert.equal((await run(save)).status, "saved");
  assert.equal((await run(save)).status, "error");
  assert.equal(calls, before);
  assert.equal(writes, 1);
  assert.ok(encrypted.startsWith("v1.") && !encrypted.includes(token));
  multi = false;
  const other = { ...scope, siteId: randomUUID() };
  assert.equal((await run({ ...check, siteId: other.siteId }, other)).status, "error");
  const again = { intent: "recheck", connectionId: connections[0]!.id, revision: connections[0]!.revision };
  box = 42;
  assert.equal((await run(again)).status, "error");
  box = 20;
  empty = true;
  assert.equal((await run(again)).status, "empty");
  empty = false;
  mismatch = true;
  assert.equal((await run(again)).status, "error");
  assert.equal(writes, 1);
  mismatch = false;
  assert.equal((await run(again)).status, "saved");
  assert.equal(writes, 2);
  assert.equal((await run(again)).status, "error");
  const remove = { ...again, intent: "remove", revision: connections[0]!.revision };
  assert.equal((await run(remove)).status, "error");
  assert.equal((await run({ ...remove, confirmRemoval: "yes" })).status, "removed");
  assert.equal(connections.length, 0);
});

test("TouchPay migration enforces service-only access, current membership, tenant/site, box and CAS", async () => {
  const db = new PGlite();
  const { userId: user, organizationId: org, siteId: site } = scope;
  const org2 = randomUUID(),
    site2 = randomUUID(),
    staff = randomUUID(),
    second = randomUUID();
  const cipher = vault.seal(preview, token);
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create table public.organizations(id uuid primary key);
      create table public.sites(id uuid primary key,organization_id uuid);
      create table public.organization_members(user_id uuid,organization_id uuid,role text);
      grant select,update on public.organization_members,public.sites to service_role;`);
    await db.exec(readFileSync("supabase/migrations/20261229211042_touchpay_setup.sql", "utf8"));
    await db.query("insert into auth.users values ($1),($2)", [user, staff]);
    await db.query("insert into organizations values ($1),($2)", [org, org2]);
    await db.query("insert into sites values ($1,$2),($3,$4),($5,$2)", [site, org, site2, org2, second]);
    await db.query(
      "insert into organization_members values ($1,$2,'owner'),($3,$2,'member'),($1,$4,'admin')",
      [user, org, staff, org2],
    );
    async function write(values: Record<string, unknown> = {}) {
      const args = {
        org,
        site,
        user,
        id: preview.id,
        revision: null,
        intent: "save",
        point: 1,
        box: 20,
        name: "Shop",
        cipher,
        day,
        sales: 1,
        lines: 1,
        units: 2,
        cents: 730,
        ...values,
      };
      return (
        await db.query<{ ok: boolean }>(
          "select public.touchpay_write_setup($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ok",
          Object.values(args),
        )
      ).rows[0]!.ok;
    }
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(db.query("select * from public.touchpay_connections"), /permission denied/);
      await assert.rejects(write(), /permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    assert.equal(await write({ site: site2 }), false);
    assert.equal(await write({ user: staff }), false);
    await assert.rejects(write({ cipher: "not_an_envelope" }), /check constraint/);
    assert.equal(await write(), true);
    assert.equal(await write(), false);
    assert.equal(await write({ site: second, id: randomUUID() }), false);
    assert.equal(await write({ site: second, id: randomUUID(), box: 21 }), true);
    assert.equal(await write({ org: org2, site: site2, id: randomUUID() }), true);
    const get = async () =>
      (
        await db.query<{ revision: string }>("select revision from touchpay_connections where id=$1", [
          preview.id,
        ])
      ).rows[0]?.revision;
    const revision = await get();
    assert.ok(revision);
    assert.equal(await write({ revision, box: 22 }), false);
    assert.equal(await write({ revision, site: second }), false);
    assert.equal(await write({ revision, intent: "recheck", cipher: null }), true);
    assert.equal(await write({ revision, intent: "remove" }), false);
    const fresh = await get();
    await db.exec(
      "reset role; update organization_members set role='member' where role='owner'; set role service_role",
    );
    assert.equal(await write({ revision: fresh, intent: "remove" }), false);
    await db.exec("reset role; update organization_members set role='owner'; set role service_role");
    assert.equal(await write({ revision: fresh, intent: "remove" }), true);
    assert.equal(await get(), undefined);
  } finally {
    await db.close();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { decryptVmpayApiKey, encryptVmpayApiKey, hasVmpayVault, parseVmpayApiKey } from "../src/vmpay/credentials";
const org = "00000000-0000-4000-8000-000000000001";
const otherOrg = "00000000-0000-4000-8000-000000000002";
const owner = "00000000-0000-4000-8000-000000000003";
const other = "00000000-0000-4000-8000-000000000004";
const key = randomBytes(32).toString("base64");
const sample = "SYNTHETIC_ONLY_TEST_KEY";

test("VMpay stores a fresh authenticated ciphertext scoped to one tenant and provider", () => {
  const envelope = encryptVmpayApiKey(org, sample, key);
  assert.doesNotMatch(envelope, /SYNTHETIC/);
  assert.notEqual(encryptVmpayApiKey(org, sample, key), envelope);
  assert.equal(decryptVmpayApiKey(org, envelope, key), sample);
  assert.throws(() => decryptVmpayApiKey(otherOrg, envelope, key));
  assert.throws(() => decryptVmpayApiKey(org, envelope, randomBytes(32).toString("base64")));
  const fields = envelope.split(".");
  const tag = Buffer.from(fields[2]!, "base64url");
  tag[0] = tag[0]! ^ 1;
  fields[2] = tag.toString("base64url");
  assert.throws(() => decryptVmpayApiKey(org, fields.join("."), key));
});

test("VMpay rejects malformed, oversized and non-string input and invalid vault key", () => {
  for (const bad of [null, {}, "", "a b", "a\nb", "a\u0000", "a\u200b", "x".repeat(2049)])
    assert.equal(parseVmpayApiKey(bad), null);
  assert.equal(parseVmpayApiKey(" " + sample + " "), sample);
  assert.equal(hasVmpayVault(key), true);
  assert.equal(hasVmpayVault(undefined), false);
  assert.equal(hasVmpayVault("bad-key"), false);
  assert.throws(() => encryptVmpayApiKey(org, sample, "invalid"));
});

test("VMpay migration restricts intake to opted-in tenant, role, and exact revision; direct client denied", async () => {
  const db = new PGlite();
  const cipher = encryptVmpayApiKey(org, sample, key);
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create table public.organizations(id uuid primary key);
      create table public.organization_members(user_id uuid, organization_id uuid, role text);
      grant select on public.organization_members to service_role;`);
    await db.exec(readFileSync("supabase/migrations/20261220011500_vmpay_credential_setup.sql", "utf8"));
    await db.query("insert into auth.users values ($1),($2)", [owner, other]);
    await db.query("insert into public.organizations values ($1),($2)", [org, otherOrg]);
    await db.query("insert into public.organization_members values ($1,$2,'owner'),($3,$4,'member')", [owner,org,other,otherOrg]);
    await db.query("insert into public.vmpay_credential_setup(organization_id,credential_intake_enabled) values ($1,true),($2,false)", [org,otherOrg]);
    const read = async (id = org) => (await db.query<{revision:string;configured:boolean;credential_ciphertext:string|null}>(
      "select revision,configured,credential_ciphertext from public.vmpay_credential_setup where organization_id=$1", [id])).rows[0]!;
    const initial=await read();
    const update = async (target:string, user:string, revision:string, value:string|null) =>
      (await db.query<{ok:boolean}>("select public.vmpay_write_credential_setup($1,$2,$3,$4) ok",[target,user,revision,value])).rows[0]!.ok;
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(db.query("select * from public.vmpay_credential_setup"), /permission denied/);
      await assert.rejects(update(org, owner, initial.revision, cipher), /permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    assert.equal(await update(org,other,initial.revision,cipher),false);
    assert.equal(await update(otherOrg,owner,(await read(otherOrg)).revision,cipher),false);
    assert.equal(await update(org,owner,initial.revision,"plaintext"),false);
    assert.equal(await update(org,owner,initial.revision,cipher),true);
    const saved=await read();
    assert.equal(saved.configured,true);
    assert.equal(saved.credential_ciphertext,cipher);
    assert.equal(await update(org,owner,initial.revision,null),false);
    await db.exec("reset role");
    await db.query("insert into public.organization_members values ($1,$2,'admin')",[owner, otherOrg]);
    await db.exec("set role service_role");
    assert.equal(await update(org,owner,saved.revision,null),false);
    await db.exec("reset role");
    await db.query("delete from public.organization_members where user_id=$1 and organization_id=$2",[owner,otherOrg]);
    await db.exec("set role service_role");
    assert.equal(await update(org,owner,saved.revision,null),true);
    assert.equal((await read()).credential_ciphertext,null);
    assert.equal((await read(otherOrg)).configured,false);
  } finally {
    await db.close();
  }
});

test("VMpay dashboard never selects the secret or takes tenant identity from form; fiscal collection not enabled", () => {
  const access = readFileSync("src/vmpay/setup-access.ts", "utf8");
  const action = readFileSync("app/dashboard/integrations/vmpay-actions.ts", "utf8");
  const card = readFileSync("app/dashboard/integrations/vmpay-card.tsx", "utf8");
  const form = readFileSync("app/dashboard/integrations/vmpay-form.tsx", "utf8");
  assert.match(access,/getClaims\(\)/);
  assert.match(access,/effective_mfa_required/);
  assert.match(access,/claims\.aal !== "aal2"/);
  assert.match(access,/memberships\.data\?\.length !== 1/);
  assert.match(access,/select\("configured,revision"\)/);
  assert.doesNotMatch(access,/select\([^\n]*credential_ciphertext/);
  assert.doesNotMatch(action,/form\.get\("(organization|user|tenant)/);
  assert.doesNotMatch(action,/\bfetch\(|console\.|agent_pdv_modules|decryptVmpayApiKey/);
  assert.match(action,/p_organization_id: scope\.organizationId/);
  assert.match(card,/scope\.organizationId !== organizationId/);
  assert.match(form,/type="password"/);
  assert.doesNotMatch(form,/defaultValue|credential_ciphertext/);
});

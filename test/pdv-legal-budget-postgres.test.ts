import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

/**
 * O único PostgreSQL deste teste é WASM local do GitHub Actions.
 * Nenhuma migration ou função é executada no Supabase conectado.
 */
test("orçamento global de leitura começa OFF e serializa reservas", async () => {
  const db = new PGlite();
  const orgA = "00000000-0000-4000-8000-000000000001";
  const orgB = "00000000-0000-4000-8000-000000000002";
  try {
    await db.exec([
      "create role anon;",
      "create role authenticated;",
      "create role service_role bypassrls;",
      "create schema auth;",
      "create schema private;",
      "create table auth.users(id uuid primary key);",
      "create table public.organizations(id uuid primary key);",
      "create table public.cameras(id uuid primary key, organization_id uuid references public.organizations(id));",
      "create table public.camera_profiles(id uuid primary key, camera_id uuid references public.cameras(id), organization_id uuid references public.organizations(id), is_active boolean);",
      "create table public.camera_zones(id uuid primary key, organization_id uuid references public.organizations(id), camera_profile_id uuid references public.camera_profiles(id));",
    ].join("\n"));
    for (const migration of [
      "20261015230000_pdv_legal_pilot_foundation_off.sql",
      "20261016040000_pdv_legal_global_read_budget_off.sql",
    ]) {
      await db.exec(readFileSync("supabase/migrations/" + migration, "utf8"));
    }
    await db.query("insert into public.organizations(id) values ($1),($2)", [orgA,orgB]);
    await db.query(
      "insert into public.pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) values($1,'SAMPLE-NOT-A-REAL-SECRET','written-authorization-placeholder')",
      [orgA]);
    const reserve=async(org:string)=> (await db.query<{allowed:boolean}>(
      "select public.pdv_legal_try_reserve_read_slot($1::uuid) as allowed", [org])).rows[0]?.allowed;
    assert.equal(await reserve(orgA),false,"sem orçamento habilitado = deny");
    assert.equal(await reserve(orgB),false,"sem conexão = deny");

    await db.query("insert into public.pdv_legal_read_budgets(organization_id) values($1)",[orgA]);
    assert.equal(await reserve(orgA),false,"default enabled false");
    await db.query("update public.pdv_legal_read_budgets set enabled=true where organization_id=$1",[orgA]);
    assert.equal(await reserve(orgA),true);
    assert.equal(await reserve(orgA),false,"não liberar duas consultas no mesmo segundo");
    await db.query("update public.pdv_legal_read_budgets set next_allowed_at=clock_timestamp()-interval '1 second' where organization_id=$1",[orgA]);
    assert.equal(await reserve(orgA),true,"reserva após intervalo");

    const p=await db.query<{
      anonymous_can_read:boolean; authenticated_can_read:boolean;
      service_can_read:boolean; anonymous_can_execute:boolean;
      service_can_execute:boolean; rls_enabled:boolean;
    }>(
      "select has_table_privilege('anon','public.pdv_legal_read_budgets','SELECT') as anonymous_can_read, "+
      "has_table_privilege('authenticated','public.pdv_legal_read_budgets','SELECT') as authenticated_can_read, "+
      "has_table_privilege('service_role','public.pdv_legal_read_budgets','SELECT') as service_can_read, "+
      "has_function_privilege('anon','public.pdv_legal_try_reserve_read_slot(uuid)','EXECUTE') as anonymous_can_execute, "+
      "has_function_privilege('service_role','public.pdv_legal_try_reserve_read_slot(uuid)','EXECUTE') as service_can_execute, "+
      "(select relrowsecurity from pg_class where oid='public.pdv_legal_read_budgets'::regclass) as rls_enabled");
    assert.deepEqual(p.rows[0],{
      anonymous_can_read:false,authenticated_can_read:false,service_can_read:true,
      anonymous_can_execute:false,service_can_execute:true,rls_enabled:true,
    });
  } finally {
    await db.close();
  }
});

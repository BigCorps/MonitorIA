import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

/**
 * PostgreSQL WASM isolado: nunca conecta Supabase nem aplica migration remota.
 * Confere parsing SQL, isolamento do tenant, chaves compostas e status OFF.
 */
test("migrations PDV Legal criam estrutura OFF e rejeitam vínculos de outra empresa", async () => {
  const db = new PGlite();
  const orgA = "00000000-0000-4000-8000-000000000001";
  const orgB = "00000000-0000-4000-8000-000000000002";
  const camera = "00000000-0000-4000-8000-000000000010";
  const profile = "00000000-0000-4000-8000-000000000020";
  const zone = "00000000-0000-4000-8000-000000000030";
  try {
    const setup = [
      "create role anon;",
      "create role authenticated;",
      "create role service_role;",
      "create schema auth;",
      "create schema private;",
      "create table auth.users(id uuid primary key);",
      "create table public.organizations(id uuid primary key);",
      "create table public.cameras(id uuid primary key, organization_id uuid not null references public.organizations(id));",
      "create table public.camera_profiles(id uuid primary key, camera_id uuid not null references public.cameras(id), organization_id uuid not null references public.organizations(id), is_active boolean not null);",
      "create table public.camera_zones(id uuid primary key, organization_id uuid not null references public.organizations(id), camera_profile_id uuid not null references public.camera_profiles(id));",
    ].join("\n");
    await db.exec(setup);
    await db.exec(readFileSync(
      "supabase/migrations/20261015230000_pdv_legal_pilot_foundation_off.sql", "utf8"));
    await db.exec(readFileSync(
      "supabase/migrations/20261016020000_pdv_legal_minimal_storage_off.sql", "utf8"));

    const rls = await db.query<{ relname: string; relrowsecurity: boolean }>(
      "select relname,relrowsecurity from pg_class where relname like 'pdv_legal_%' and relkind='r'");
    assert.ok(rls.rows.length >= 6);
    assert.ok(rls.rows.every(row => row.relrowsecurity));
    const access = await db.query<{
      anonymous_can_read: boolean;
      signed_in_can_read: boolean;
      worker_can_read: boolean;
      worker_can_invoke_guard: boolean;
    }>(
      "select has_table_privilege('anon','public.pdv_legal_sale_records','SELECT') as anonymous_can_read, " +
      "has_table_privilege('authenticated','public.pdv_legal_sale_records','SELECT') as signed_in_can_read, " +
      "has_table_privilege('service_role','public.pdv_legal_sale_records','SELECT') as worker_can_read, " +
      "has_function_privilege('service_role','private.validate_pdv_legal_camera_binding()','EXECUTE') as worker_can_invoke_guard"
    );
    assert.deepEqual(access.rows[0],{
      anonymous_can_read:false, signed_in_can_read:false,
      worker_can_read:true, worker_can_invoke_guard:true,
    });


    await db.query("insert into public.organizations(id) values ($1),($2)",[orgA,orgB]);
    await db.query("insert into public.cameras(id,organization_id) values($1,$2)",[camera,orgA]);
    await db.query(
      "insert into public.camera_profiles(id,camera_id,organization_id,is_active) values($1,$2,$3,true)",
      [profile,camera,orgA]);
    await db.query("insert into public.camera_zones(id,organization_id,camera_profile_id) values($1,$2,$3)",[zone,orgA,profile]);
    await db.query(
      "insert into public.pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) values($1,$2,$3)",
      [orgA,"PLACEHOLDER-CIPHERTEXT-NEVER-REAL", "written-authorization-placeholder"]);
    await db.query(
      "insert into public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id) values($1,$2,'37651','1',$3)",
      [orgA,camera,zone]);
    await assert.rejects(
      () => db.query("insert into public.pdv_legal_camera_bindings(organization_id,camera_id,branch_code,terminal_id,zone_id) values($1,$2,'37651','2',$3)",[orgB,camera,zone]),
      /pdv_camera_scope_invalid/);

    await db.query(
      "insert into public.pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id,registered_units,cancelled_units) values($1,'37651','1','SALE-A',2,1)",[orgA]);
    await db.query(
      "insert into public.pdv_legal_sale_items(organization_id,branch_code,terminal_id,sale_id,line_position,quantity) values($1,'37651','1','SALE-A',0,2)",[orgA]);
    await assert.rejects(
      () => db.query("insert into public.pdv_legal_sale_items(organization_id,branch_code,terminal_id,sale_id,line_position,quantity) values($1,'37651','1','SALE-A',1,1)",[orgB]),
      /foreign key|violates/i);
    await assert.rejects(
      () => db.query("insert into public.pdv_legal_sync_checkpoints(organization_id,branch_code,status) values($1,'37651','running')",[orgA]),
      /check constraint|violates/i);
    await assert.rejects(
      () => db.query("insert into public.pdv_legal_sync_batches(organization_id,branch_code,window_from,window_to,state) values($1,'37651',now(),now()+interval '1 hour','running')",[orgA]),
      /check constraint|violates/i);

    const columns = await db.query<{column_name:string}>(
      "select column_name from information_schema.columns where table_name like 'pdv_legal_%'");
    assert.equal(columns.rows.some(row => /cartao|cliente|cpf|payload|fiscal|motivo/i.test(row.column_name)),false);
  } finally {
    await db.close();
  }
});

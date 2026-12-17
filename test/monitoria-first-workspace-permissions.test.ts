import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { firstOnboardingWorkspaceId } from "../src/lib/first-onboarding-workspace";

test("first workspace: actual authenticated column grants permit only the owner's deterministic UUID or regular v4", async () => {
  const db = new PGlite();
  const owner = "a0000000-0000-4000-8000-000000000001";
  const other = "a0000000-0000-4000-8000-000000000002";
  const id = firstOnboardingWorkspaceId(owner);
  const otherId = firstOnboardingWorkspaceId(other);
  const denied = (error: unknown) => (error as { code?: string }).code === "42501";
  const insert = (workspaceId: string, slug: string, creator = owner) =>
    db.query("INSERT INTO public.organizations(id,name,slug,created_by) VALUES($1,'Empresa',$2,$3) RETURNING id",[workspaceId,slug,creator]);
  try {
    // Reproduce the restrictive grants that the previous concurrency test
    // omitted. This fixture models the UUID extension for two known names;
    // production separately verifies the real extension against the app hash.
    await db.exec(`
      CREATE ROLE authenticated; CREATE ROLE anon;
      CREATE SCHEMA auth; CREATE SCHEMA extensions;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('test.owner',true),'')::uuid
      $$;
      CREATE FUNCTION extensions.uuid_generate_v5(ns uuid, n text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE
          WHEN ns='6ba7b811-9dad-11d1-80b4-00c04fd430c8'::uuid AND n='https://monitoria.cam/onboarding/first-workspace/v1/${owner}' THEN '${id}'::uuid
          WHEN ns='6ba7b811-9dad-11d1-80b4-00c04fd430c8'::uuid AND n='https://monitoria.cam/onboarding/first-workspace/v1/${other}' THEN '${otherId}'::uuid
          ELSE NULL END
      $$;
      GRANT USAGE ON SCHEMA auth, extensions TO authenticated;
      CREATE TABLE public.organizations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, slug text UNIQUE NOT NULL, created_by uuid NOT NULL, plan_code text NOT NULL DEFAULT 'basic');
      ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
      CREATE POLICY organizations_insert_self ON public.organizations FOR INSERT TO authenticated WITH CHECK (created_by=(SELECT auth.uid()));
      CREATE POLICY organizations_select_member ON public.organizations FOR SELECT TO authenticated USING (created_by=(SELECT auth.uid()));
      GRANT SELECT ON public.organizations TO authenticated;
      GRANT INSERT(name,slug,created_by) ON public.organizations TO authenticated;
    `);
    await db.query("SELECT set_config('test.owner',$1,false)",[owner]);
    await db.exec("SET ROLE authenticated");
    await assert.rejects(insert(id,"pre-fix"), denied);
    await db.exec("RESET ROLE");
    await db.exec(readFileSync("supabase/migrations/20261217133553_monitoria_first_workspace_id_insert.sql","utf8"));
    await db.exec("SET ROLE authenticated");
    await assert.rejects(insert(otherId,"foreign-id"), denied);
    await assert.rejects(insert(id,"foreign-owner",other), denied);
    await assert.rejects(insert("00000000-0000-0000-0000-000000000000","nil-id"), denied);
    const result = await insert(id,"valid-first");
    assert.deepEqual(result.rows,[{id}]);
    const regular = await db.query<{id:string}>("INSERT INTO public.organizations(name,slug,created_by) VALUES('Segunda','normal',$1) RETURNING id",[owner]);
    assert.match(regular.rows[0]!.id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await assert.rejects(db.query("INSERT INTO public.organizations(name,slug,created_by,plan_code) VALUES('Empresa','custom-plan',$1,'premium')",[owner]),denied);
    await db.exec("RESET ROLE; SET ROLE anon");
    await assert.rejects(insert(otherId,"anonymous"),denied);
    await db.exec("RESET ROLE");
  } finally { await db.close(); }
});

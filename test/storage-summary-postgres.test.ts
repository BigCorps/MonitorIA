import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

test("storage summary preserves RLS, scopes aggregation and excludes deleted rows", async () => {
  const db = new PGlite();
  const org = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const cam = "33333333-3333-4333-8333-333333333333";
  try {
    await db.exec(`create schema private; create role anon; create role authenticated;
      create function private.is_org_member(id uuid) returns boolean language sql as $$ select id::text=current_setting('test.org',true) $$;
      create function public.current_dashboard_context(p_receipt uuid default null) returns jsonb language plpgsql as $$ begin if current_setting('test.mfa',true)='false' then raise exception 'authentication_required'; end if; return '{}'::jsonb; end $$;
      create table cameras(id uuid,name text,organization_id uuid);
      create table events(camera_id uuid,organization_id uuid,started_at timestamptz,deleted_at timestamptz,expires_at timestamptz default null);
      create table storage_assets(camera_id uuid,organization_id uuid,retention_class text,byte_size bigint,expires_at timestamptz,captured_at timestamptz,deleted_at timestamptz,status text default 'ready');
      create function resolve_camera_entitlement(id uuid) returns table(access_source text,plan_code text,metadata_retention_days int,long_term_keyframes int,temporary_frame_days int,clip_enabled boolean,clip_retention_days int) language sql as $$ select 'subscription','basic',365,1,1,false,0 $$;
      grant usage on schema private to authenticated;
      grant select on cameras,events,storage_assets to authenticated;
      alter table cameras enable row level security; alter table events enable row level security; alter table storage_assets enable row level security;
      create policy org_cameras on cameras to authenticated using(private.is_org_member(organization_id));
      create policy org_events on events to authenticated using(private.is_org_member(organization_id));
      create policy org_assets on storage_assets to authenticated using(private.is_org_member(organization_id));
      insert into cameras values('${cam}','Entrada','${org}'),('${other}','Outra organização','${other}');
      insert into events(camera_id,organization_id,started_at,deleted_at) values('${cam}','${org}',now(),null),('${cam}','${org}',now(),now()),('${other}','${other}',now(),null);
      insert into storage_assets(camera_id,organization_id,retention_class,byte_size,expires_at,captured_at,deleted_at) values('${cam}','${org}','long_term',100,null,now(),null),('${cam}','${org}','temporary',20,now()+interval '1 day',now(),null),('${cam}','${org}','clip',200,null,now(),null),('${cam}','${org}','clip',999,null,now(),now()),('${other}','${other}','clip',9999,null,now(),null);
    `);
    await db.exec(`insert into events(camera_id,organization_id,started_at,expires_at) values('${cam}','${org}',now()-interval '2 days',now()-interval '1 day');
      insert into storage_assets(camera_id,organization_id,retention_class,byte_size,status) values('${cam}','${org}','clip',12345,'failed');`);
    await db.exec(readFileSync(new URL("../supabase/migrations/20261021175010_dashboard_storage_summary.sql", import.meta.url), "utf8"));
    await db.exec(`set role authenticated; set test.org='${org}';`);
    const result = await db.query<{ value: any[] }>("select dashboard_storage_usage($1) as value", [org]);
    assert.equal(result.rows[0].value.length, 1);
    const row = result.rows[0].value[0];
    assert.equal(row.retained_events, 1);
    assert.equal(row.total_bytes, 320);
    assert.equal(row.clip_assets, 1);
    await assert.rejects(db.query("select dashboard_storage_usage($1)", [other]), /not_authorized/);
    await db.exec("set test.mfa='false';");
    await assert.rejects(db.query("select dashboard_storage_usage($1)", [org]), /authentication_required/);
    await db.exec("set test.mfa='true';");
    await db.exec("set role anon;");
    await assert.rejects(db.query("select dashboard_storage_usage($1)", [org]), /permission denied/);
  } finally { await db.close(); }
});

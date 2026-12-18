import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const fixture = `
create role anon;
create role authenticated;
create role service_role bypassrls;
create role monitoria_mcp_readonly;
create schema auth;
create schema storage;
create table auth.users(id uuid primary key);
create table storage.buckets(id text,public boolean);
create table storage.objects(bucket_id text,name text,metadata jsonb,version text);
create table organization_members(organization_id uuid,user_id uuid,role text,created_at timestamptz default now());
create table sites(id uuid,organization_id uuid,pdv_legal_branch_code text);
create table cameras(id uuid,organization_id uuid,site_id uuid,pairing_status text);
create table camera_entitlements(camera_id uuid,organization_id uuid,plan_code text,monitoring_allowed boolean,
 clip_enabled boolean,access_source text,capture_ends_at timestamptz,grace_ends_at timestamptz,period_ends_at timestamptz);
create table events(id uuid,organization_id uuid,site_id uuid,camera_id uuid,started_at timestamptz,ended_at timestamptz,
 expires_at timestamptz,deleted_at timestamptz);
create table storage_assets(id uuid,event_id uuid,organization_id uuid,camera_id uuid,storage_path text,bucket text,
 mime_type text,byte_size bigint,content_sha256 text,status text,kind text,expires_at timestamptz,deleted_at timestamptz);
create table pdv_sale_clips(id uuid,organization_id uuid,camera_id uuid,branch_code text,terminal_id text,sale_id text,
 zone_id uuid,analysis_zone_id uuid,part_index int,part_count int,requested_start_at timestamptz,requested_end_at timestamptz,
 status text,expires_at timestamptz,byte_size int,content_sha256 text,local_module_id uuid,agent_id uuid);
create table agent_pdv_modules(id uuid,organization_id uuid,site_id uuid,agent_id uuid,branch_code text,enabled boolean,
 paused boolean,activated_at timestamptz,sales_visible_from timestamptz,provider text);
create table agent_pdv_receipts(module_id uuid,terminal_id text,sale_id text,receipt jsonb,sale_received_at timestamptz,received_at timestamptz);
create table agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid);
create table agent_cameras(camera_id uuid,agent_id uuid,enabled boolean);
create table agents(id uuid,organization_id uuid,site_id uuid,status text);
create table pdv_temporal_gates(organization_id uuid,enabled boolean);
create table pdv_legal_sale_records(organization_id uuid,branch_code text,terminal_id text,sale_id text,opened_at timestamptz,received_at timestamptz,
 synced_at timestamptz,reversed_at timestamptz,is_reversed boolean,total_amount numeric,has_payment_record boolean,
 registered_units numeric,cancelled_units numeric,cancelled_amount numeric);
create table pdv_legal_sale_items(organization_id uuid,branch_code text,terminal_id text,sale_id text,line_position int,product_code text,
 product_name text,quantity numeric,is_cancelled boolean,moved_at timestamptz,cancelled_at timestamptz);
create table pdv_legal_connections(organization_id uuid,status text);
create table pdv_legal_read_budgets(organization_id uuid,enabled boolean);
create table pdv_legal_sync_checkpoints(organization_id uuid,branch_code text,status text);
create table pdv_legal_camera_bindings(organization_id uuid,branch_code text,terminal_id text,camera_id uuid,zone_id uuid,status text);
create table pdv_legal_official_branches(organization_id uuid,branch_code text,site_id uuid,status text,terminal_ids text[]);
create table pdv_customer_visibility_floors(organization_id uuid,visible_from timestamptz);
grant usage on schema storage to service_role;
grant select on all tables in schema storage,public to service_role;
`;

test("Postgres isolado • vínculo completo, arquivos privados, escopo, cupom e paginação", async () => {
  const db = new PGlite();
  const [org, site, cam, user, event, zone, mod, agent, other] = Array.from(
    { length: 9 },
    (_, i) => "10000000-0000-4000-8000-00000000000" + i,
  );
  const path = [org, cam, "2026/12/16", event, "clip.mp4"].join("/");
  try {
    await db.exec(fixture);
    await db.exec(
      readFileSync(
        "supabase/migrations/20261218002353_private_video_audit.sql",
        "utf8",
      ),
    );
    await db.exec(
      readFileSync(
        "supabase/migrations/20261218010158_video_audit_review_order.sql",
        "utf8",
      ),
    );
    await db.exec(
      readFileSync(
        "supabase/migrations/20261218011121_video_audit_rotating_refresh.sql",
        "utf8",
      ),
    );
    await db.exec(`
   insert into auth.users values('${user}');
   insert into organization_members values('${org}','${user}','owner');
   insert into sites values('${site}','${org}','1');
   insert into cameras values('${cam}','${org}','${site}','paired');
   insert into camera_entitlements values('${cam}','${org}','intensive',true,true,'subscription',null,null,now()+interval '1 day');
   insert into video_audit_sessions(user_id,client_id,registration_hash,cameras,challenge,token_hash)
    values('${user}','test',repeat('b',64),'[{"org":"${org}","site":"${site}","camera":"${cam}"}]','s256','ok');
   insert into storage.buckets values('event-clips',false),('pdv-sale-clips',false);
   insert into events values('${event}','${org}','${site}','${cam}','2026-12-16 12:00Z','2026-12-16 12:05Z',now()+interval '1 day',null);
   insert into storage_assets values(gen_random_uuid(),'${event}','${org}','${cam}','${path}','event-clips','video/mp4',1234,
      repeat('a',64),'ready','preserved_clip',now()+interval '1 day',null);
   insert into storage.objects values('event-clips','${path}','{"size":1234,"mimetype":"video/mp4","cacheControl":"no-cache"}','v1');
   insert into pdv_sale_clips select gen_random_uuid(),'${org}','${cam}','1','T','S','${zone}',null,i,103,
      now()-interval '1 hour',now(),'ready',now()+interval '1 hour',1234,repeat('b',64),null,null from generate_series(0,102) i;
   insert into storage.objects select 'pdv-sale-clips',concat('${org}/${cam}/',id,'.mp4'),'{"size":1234,"mimetype":"video/mp4","cacheControl":"no-cache"}','v2' from pdv_sale_clips;
   insert into pdv_legal_camera_bindings values('${org}','1','T','${cam}','${zone}','draft');
   insert into pdv_legal_connections values('${org}','paused');
   insert into pdv_legal_read_budgets values('${org}',true);
   insert into pdv_legal_sync_checkpoints values('${org}','1','enabled');
   insert into pdv_legal_sale_records values('${org}','1','T','S',now(),now(),now(),null,false,12,true,1,0,0);
   insert into pdv_legal_sale_items values('${org}','1','T','S',0,'A','produto',1,false,now(),null);
   set role service_role;
  `);
    const query = async (kind = "event", opt: Record<string, unknown> = {}) => {
      const params = {
        digest: "ok",
        org,
        site,
        cam,
        kind,
        from: null,
        to: null,
        after: null,
        limit: 100,
        file: null,
        event: null,
        branch: null,
        terminal: null,
        sale: null,
        fiscal: false,
        legacy: '[{"code":"1","terminalIds":["T"]}]',
        local: true,
        official: true,
        audit: event,
        actor: "codex",
        note: null,
        sha: null,
        ...opt,
      };
      const values = Object.values(params);
      return (
        await db.query<{ file_id: string; object_name: string; fiscal: any }>(
          `select * from video_audit_files_v2(${values.map((_, i) => "$" + (i + 1)).join(",")})`,
          values,
        )
      ).rows;
    };
    assert.equal((await query())[0].object_name, path);
    for (const opt of [
      { digest: "invalid" },
      { org: other },
      { site: other },
      { cam: other },
      { event: other },
      { file: other },
      { from: "2026-12-17 03:00Z" },
    ])
      assert.equal((await query("event", opt)).length, 0);
    const asset = (await query())[0].file_id;
    await db.exec(
      `begin;reset role;update storage.objects set metadata=metadata-'cacheControl'; set role service_role`,
    );
    assert.deepEqual(await query("event", { file: asset }), []);
    await db.exec("rollback");
    const first = await query("sale", {
      branch: "1",
      terminal: "T",
      sale: "S",
    });
    assert.equal(first.length, 100);
    assert.equal(first[0].fiscal, null);
    const rest = await query("sale", { after: first[99].file_id });
    assert.equal(new Set([...first, ...rest].map((f) => f.file_id)).size, 103);
    const fiscal = { file: first[0].file_id, fiscal: true };
    const visual = {
      file: first[0].file_id,
      note: "e".repeat(64),
      sha: "b".repeat(64),
    };
    assert.deepEqual(await query("sale", fiscal), []);
    assert.deepEqual(await query("sale", visual), []);
    async function reviewParts(audit: string) {
      await db.exec(`insert into video_audit_transfers(audit_id,agent,user_id,client_id,organization_id,site_id,camera_id,
       bucket,file_id,sha256,expected_bytes,object_version,outcome,acknowledged_at,reported_bytes)
       select '${audit}','codex','${user}','test','${org}','${site}','${cam}','pdv-sale-clips',id,content_sha256,1234,'v2','verified',now(),1234
       from pdv_sale_clips`);
      assert.deepEqual(await query("sale", { ...fiscal, audit }), []);
      assert.equal((await query("sale", { ...visual, audit })).length, 1);
      assert.deepEqual(
        await query("sale", { ...visual, audit, note: "a".repeat(64) }),
        [],
      );
      assert.deepEqual(await query("sale", { ...fiscal, audit }), []);
      for (const row of [...first, ...rest])
        assert.equal(
          (await query("sale", { ...visual, file: row.file_id, audit })).length,
          1,
        );
    }
    await reviewParts(event);
    for (const patch of [
      { audit: null },
      { audit: other },
      { actor: "claude" },
    ])
      assert.deepEqual(await query("sale", { ...fiscal, ...patch }), []);
    for (const change of [
      "update storage.objects set version='v3'",
      "delete from pdv_sale_clips where part_index=102",
      "update pdv_sale_clips set expires_at=now() where part_index=5",
    ]) {
      await db.exec(
        "begin; reset role; " + change + "; set role service_role;",
      );
      assert.deepEqual(await query("sale", fiscal), []);
      await db.exec("rollback");
    }
    await db.exec("update video_audit_sessions set token_hash='renewed'");
    assert.deepEqual(await query("sale", fiscal), []);
    assert.equal(
      (await query("sale", { ...fiscal, digest: "renewed" })).length,
      1,
    );
    await db.exec("update video_audit_sessions set token_hash='ok'");
    assert.equal(
      (await query("sale", { file: first[0].file_id, fiscal: true }))[0].fiscal
        .items[0].name,
      "produto",
    );
    assert.equal((await query("sale", { legacy: "[]" })).length, 0);
    assert.equal((await query("sale", { official: false })).length, 0);
    for (const [kind, change] of [
      ["event", "update events set deleted_at=now()"],
      ["event", "update events set expires_at=now()"],
      ["event", "update storage_assets set expires_at=now()"],
      ["event", "update storage_assets set deleted_at=now()"],
      ["event", "update storage_assets set status='failed'"],
      ["event", "update storage_assets set storage_path='elsewhere'"],
      ["event", "update storage.objects set metadata='{}'"],
      ["event", "update storage.buckets set public=true"],
      ["event", "update video_audit_sessions set revoked_at=now()"],
      ["event", "update video_audit_sessions set expires_at=now()"],
      ["event", "update organization_members set role='viewer'"],
      ["event", "update camera_entitlements set clip_enabled=false"],
      ["event", "update cameras set pairing_status='unpaired'"],
      ["event", `update events set site_id='${other}'`],
      [
        "sale",
        "update pdv_legal_camera_bindings set zone_id=gen_random_uuid()",
      ],
      ["sale", "delete from pdv_legal_sale_records"],
      ["sale", "update pdv_sale_clips set status='unavailable'"],
      ["sale", "update pdv_sale_clips set expires_at=now()"],
      [
        "sale",
        "insert into pdv_customer_visibility_floors select organization_id,now()+interval '1 day' from sites",
      ],
    ]) {
      await db.exec(
        "begin; reset role; " + change + "; set role service_role;",
      );
      assert.equal((await query(kind)).length, 0, change);
      await db.exec("rollback");
    }
    await db.exec(`reset role;
    update pdv_sale_clips set local_module_id='${mod}',agent_id='${agent}';
    insert into agent_pdv_modules values('${mod}','${org}','${site}','${agent}','1',true,false,now()-interval '1 day',null,'syndata');
    insert into agent_pdv_terminals values('${mod}','T','${cam}','${zone}');
    insert into agents values('${agent}','${org}','${site}','online');
    insert into agent_cameras values('${cam}','${agent}',true);
    insert into pdv_temporal_gates values('${org}',true);
    insert into agent_pdv_receipts values('${mod}','T','S','{"totalAmount":42,"private":"hidden","fiscalDetails":{"items":[{"name":"A"}]}}',now(),now());
    set role service_role;`);
    assert.deepEqual(await query("sale", fiscal), []);
    await reviewParts(other);
    const local = (await query("sale", { ...fiscal, audit: other }))[0].fiscal;
    assert.equal(local.total, 42);
    assert.equal(local.private, undefined);
    assert.equal((await query("sale", { local: false })).length, 0);
    await db.exec(
      "reset role; update agent_pdv_modules set paused=true;set role service_role",
    );
    assert.equal((await query("sale")).length, 0);
    await db.query(
      `insert into video_audit_transfers(id,audit_id,agent,user_id,client_id,organization_id,site_id,camera_id,
    bucket,file_id,sha256,expected_bytes,usd_per_gb)
    values($1,$2,'codex',$3,'test',$4,$5,$6,'event-clips',$7,repeat('a',64),1234,0.09)`,
      [agent, mod, user, org, site, cam, other],
    );
    const ack = async (
      actor = "codex",
      bytes = 1234,
      hash = "a".repeat(64),
      digest = "ok",
      audit = mod,
    ) =>
      (
        await db.query<{ ok: boolean }>(
          "select video_audit_ack_v1($1,$2,$3,$4,'verified',$5,$6) ok",
          [digest, agent, audit, actor, bytes, hash],
        )
      ).rows[0].ok;
    assert.equal(await ack("claude"), false);
    assert.equal(await ack("codex", 12), false);
    assert.equal(await ack("codex", 1234, "different"), false);
    assert.equal(await ack("codex", 1234, undefined, "wrong"), false);
    assert.equal(await ack("codex", 1234, undefined, "ok", other), false);
    assert.equal(await ack(), true);
    assert.equal(await ack(), true);
    const usage = (
      await db.query<{ n: number; usd: number }>(
        "select sum(reported_bytes)::int n,sum(estimated_egress_usd)::float usd from video_audit_transfers where bucket='event-clips'",
      )
    ).rows[0];
    assert.equal(usage.n, 1234);
    assert.equal(usage.usd, 0.00000011106);
    const summary = async (actor: string) =>
      (
        await db.query<{ stats: any }>(
          "select video_audit_usage_v1('ok',$1,$2,$3,$4,$5) stats",
          [mod, actor, org, site, cam],
        )
      ).rows[0].stats;
    assert.equal((await summary("claude")).verified_downloads, 0);
    assert.equal((await summary("codex")).measured_bytes, 1234);
    await db.query(
      `insert into video_audit_transfers(audit_id,agent,user_id,client_id,organization_id,site_id,camera_id,
    bucket,file_id,sha256,expected_bytes)
    values($1,'codex',$2,'test',$3,$4,$5,'event-clips',$6,repeat('a',64),1234)`,
      [mod, user, org, site, cam, other],
    );
    const stats = await summary("codex");
    assert.equal(stats.repeated_issues, 1);
    assert.equal(stats.unacknowledged, 1);
    assert.equal(stats.estimated_measured_egress_usd, 0.00000011106);
    await db.exec(`insert into video_audit_transfers(id,audit_id,agent,user_id,client_id,organization_id,site_id,camera_id,
       bucket,file_id,sha256,expected_bytes,resume_from) values
       ('${zone}','${mod}','codex','${user}','test','${org}','${site}','${cam}','event-clips','${other}',repeat('a',64),1234,400)`);
    const suffix = async (n: number) =>
      (
        await db.query<{ ok: boolean }>(
          "select video_audit_ack_v1('ok',$1,$2,'codex','verified',$3,repeat('a',64)) ok",
          [zone, mod, n],
        )
      ).rows[0].ok;
    assert.equal(await suffix(1234), false);
    assert.equal(await suffix(834), true);
    assert.equal(await suffix(834), true);
    assert.equal((await summary("codex")).measured_bytes, 2068);
    await db.exec(`insert into video_audit_sessions(user_id,client_id,registration_hash,cameras,challenge,token_hash,refresh_hash,expires_at,renewal_until)
    values('${user}','test',repeat('b',64),'[{"org":"${org}","site":"${site}","camera":"${cam}"}]','s256','expired',repeat('a',64),now()-interval '1 minute',now()+interval '1 day')`);
    const rotate = async (
      old = "a",
      next = "c",
      client = "test",
      fingerprint = "b",
    ) =>
      (
        await db.query<{ replayed: boolean }>(
          "select * from video_audit_rotate_v1($1,$2,$3,$4,$5)",
          [
            client,
            fingerprint.repeat(64),
            old.repeat(64),
            next.repeat(64),
            "d".repeat(64),
          ],
        )
      ).rows;
    assert.deepEqual(await rotate("a", "c", "other"), []);
    assert.deepEqual(await rotate("a", "c", "test", "a"), []);
    assert.equal((await rotate())[0].replayed, false);
    assert.equal((await query("event", { digest: "d".repeat(64) })).length, 1);
    assert.equal((await rotate())[0].replayed, true);
    assert.deepEqual(await rotate("c", "e"), []);
    assert.equal((await query("event", { digest: "d".repeat(64) })).length, 0);
    assert.equal((await query()).length, 1);
    await db.exec("update video_audit_sessions set revoked_at=now()");
    assert.equal(await ack(), false);
    for (const role of ["anon", "authenticated", "monitoria_mcp_readonly"]) {
      await db.exec("reset role; set role " + role);
      await assert.rejects(
        db.query("select * from video_audit_visual_reviews"),
        /permission denied/,
      );
      await assert.rejects(rotate(), /permission denied/);
      await assert.rejects(ack(), /permission denied/);
      await assert.rejects(
        db.query("select * from video_audit_transfers"),
        /permission denied/,
      );
      await assert.rejects(query(), /permission denied/);
      await assert.rejects(
        db.query("select * from video_audit_sessions"),
        /permission denied/,
      );
      await assert.rejects(
        db.query("select * from video_audit_scope_v1('ok')"),
        /permission denied/,
      );
    }
  } finally {
    await db.close();
  }
});

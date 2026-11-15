import test from "node:test";
import assert from "node:assert/strict";
import { assistedDb, uuid } from "./support/cloud-assisted-db.js";

test("real SQL: authorization, RLS, idempotency, dedicated pairing, isolation, readiness, fraud and conversion continuity", async () => {
  const db = await assistedDb();
  try {
    const create = async (
      actor = uuid(1),
      site = uuid(100),
      key = uuid(300),
      protocol = "rtsp",
    ) =>
      (
        await db.query<{ r: Record<string, any> }>(
          "select public.request_cloud_assisted_onboarding($1,$2,'cloud_assisted',$3,$4) r",
          [actor, site, protocol, key],
        )
      ).rows[0].r;
    await assert.rejects(() => create(uuid(2)), /not_authorized/);
    await assert.rejects(() => create(uuid(4)), /not_authorized/);
    const r = await create();
    assert.equal(r.state, "aguardando");
    assert.equal((await create()).id, r.id);
    await assert.rejects(
      () => create(uuid(1), uuid(100), uuid(300), "rtmp"),
      /idempotency_conflict/,
    );
    await assert.rejects(
      () => create(uuid(1), uuid(100), uuid(301)),
      /active_request_exists/,
    );
    const other = await create(uuid(2), uuid(200), uuid(300));
    assert.notEqual(other.id, r.id);
    // Direct Data API role cannot write, invoke service RPCs or inspect another org.
    await db.exec(
      `select set_config('test.user','${uuid(1)}',false); set role authenticated;`,
    );
    assert.equal(
      (
        await db.query<{ n: number }>(
          "select count(*)::integer n from public.cloud_assisted_requests",
        )
      ).rows[0].n,
      1,
    );
    await assert.rejects(
      () => db.exec("update public.cloud_assisted_requests set state='pronto'"),
      /permission denied/,
    );
    await assert.rejects(
      () => db.exec("select * from private.cloud_assisted_installations"),
      /permission denied/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `select public.manage_cloud_assisted_onboarding('${r.id}','${uuid(1)}',0,'diagnose')`,
        ),
      /permission denied/,
    );
    await db.exec(
      "reset role; select set_config('test.role','authenticated',false)",
    );
    await assert.rejects(() => create(), /service_role_required/);
    await db.exec("select set_config('test.role','service_role',false)");
    let revision = 0;
    const manage = async (
      action: string,
      extra: {
        agent?: string;
        camera?: string;
        hash?: string;
        reason?: string;
        rev?: number;
      } = {},
    ) => {
      const result = (
        await db.query<{ r: Record<string, any> }>(
          "select public.manage_cloud_assisted_onboarding($1,$2,$3,$4,$5,$6,$7,$8,true) r",
          [
            r.id,
            uuid(3),
            extra.rev ?? revision,
            action,
            extra.agent ?? null,
            extra.camera ?? null,
            extra.reason ?? null,
            extra.hash ?? null,
          ],
        )
      ).rows[0].r;
      revision = result.revision;
      return result;
    };
    await assert.rejects(() => manage("validate"), /invalid_transition/);
    assert.equal((await manage("diagnose")).state, "diagnosticando");
    await assert.rejects(
      () => manage("prepare", { rev: 0, hash: "a".repeat(64) }),
      /revision_conflict/,
    );
    // A local installation remains untouched when creating and consuming a cloud code.
    await db.exec(
      `insert into public.agents(id,organization_id,site_id,name,status) values('${uuid(400)}','${uuid(10)}','${uuid(100)}','Local','online')`,
    );
    const plan = await manage("prepare", { hash: "a".repeat(64) });
    assert.notEqual(plan.connectionSiteId, uuid(100));
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.agent_pairing_codes(organization_id,site_id,code_hash) values('${uuid(10)}','${plan.connectionSiteId}','bypass')`,
        ),
      /cloud_assisted_pairing_operator_required/,
    );
    const pair = async (hash: string) =>
      (
        await db.query<{ agent_id: string }>(
          "select * from public.consume_agent_pairing_code($1,'Cloud',$2,'linux','x64','1.0.5','{}')",
          [hash, "tokenhash"],
        )
      ).rows[0].agent_id;
    const agent = await pair("a".repeat(64));
    await assert.rejects(() => pair("a".repeat(64)), /invalid or expired/);
    await assert.rejects(
      () => manage("prepare", { hash: "b".repeat(64) }),
      /installation_not_empty/,
    );
    assert.equal(
      (
        await db.query<{ status: string }>(
          "select status from public.agents where id=$1",
          [uuid(400)],
        )
      ).rows[0].status,
      "online",
    );
    const camera = uuid(500);
    await db.exec(
      `insert into public.cameras(id,organization_id,site_id,name,status,pairing_status) values('${camera}','${uuid(10)}','${plan.connectionSiteId}','Cloud','online','paired'); insert into public.agent_cameras values('${agent}','${camera}',true,now());`,
    );
    await assert.rejects(
      () => manage("bind", { agent: uuid(400), camera }),
      /unsafe_binding/,
    );
    await db.exec(
      `insert into public.cameras(id,organization_id,site_id,name,status,pairing_status) values('${uuid(501)}','${uuid(20)}','${uuid(200)}','Outra','online','paired')`,
    );
    await assert.rejects(
      () => manage("bind", { agent, camera: uuid(501) }),
      /unsafe_binding/,
    );
    await assert.rejects(
      () =>
        db.query(
          "select public.manage_cloud_assisted_onboarding($1,$2,$3,'bind',$4,$5)",
          [r.id, uuid(3), revision, agent, camera],
        ),
      /unsafe_binding/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.trial_run_cameras(agent_id,camera_id) values('${agent}','${camera}')`,
        ),
      /cloud_assisted_not_validated/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.trial_runs(organization_id,camera_id,agent_id) values('${uuid(10)}','${camera}','${agent}')`,
        ),
      /cloud_assisted_not_validated/,
    );
    // A legacy participant predating the guard still cannot be rebound/reset.
    await db.exec(
      "alter table public.trial_run_cameras disable trigger cloud_assisted_trial_camera_identity",
    );
    await db.exec(
      `insert into public.trial_run_cameras(agent_id,camera_id) values('${agent}','${camera}')`,
    );
    await db.exec(
      "alter table public.trial_run_cameras enable trigger cloud_assisted_trial_camera_identity",
    );
    await assert.rejects(
      () => manage("bind", { agent, camera }),
      /trial_already_started/,
    );
    await db.exec("delete from public.trial_run_cameras");
    await db.exec(
      `insert into public.discovery_runs(organization_id,site_id,agent_id) values('${uuid(10)}','${uuid(100)}','${uuid(400)}')`,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.discovery_runs(organization_id,site_id,agent_id) values('${uuid(10)}','${plan.connectionSiteId}','${agent}')`,
        ),
      /cloud_assisted_local_discovery_forbidden/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.discovery_runs(organization_id,site_id,agent_id) values('${uuid(10)}','${uuid(100)}','${agent}')`,
        ),
      /cloud_assisted_local_discovery_forbidden/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.agent_cameras values('${agent}','${uuid(501)}',true,now())`,
        ),
      /unsafe_binding/,
    );
    assert.equal(
      (await manage("unsupported", { reason: "network_unreachable" })).state,
      "incompativel",
    );
    assert.equal((await manage("retry")).state, "conectando");
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.agent_cameras values('${uuid(400)}','${camera}',true,now())`,
        ),
      /unsafe_binding/,
    );
    assert.equal((await manage("bind", { agent, camera })).state, "validando");
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.trial_runs(organization_id,camera_id,agent_id) values('${uuid(10)}','${camera}','${agent}')`,
        ),
      /cloud_assisted_not_ready/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.trial_run_cameras(agent_id,camera_id) values('${agent}','${camera}')`,
        ),
      /cloud_assisted_not_ready/,
    );

    await assert.rejects(
      () =>
        db.exec(`update public.agents set metadata='{}' where id='${agent}'`),
      /cloud_assisted_identity_immutable/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `update public.agents set site_id='${uuid(100)}' where id='${agent}'`,
        ),
      /cloud_assisted_identity_immutable/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `update public.cameras set site_id='${uuid(100)}' where id='${camera}'`,
        ),
      /cloud_assisted_identity_immutable/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `update public.sites set organization_id='${uuid(20)}' where id='${plan.connectionSiteId}'`,
        ),
      /cloud_assisted_identity_immutable/,
    );
    assert.equal((await manage("validate")).state, "validando"); // online alone is insufficient
    await db.exec(
      `update public.agents set status='online',last_heartbeat_at=now() where id='${agent}'; insert into public.camera_profiles(organization_id,camera_id,version,is_active) values('${uuid(10)}','${camera}',1,true)`,
    );
    assert.equal((await manage("validate")).state, "validando");
    await db.exec(
      `insert into public.storage_assets values('${uuid(10)}','${camera}','ready',null,'analysis_frame',now())`,
    );
    assert.equal((await manage("validate")).state, "pronto");
    await db.exec(
      `grant select,insert,update,delete on public.agents,public.cameras,public.agent_cameras to authenticated; set role authenticated; select set_config('test.role','authenticated',false)`,
    );
    await assert.rejects(
      () =>
        db.exec(
          `update public.agents set last_heartbeat_at=now(),status='online' where id='${agent}'`,
        ),
      /service_role_required/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `insert into public.agents(organization_id,site_id,name,status) values('${uuid(20)}','${plan.connectionSiteId}','Forged','online')`,
        ),
      /service_role_required/,
    );
    await assert.rejects(
      () =>
        db.exec(
          `update public.cameras set status='online' where id='${camera}'`,
        ),
      /cloud_assisted_trial_plan_not_authorized/,
    );
    await assert.rejects(
      () =>
        db.exec(`delete from public.agent_cameras where agent_id='${agent}'`),
      /service_role_required/,
    );
    await db.exec(
      `update public.agents set name='Local preservado' where id='${uuid(400)}'; reset role; select set_config('test.role','service_role',false)`,
    );
    await db.exec(
      `update public.agents set last_heartbeat_at=now()-interval '11 minutes' where id='${agent}'`,
    );
    assert.equal((await manage("validate")).state, "validando");
    await db.exec(
      `update public.agents set last_heartbeat_at=now() where id='${agent}'`,
    );
    assert.equal((await manage("validate")).state, "pronto");
    // Different customers on the same host use distinct server installation identities.
    await db.query(
      "select public.manage_cloud_assisted_onboarding($1,$2,0,'diagnose')",
      [other.id, uuid(3)],
    );
    const second = (
      await db.query<{ r: { connectionSiteId: string } }>(
        "select public.manage_cloud_assisted_onboarding($1,$2,1,'prepare',null,null,null,$3) r",
        [other.id, uuid(3), "c".repeat(64)],
      )
    ).rows[0].r;
    const agent2 = await pair("c".repeat(64));
    await db.exec(
      `insert into public.cameras(id,organization_id,site_id,name,status,pairing_status) values('${uuid(502)}','${uuid(20)}','${second.connectionSiteId}','Cloud B','online','paired'); insert into public.agent_cameras values('${agent2}','${uuid(502)}',true,now())`,
    );
    await db.query(
      "select public.manage_cloud_assisted_onboarding($1,$2,2,'bind',$3,$4,null,null,true)",
      [other.id, uuid(3), agent2, uuid(502)],
    );
    const hashes = (
      await db.query<{ hash: string }>(
        "select metadata->>'installationFingerprintHash' hash from public.agents where id=any($1::uuid[])",
        [[agent, agent2]],
      )
    ).rows;
    assert.equal(new Set(hashes.map((x) => x.hash)).size, 2);
    assert.ok(hashes.every((x) => /^[a-f0-9]{64}$/.test(x.hash)));
    await db.exec(
      `insert into public.trial_device_fingerprints select metadata->>'installationFingerprintHash','${uuid(10)}' from public.agents where id='${agent}'; insert into public.trial_runs(organization_id,camera_id,agent_id,started_by,status) values('${uuid(10)}','${camera}','${agent}','${uuid(1)}','running')`,
    );
    await db.query(
      "select private.assert_monitoria_trial_eligibility($1,$2,$3,$4)",
      [uuid(20), uuid(502), agent2, uuid(2)],
    );
    await assert.rejects(
      () =>
        db.query(
          "select private.assert_monitoria_trial_eligibility($1,$2,$3,$4)",
          [uuid(20), uuid(502), agent2, uuid(1)],
        ),
      /user_trial_already_used/,
    );
    await db.exec(
      `insert into public.agents(id,organization_id,site_id,name,status,metadata) select '${uuid(600)}','${uuid(20)}','${uuid(200)}','Outro dispositivo','online',metadata from public.agents where id='${agent}'`,
    );
    await assert.rejects(
      () =>
        db.query(
          "select private.assert_monitoria_trial_eligibility($1,$2,$3,$4)",
          [uuid(20), uuid(502), uuid(600), uuid(2)],
        ),
      /device_trial_already_used/,
    );
    // Conversion does not create, delete, re-pair or revoke camera/installation.
    await db.exec(
      `insert into public.camera_subscriptions values('${uuid(10)}','${camera}','active'); update public.trial_runs set status='converted' where agent_id='${agent}'`,
    );
    assert.equal((await manage("retry")).cameraId, camera);
    assert.equal((await manage("validate")).state, "pronto");
    assert.equal(
      (
        await db.query<{ n: number }>(
          "select count(*)::integer n from private.cloud_assisted_installations",
        )
      ).rows[0].n,
      2,
    );
    assert.equal(
      (
        await db.query<{ n: number }>(
          "select count(*)::integer n from public.trial_runs",
        )
      ).rows[0].n,
      1,
    );
  } finally {
    await db.close();
  }
});

test("unsupported protocols remain real support requests and cannot provision or become ready", async () => {
  const db = await assistedDb();
  try {
    const r = (
      await db.query<{ r: { id: string } }>(
        "select public.request_cloud_assisted_onboarding($1,$2,'vms_assisted','other',$3) r",
        [uuid(1), uuid(100), uuid(303)],
      )
    ).rows[0].r;
    const call = (
      revision: number,
      action: string,
      reason: string | null = null,
    ) =>
      db.query<{ r: { state: string } }>(
        "select public.manage_cloud_assisted_onboarding($1,$2,$3,$4,null,null,$5,$6) r",
        [r.id, uuid(3), revision, action, reason, "a".repeat(64)],
      );
    await call(0, "diagnose");
    await db.exec(
      "alter table public.discovery_runs disable trigger cloud_assisted_no_local_discovery",
    );
    await assert.rejects(
      () => call(1, "prepare"),
      /cloud_assisted_security_not_ready/,
    );
    await db.exec(
      "alter table public.discovery_runs enable trigger cloud_assisted_no_local_discovery",
    );
    await assert.rejects(() => call(1, "prepare"), /protocol_unsupported/);
    await assert.rejects(() => call(1, "validate"), /invalid_transition/);
    assert.equal(
      (await call(1, "unsupported", "protocol_unsupported")).rows[0].r.state,
      "incompativel",
    );
    assert.equal((await call(2, "retry")).rows[0].r.state, "diagnosticando");
    assert.equal(
      (
        await db.query<{ n: number }>(
          "select count(*)::integer n from private.cloud_assisted_installations",
        )
      ).rows[0].n,
      0,
    );
  } finally {
    await db.close();
  }
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assistedDb, uuid } from "./support/cloud-assisted-db.js";

const migration = readFileSync(new URL("../supabase/migrations/20261117202034_cloud_provisioner_jobs.sql", import.meta.url), "utf8");
const VM = "datavirtua-01";
const SIG = "a".repeat(64);
const nonce = (n: number) => `nonce-${String(n).padStart(20, "0")}`;

test("real SQL: fila do provisionador é serial, idempotente, anti-replay e restrita ao service_role", async () => {
  const db = await assistedDb();
  try {
    await db.exec(migration);
    const q = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0]?.r;
    // Pedido "other" qualificado para RTMP precisa ser provisionável (resolved_protocol).
    const request = await q<any>("select public.request_cloud_assisted_onboarding($1,$2,'cloud_assisted','other',$3) r", [uuid(1), uuid(100), uuid(300)]);
    await q(`select public.manage_cloud_assisted_onboarding('${request.id}','${uuid(1)}',0,'diagnose') r`);
    await q(`select public.qualify_cloud_assisted_onboarding('${request.id}','${uuid(1)}',1,'rtmp') r`);
    const env = (jobId: string, over: Record<string, unknown> = {}) => ({
      v: 1, jobId, vmId: VM, requestId: request.id, organizationId: uuid(10), installationId: null, createdBy: uuid(1), expectedRevision: 2,
      operation: "provision_rtmp_link", args: {}, issuedAt: 1, expiresAt: 2, ...over,
    });
    const enqueue = (jobId: string, revision: number | null, over: Record<string, unknown> = {}, operation = "provision_rtmp_link", actor = uuid(1)) =>
      q("select public.enqueue_cloud_provisioner_job($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '15 minutes') r",
        [jobId, request.id, actor, VM, operation, revision, JSON.stringify(env(jobId, { operation, expectedRevision: revision, ...over })), SIG]);

    // Envelope precisa corresponder exatamente ao pedido/organização/VM.
    await assert.rejects(() => enqueue(uuid(501), 2, { organizationId: uuid(20) }), /invalid_request/);
    await assert.rejects(() => enqueue(uuid(501), 2, { createdBy: uuid(2) }), /invalid_request/);
    await assert.rejects(() => enqueue(uuid(501), 2, { expectedRevision: 9 }), /invalid_request/);
    await assert.rejects(() => enqueue(uuid(501), 0), /revision_conflict/);
    await assert.rejects(() => enqueue(uuid(501), 2, { createdBy: uuid(99) }, "provision_rtmp_link", uuid(99)), /not_authorized/);
    await assert.rejects(() => enqueue(uuid(502), null, { installationId: uuid(7) }, "stop"), /invalid_request/);
    assert.equal((await enqueue(uuid(501), 2) as any).state, "queued");
    await assert.rejects(() => enqueue(uuid(503), 2), /job_already_active/);

    const claim = (n: number) => q<any>("select public.claim_cloud_provisioner_job($1,$2) r", [VM, nonce(n)]);
    const claimed = await claim(1);
    assert.equal(claimed.job.id, uuid(501));
    assert.equal(claimed.job.signature, SIG);
    assert.equal(claimed.job.expectedRevision, 2);
    await assert.rejects(() => claim(1), /replayed_request/);
    assert.equal((await q<any>("select public.claim_cloud_provisioner_job('other-vm',$1) r", [nonce(3)])).job, null);

    const complete = (n: number | null, ok: boolean, code: string | null, vm = VM) =>
      q("select public.complete_cloud_provisioner_job($1,$2,$3,$4,$5,$6::jsonb) r", [vm, n === null ? null : nonce(n), uuid(501), ok, code, '{"runtimeActive":true}']);
    await assert.rejects(() => complete(4, true, null, "other-vm"), /job_not_claimed/);
    await assert.rejects(() => complete(5, true, "internal"), /invalid_request/);
    assert.equal((await complete(6, true, null) as any).state, "succeeded");
    await assert.rejects(() => complete(7, false, "internal"), /job_not_claimed/);

    // Novo claim da mesma VM (daemon serial) libera um job abandonado em vez de travar a fila.
    assert.equal((await enqueue(uuid(505), 2) as any).state, "queued");
    assert.equal((await claim(9)).job.id, uuid(505));
    assert.equal((await claim(10)).job, null);
    const abandoned = await db.query<{ state: string; error_code: string }>("select state,error_code from private.cloud_provisioner_jobs where id=$1", [uuid(505)]);
    assert.deepEqual(abandoned.rows[0], { state: "expired", error_code: "claim_abandoned" });

    const history = await q<any[]>("select public.list_cloud_provisioner_jobs($1) r", [request.id]);
    assert.equal(history.length, 2);
    assert.deepEqual(history.map((h) => h.state).sort(), ["expired", "succeeded"]);
    assert.equal("envelope" in history[0] || "signature" in history[0], false);
    const audit = await db.query<{ action: string }>("select action from public.audit_logs where action like 'cloud_provisioner.%' order by action");
    assert.deepEqual(audit.rows.map((r) => r.action), ["cloud_provisioner.complete", "cloud_provisioner.enqueue", "cloud_provisioner.enqueue"]);

    // Fora do service_role: negado mesmo que a função seja chamada diretamente.
    await db.exec("select set_config('test.role','authenticated',false)");
    await assert.rejects(() => claim(8), /service_role_required/);
    await assert.rejects(() => enqueue(uuid(504), 2), /service_role_required/);
  } finally {
    await db.close();
  }
});

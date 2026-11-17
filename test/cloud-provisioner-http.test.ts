import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveryMac, signJob, signRequest, type JobEnvelope } from "../src/cloud-assisted/provisioner-protocol";
import { handleClaim, handleComplete, type ProvisionerDeps } from "../src/cloud-assisted/provisioner-server";

process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS = "op@example.org";
process.env.MONITORIA_AGENT_SECRET ??= "test-agent-secret-with-at-least-32-characters";
const secret = Buffer.alloc(32, 7);
const vmId = "datavirtua-01";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = () => Math.floor(Date.now() / 1000);
let counter = 0;

function vmRequest(path: string, body: unknown, over: { secret?: Buffer; vm?: string } = {}) {
  const raw = new TextEncoder().encode(JSON.stringify(body));
  const timestamp = now();
  const nonce = `nonce${String(++counter).padStart(20, "0")}`;
  const signature = signRequest({ method: "POST", path, vmId: over.vm ?? vmId, timestamp, nonce, body: raw }, over.secret ?? secret);
  return new Request(`https://monitoria.cam${path}`, {
    method: "POST", body: raw,
    headers: { "x-monitoria-vm": over.vm ?? vmId, "x-monitoria-timestamp": String(timestamp), "x-monitoria-nonce": nonce, "x-monitoria-signature": signature },
  });
}

function fakeDeps(job: Record<string, unknown> | null, opts: { operatorEmail?: string | null; prepareError?: string } = {}) {
  const calls: { name: string; args: any }[] = [];
  const admin = {
    rpc: async (name: string, args: any) => {
      calls.push({ name, args });
      if (name === "claim_cloud_provisioner_job") return { data: { job }, error: null };
      if (name === "manage_cloud_assisted_onboarding") {
        return opts.prepareError ? { data: null, error: { message: opts.prepareError } } : { data: { installationId: uid(40) }, error: null };
      }
      return { data: {}, error: null };
    },
    auth: { admin: { getUserById: async () => ({
      data: { user: opts.operatorEmail === null ? null : { email: opts.operatorEmail ?? "op@example.org", email_confirmed_at: "2026-01-01" } }, error: null,
    }) } },
  };
  const deps: ProvisionerDeps = { admin: () => admin as any, config: () => ({ secret, vmId }), active: () => true };
  return { deps, calls };
}

function job(operation: JobEnvelope["operation"], over: Partial<JobEnvelope> = {}) {
  const envelope: JobEnvelope = {
    v: 1, jobId: uid(1), vmId, requestId: uid(2), organizationId: uid(3),
    installationId: operation === "provision_rtmp_link" ? null : uid(40), createdBy: uid(9),
    expectedRevision: operation === "provision_rtmp_link" ? 1 : null, operation, args: {},
    issuedAt: now(), expiresAt: now() + 600, ...over,
  };
  return { id: uid(1), requestId: uid(2), operation, expectedRevision: operation === "provision_rtmp_link" ? 1 : null,
    createdBy: uid(9), installationId: envelope.installationId, envelope, signature: signJob(envelope, secret) };
}

const CLAIM = "/api/internal/cloud-provisioner/claim";
const COMPLETE = "/api/internal/cloud-provisioner/complete";

test("VM sem HMAC válido é negada antes de qualquer acesso ao banco; flags desligadas = 404", async () => {
  const { deps, calls } = fakeDeps(job("verify"));
  assert.equal((await handleClaim(vmRequest(CLAIM, {}, { secret: Buffer.alloc(32, 1) }), deps)).status, 401);
  assert.equal((await handleClaim(vmRequest(CLAIM, {}, { vm: "other-vm" }), deps)).status, 401);
  assert.equal((await handleClaim(vmRequest(COMPLETE, {}), deps)).status, 400);
  assert.equal((await handleClaim(new Request(`https://monitoria.cam${CLAIM}`, { method: "POST", body: "{}" }), deps)).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await handleClaim(vmRequest(CLAIM, {}), { ...deps, config: () => null })).status, 404);
  assert.equal((await handleClaim(vmRequest(CLAIM, {}), { ...deps, active: () => false })).status, 404);
});

test("provisionamento: código de pareamento só em hash no banco e entregue apenas à VM", async () => {
  const { deps, calls } = fakeDeps(job("provision_rtmp_link"), { operatorEmail: "op@example.org" });
  const saved = process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS;
  process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS = "op@example.org";
  try {
    const body = await (await handleClaim(vmRequest(CLAIM, {}), deps)).json();
    assert.match(body.job.pairingCode, /^MTR-/);
    assert.equal(body.job.installationId, uid(40));
    const prepare = calls.find((c) => c.name === "manage_cloud_assisted_onboarding")!;
    assert.equal(prepare.args.p_action, "prepare");
    assert.equal(prepare.args.p_actor_id, uid(9));
    assert.equal(prepare.args.p_revision, 1);
    assert.match(prepare.args.p_code_hash, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(calls).includes(body.job.pairingCode), false);
    assert.equal(body.job.delivery, deliveryMac(uid(1), uid(40), body.job.pairingCode, secret));
  } finally {
    if (saved === undefined) delete process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS; else process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS = saved;
  }
});

test("job adulterado no banco ou operador revogado não chega à VM", async () => {
  const tampered = job("stop");
  tampered.envelope = { ...tampered.envelope, installationId: uid(99) };
  let fake = fakeDeps(tampered);
  assert.deepEqual(await (await handleClaim(vmRequest(CLAIM, {}), fake.deps)).json(), { job: null });
  assert.equal(fake.calls.at(-1)?.args.p_error_code, "job_rejected");

  // Colunas trocadas no banco (pedido de outra organização) com envelope legítimo.
  const swapped = { ...job("provision_rtmp_link"), requestId: uid(77) };
  fake = fakeDeps(swapped);
  assert.deepEqual(await (await handleClaim(vmRequest(CLAIM, {}), fake.deps)).json(), { job: null });
  assert.equal(fake.calls.some((c) => c.name === "manage_cloud_assisted_onboarding"), false);
  const otherInstallation = { ...job("reveal_link", { args: { recipientPublicKey: `B${"A".repeat(86)}` } }), installationId: uid(78) };
  fake = fakeDeps(otherInstallation);
  assert.deepEqual(await (await handleClaim(vmRequest(CLAIM, {}), fake.deps)).json(), { job: null });

  // Operador revogado: nenhuma operação (nem stop/reveal) é entregue.
  fake = fakeDeps(job("stop"), { operatorEmail: "ex-operador@example.org" });
  assert.deepEqual(await (await handleClaim(vmRequest(CLAIM, {}), fake.deps)).json(), { job: null });
  fake = fakeDeps(job("provision_rtmp_link"), { operatorEmail: "ex-operador@example.org" });
  assert.deepEqual(await (await handleClaim(vmRequest(CLAIM, {}), fake.deps)).json(), { job: null });
  assert.equal(fake.calls.some((c) => c.name === "manage_cloud_assisted_onboarding"), false);

  const saved = process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS;
  process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS = "op@example.org";
  try {
    fake = fakeDeps(job("provision_rtmp_link"), { prepareError: "revision_conflict" });
    assert.deepEqual(await (await handleClaim(vmRequest(CLAIM, {}), fake.deps)).json(), { job: null });
    assert.equal(fake.calls.at(-1)?.args.p_error_code, "job_rejected");
  } finally {
    if (saved === undefined) delete process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS; else process.env.MONITORIA_INTERNAL_OPERATOR_EMAILS = saved;
  }
});

test("conclusão aceita só resultado sanitizado, sem travar a fila, e consome o nonce", async () => {
  const { deps, calls } = fakeDeps(null);
  assert.equal((await handleComplete(vmRequest(COMPLETE, { jobId: uid(1), ok: true, result: { stderr: "rtmp://x" } }), deps)).status, 200);
  const rejected = calls.find((c) => c.name === "complete_cloud_provisioner_job")!;
  assert.deepEqual([rejected.args.p_ok, rejected.args.p_error_code, rejected.args.p_result], [false, "internal", {}]);
  calls.length = 0;
  assert.equal((await handleComplete(vmRequest(COMPLETE, { ok: true }), deps)).status, 400);
  assert.equal((await handleComplete(vmRequest(COMPLETE, { jobId: uid(1), ok: false, errorCode: "pairing_failed" }), deps)).status, 200);
  const done = calls.find((c) => c.name === "complete_cloud_provisioner_job")!;
  assert.equal(done.args.p_error_code, "pairing_failed");
  assert.match(done.args.p_nonce, /^nonce/);
});

test("rota do operador responde 404 com flags desligadas antes de autenticar", async () => {
  const route = await import("../app/api/admin/cloud-assisted/[requestId]/provisioner/route");
  const keys = ["MONITORIA_ONBOARDING_DUAL_ROUTE", "MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED", "MONITORIA_CLOUD_PROVISIONER_ENABLED"];
  const saved = keys.map((k) => process.env[k]);
  keys.forEach((k) => delete process.env[k]);
  try {
    const context = { params: Promise.resolve({ requestId: uid(2) }) };
    const post = await route.POST(new Request("https://monitoria.cam/x", { method: "POST", body: "{}" }), context);
    assert.equal(post.status, 404);
    assert.equal((await route.GET(new Request("https://monitoria.cam/x"), context)).status, 404);
  } finally {
    keys.forEach((k, n) => (saved[n] === undefined ? delete process.env[k] : (process.env[k] = saved[n])));
  }
});

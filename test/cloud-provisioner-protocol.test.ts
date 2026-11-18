import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import {
  canonicalJson,
  completionSchema,
  decodeProvisionerSecret,
  deliveryMac,
  jobEnvelopeSchema,
  operatorJobRequestSchema,
  provisionerConfig,
  signJob,
  signRequest,
  verifyJob,
  verifyVmRequest,
  type JobEnvelope,
} from "../src/cloud-assisted/provisioner-protocol";

const secret = Buffer.alloc(32, 107);
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const now = Math.floor(Date.now() / 1000);
const envelope = (over: Partial<JobEnvelope> = {}): JobEnvelope => ({
  v: 1, jobId: uid(1), vmId: "datavirtua-01", requestId: uid(2), organizationId: uid(3),
  installationId: uid(4), createdBy: uid(5), expectedRevision: null, operation: "verify", args: {},
  issuedAt: now, expiresAt: now + 600, ...over,
});

test("envelope aceita só a allowlist fechada e rejeita argumentos livres", () => {
  assert.ok(jobEnvelopeSchema.safeParse(envelope()).success);
  for (const bad of [
    { operation: "shell" }, { args: { command: "id" } }, { installationId: null },
    { operation: "provision_rtmp_link" as const }, { expiresAt: now + 3600 }, { vmId: "../x" },
    { operation: "reveal_link" as const },
  ]) assert.equal(jobEnvelopeSchema.safeParse({ ...envelope(), ...bad }).success, false, JSON.stringify(bad));
  assert.ok(jobEnvelopeSchema.safeParse(envelope({ operation: "provision_rtmp_link", installationId: null, expectedRevision: 1 })).success);
  assert.equal(jobEnvelopeSchema.safeParse(envelope({ operation: "provision_rtmp_link", installationId: null })).success, false);
  assert.equal(jobEnvelopeSchema.safeParse(envelope({ expectedRevision: 1 })).success, false);
});

test("assinatura de job detecta adulteração no banco", () => {
  const signature = signJob(envelope(), secret);
  assert.ok(verifyJob(envelope(), signature, secret));
  assert.equal(verifyJob(envelope({ installationId: uid(9) }), signature, secret), false);
  assert.equal(verifyJob(envelope(), signature, Buffer.alloc(32, 1)), false);
  assert.equal(verifyJob(envelope(), "zz", secret), false);
  assert.throws(() => canonicalJson({ a: "ação" }));
  assert.throws(() => canonicalJson({ a: 1.5 }));
  assert.equal(canonicalJson({ b: 1, a: { d: null, c: "x" } }), '{"a":{"c":"x","d":null},"b":1}');
});

test("requisição da VM: HMAC, VM esperada e janela de 60 s", () => {
  const body = new TextEncoder().encode("{}");
  const base = { method: "POST", path: "/api/internal/cloud-provisioner/claim", vmId: "datavirtua-01", timestamp: now, nonce: "n".repeat(32), body };
  const headers = (over: Record<string, string> = {}) => new Headers({
    "x-monitoria-vm": base.vmId, "x-monitoria-timestamp": String(now), "x-monitoria-nonce": base.nonce,
    "x-monitoria-signature": signRequest(base, secret), ...over,
  });
  const check = (h: Headers, b = body, path = base.path) => verifyVmRequest({ method: "POST", path, headers: h, body: b }, secret, "datavirtua-01", now);
  assert.ok(check(headers()));
  assert.equal(check(headers(), new TextEncoder().encode('{"x":1}')), null);
  assert.equal(check(headers(), body, "/api/internal/cloud-provisioner/complete"), null);
  assert.equal(check(headers({ "x-monitoria-vm": "other-vm" })), null);
  assert.equal(check(headers({ "x-monitoria-timestamp": String(now - 120) })), null);
  assert.equal(check(new Headers()), null);
});

test("resultado da VM não aceita campos livres (URL, stderr, segredo)", () => {
  assert.ok(completionSchema.safeParse({ jobId: uid(1), ok: true, result: { installationId: uid(4), runtimeActive: true } }).success);
  for (const result of [{ url: "rtmp://x" }, { stderr: "boom" }, { pairingCode: "ABCD" }, { verification: { ipc: true } }]) {
    assert.equal(completionSchema.safeParse({ jobId: uid(1), ok: true, result }).success, false);
  }
  assert.equal(completionSchema.safeParse({ jobId: uid(1), ok: false, errorCode: "permission denied: /root" }).success, false);
  assert.equal(operatorJobRequestSchema.safeParse({ operation: "stop", installationId: uid(9) }).success, false);
  assert.equal(operatorJobRequestSchema.safeParse({ operation: "exec", command: "id" }).success, false);
});

test("flag do provisionador é desligada por padrão e exige segredo forte e VM válida", () => {
  const good = Buffer.alloc(32, 9).toString("base64url");
  assert.equal(provisionerConfig({}), null);
  assert.equal(provisionerConfig({ MONITORIA_CLOUD_PROVISIONER_SECRET: good, MONITORIA_CLOUD_PROVISIONER_VM_ID: "datavirtua-01" }), null);
  assert.equal(provisionerConfig({ MONITORIA_CLOUD_PROVISIONER_ENABLED: "true", MONITORIA_CLOUD_PROVISIONER_SECRET: "short", MONITORIA_CLOUD_PROVISIONER_VM_ID: "datavirtua-01" }), null);
  assert.equal(decodeProvisionerSecret(Buffer.alloc(16).toString("base64url")), null);
  assert.ok(provisionerConfig({ MONITORIA_CLOUD_PROVISIONER_ENABLED: "true", MONITORIA_CLOUD_PROVISIONER_SECRET: good, MONITORIA_CLOUD_PROVISIONER_VM_ID: "datavirtua-01" }));
});

test("TypeScript e daemon Python produzem as mesmas assinaturas", () => {
  const job = envelope({ operation: "reveal_link", args: { recipientPublicKey: `B${"A".repeat(86)}` } });
  const body = new TextEncoder().encode('{"jobId":"x"}');
  const script = `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('p','infra/cloud-assisted/provisionerd.py');p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
data=json.load(sys.stdin);secret=bytes.fromhex(data['secret'])
p.validate_envelope(data['job'],data['signature'],secret,'datavirtua-01')
print(json.dumps({'job':p.sign_job(data['job'],secret),'delivery':p.delivery_mac(data['job']['jobId'],data['job']['installationId'],'MTR-AAAA-BBBB-CCCC',secret),'request':p.sign_request('POST','/api/internal/cloud-provisioner/complete','datavirtua-01',data['ts'],'n'*32,data['body'].encode(),secret)}))`;
  const output = JSON.parse(execFileSync("python3", ["-c", script], {
    input: JSON.stringify({ secret: secret.toString("hex"), job, signature: signJob(job, secret), ts: now, body: '{"jobId":"x"}' }),
  }).toString());
  assert.equal(output.job, signJob(job, secret));
  assert.equal(output.delivery, deliveryMac(job.jobId, job.installationId, "MTR-AAAA-BBBB-CCCC", secret));
  assert.equal(output.request, signRequest({ method: "POST", path: "/api/internal/cloud-provisioner/complete", vmId: "datavirtua-01", timestamp: now, nonce: "n".repeat(32), body }, secret));
});

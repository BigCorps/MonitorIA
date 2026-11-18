import assert from "node:assert/strict";
import { test } from "node:test";
import { bindingReadiness } from "../src/cloud-assisted/binding-readiness";

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const evidence = { isolatedFirewall: true, persistentMount: true, ipc: true, backendTls: true, paired: true, camerasRunning: 0 };
const ready = { status: "ready", agentId: uid(1), cameraId: uid(2), installationId: uid(3) };
// Exatamente o retorno do piloto Potengi: found=1, connected=1, connectedCameraIds=[] => sem cameraId da VM.
const potengiLikeVerify = { installationId: uid(3), connectedCameras: 1, verification: evidence };

test("vínculo usa o UUID real do banco quando a VM não informa cameraId", () => {
  assert.deepEqual(
    bindingReadiness({ state: "conectando", candidate: ready, provisioned: { installationId: uid(3), agentId: uid(1) }, verified: potengiLikeVerify }),
    { ok: true, agentId: uid(1), cameraId: uid(2) },
  );
});

test("sem candidato único do banco, nunca há IDs para vincular", () => {
  for (const candidate of [
    null, { status: "not_prepared" }, { status: "agent_not_paired" }, { status: "camera_not_registered", agentId: uid(1) },
    { status: "ambiguous_cameras", agentId: uid(1), cameraCount: 2 },
    { status: "ready", agentId: uid(1), installationId: uid(3) }, // sem cameraId: não inventar
    { ...ready, cameraId: "camera-1" },
  ]) {
    const result = bindingReadiness({ state: "conectando", candidate, verified: potengiLikeVerify });
    assert.equal(result.ok, false, JSON.stringify(candidate));
    assert.equal("cameraId" in result, false);
  }
});

test("divergência entre VM e banco ou falta de evidência bloqueia", () => {
  const base = { state: "conectando", candidate: ready, verified: potengiLikeVerify };
  assert.deepEqual(bindingReadiness({ ...base, provisioned: { agentId: uid(9) } }), { ok: false, reason: "vm_mismatch" });
  assert.deepEqual(bindingReadiness({ ...base, verified: { ...potengiLikeVerify, cameraId: uid(9) } }), { ok: false, reason: "vm_mismatch" });
  assert.deepEqual(bindingReadiness({ ...base, verified: { ...potengiLikeVerify, installationId: uid(9) } }), { ok: false, reason: "vm_mismatch" });
  assert.deepEqual(bindingReadiness({ ...base, verified: { ...potengiLikeVerify, connectedCameras: 0 } }), { ok: false, reason: "vm_evidence_missing" });
  assert.deepEqual(bindingReadiness({ ...base, verified: { connectedCameras: 1, verification: { ...evidence, isolatedFirewall: false } } }), { ok: false, reason: "vm_evidence_missing" });
  assert.deepEqual(bindingReadiness({ ...base, verified: undefined }), { ok: false, reason: "vm_evidence_missing" });
  assert.deepEqual(bindingReadiness({ ...base, state: "validando" }), { ok: false, reason: "state" });
});

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { uploadSnapshot, uploadClipToSignedUrl } from "../agent/src/api";
import { enableV104RuntimeVersion, setInstallationSigner } from "../agent/src/v104/signer-state";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { verifyInstallationHttpRequest } from "../src/lib/agent-proof-request";

const agentId = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const cameraIds = [
  "6bdee034-aa10-4ef7-8480-9f0aeaa03411",
  "6bdee034-aa10-4ef7-8480-9f0aeaa03412",
];

test("v104 signs raw JPEG evidence from both cameras without changing timestamps or bytes", async () => {
  const originalFetch = globalThis.fetch;
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-v104-evidence-contract-"));
  const identity = generateInstallationIdentity();
  const requests: Request[] = [];
  try {
    enableV104RuntimeVersion();
    setInstallationSigner({ agentId, keyId: identity.keyId, privateKeyPem: identity.privateKeyPem });
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      requests.push(req);
      return new Response(JSON.stringify({ ok: true, assetId: "9b23504d-5467-4825-903b-2c56bb13c3ab" }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    };
    for (const [i, cameraId] of cameraIds.entries()) {
      const file = path.join(root, `camera-${i}.jpg`);
      const bytes = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300+i, i+1), Buffer.from([0xff, 0xd9])]);
      await writeFile(file, bytes);
      await uploadSnapshot("https://monitoria.cam", "dummy-token", cameraId, {
        path: file, capturedAt: `2026-10-18T13:00:0${i}.000Z`,
        width: 640, height: 360, byteSize: bytes.length,
      }, "main");
    }
    assert.equal(requests.length, 2);
    const key = { agentId, keyId: identity.keyId, publicKeyPem: identity.publicKeyPem };
    for (const [i, req] of requests.entries()) {
      assert.ok(req.url.includes(cameraIds[i]!));
      assert.equal(req.headers.get("x-monitoria-captured-at"), `2026-10-18T13:00:0${i}.000Z`);
      assert.equal(req.headers.get("content-type"), "image/jpeg");
      assert.equal(await verifyInstallationHttpRequest(req, key, async () => true), true);
      const body = Buffer.from(await req.arrayBuffer());
      const expected = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300+i, i+1), Buffer.from([0xff, 0xd9])]);
      assert.equal(createHash("sha256").update(body).digest("hex"),
        createHash("sha256").update(expected).digest("hex"),
        "v104 PoP must not modify evidence bytes");
    }
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("signed upload URLs stay independent from Agent bearer and installation PoP", async () => {
  const oldFetch = globalThis.fetch;
  const dir = await mkdtemp(path.join(os.tmpdir(), "monitoria-v104-clip-"));
  const id = generateInstallationIdentity();
  try {
    setInstallationSigner({ agentId, keyId: id.keyId, privateKeyPem: id.privateKeyPem });
    const clip = Buffer.from("synthetic-mp4-for-contract-only");
    const file = path.join(dir, "clip.mp4");
    await writeFile(file, clip);
    let requests = 0;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      requests += 1;
      assert.equal(new URL(req.url).hostname, "storage.example.com");
      assert.equal(req.method, "PUT");
      assert.equal(req.headers.has("authorization"), false);
      assert.equal(req.headers.has("x-monitoria-installation-proof"), false);
      return new Response(null, { status: 200 });
    };
    const result = await uploadClipToSignedUrl("https://storage.example.com/upload/signed", file);
    assert.equal(requests, 1);
    assert.equal(result.byteSize, clip.length);
    assert.equal(result.contentSha256, createHash("sha256").update(clip).digest("hex"));
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = oldFetch;
    await rm(dir, { recursive: true, force: true });
  }
});

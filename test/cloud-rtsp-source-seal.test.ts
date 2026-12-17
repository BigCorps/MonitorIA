import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { openRtspSource, sealRtspSource, validateRtspSource, rtspSealedSourceSchema } from "../src/cloud-assisted/rtsp-source-seal";

const job = "00000000-0000-4000-8000-000000000001";
const request = "00000000-0000-4000-8000-000000000002";
const secret = Buffer.alloc(32, 77);

test("RTSP público com ou sem autenticação; cifra ligada a job/request", () => {
  for (const source of ["rtsp://operator:p%40ssword@camera.example.com:554/Streaming/Channels/102", "rtsp://8.8.4.4:8554/live"]) {
    const sealed = sealRtspSource(source, secret, job, request);
    assert.ok(rtspSealedSourceSchema.safeParse(sealed).success);
    assert.equal(openRtspSource(sealed, secret, job, request), source);
    assert.equal(JSON.stringify(sealed).includes("p%40ssword"), false);
    assert.throws(() => openRtspSource(sealed, Buffer.alloc(32, 1), job, request));
    assert.throws(() => openRtspSource(sealed, secret, job, "00000000-0000-4000-8000-000000000003"));
    // Changing a trailing base64url character can flip only unused padding bits.
    // Change an actual ciphertext byte and, independently, an authentication-tag byte.
    const sealedBytes = Buffer.from(sealed.ct, "base64url");
    for (const index of [0, sealedBytes.length - 1]) {
      const tampered = Buffer.from(sealedBytes);
      tampered[index] ^= 1;
      assert.throws(() => openRtspSource({ ...sealed, ct: tampered.toString("base64url") }, secret, job, request));
    }
  }
});

test("sem SSRF em IP privado, metadados, IPv6, localhost ou porta arbitrária", () => {
  for (const input of [
    "rtsp://127.0.0.1:554/live", "rtsp://10.0.0.5/live", "rtsp://192.168.1.5/live",
    "rtsp://169.254.169.254/live", "rtsp://100.100.100.200/live",
    "rtsp://198.18.1.1/live", "rtsp://192.0.2.1/live",
    "rtsp://[2001:db8::1]/live", "rtsp://localhost/live",
    "rtsp://camera.local/live", "rtsp://camera.internal/live",
    "rtsp://8.8.8.8:22/live", "http://camera.example.com/live",
    "rtsp://camera.example.com/live#fragment", "rtsp://camera.example.com/live\nsecret",
    "rtsp://camera.example.com/live\\nsecret", "rtsp://camera.example.com/",
  ]) assert.throws(() => validateRtspSource(input), input);
});

test("envelope cifrado JS é decifrado pelo daemon Python, DNS público fixado", () => {
  const source = "rtsp://operator:pass@camera.example.com:554/Streaming/Channels/102";
  const sealed = sealRtspSource(source, secret, job, request);
  const script = `
import importlib.util,json,sys
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('p','infra/cloud-assisted/provisionerd.py')
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
data=json.load(sys.stdin)
env={'jobId':data['job'],'requestId':data['request'],'args':{'sealedSource':data['sealed']}}
addr=[(2,1,6,'',('8.8.4.4',554))]
with patch.object(p.socket,'getaddrinfo',return_value=addr):
  source,pinned=p.decode_rtsp_source(env,bytes.fromhex(data['secret']))
print(json.dumps({'source':source,'pinned':pinned}))
`;
  const data = { job, request, secret: secret.toString("hex"), sealed };
  const stdout = execFileSync("python3", ["-c", script], { input: JSON.stringify(data) }).toString();
  const result = JSON.parse(stdout);
  assert.equal(result.source.address, "8.8.4.4");
  assert.equal(result.source.port, 554);
  assert.equal(result.pinned, "rtsp://operator:pass@8.8.4.4:554/Streaming/Channels/102");
});

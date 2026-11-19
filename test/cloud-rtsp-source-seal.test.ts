import assert from "node:assert/strict";
import { test } from "node:test";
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
    assert.throws(() => openRtspSource({...sealed,ct: sealed.ct.slice(0,-1) + (sealed.ct.endsWith("A") ? "B" : "A")}, secret, job, request));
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

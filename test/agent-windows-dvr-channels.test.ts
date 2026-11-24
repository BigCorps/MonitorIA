import assert from "node:assert/strict";
import test from "node:test";
import { buildCandidateUrl } from "../agent/src/discovery/catalog.js";
import { discoveryStreamKeys, scanPhysicalChannels } from "../agent/src/discovery/dvr-channels.js";
import { frameFingerprint } from "../agent/src/discovery/frame-fingerprint.js";
import type { DiscoveryResult } from "../agent/src/discovery/index.js";
import { AgentService } from "../agent/src/service.js";
import { excludeOccupiedDiscoveryMappings, findUniqueStrongDiscoveryMatch } from "../src/camera/discovery-review.js";

function frame(channel: number) {
  let seed = channel;
  const bytes = Uint8Array.from({ length: 96 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 24) & 1 ? 225 : 30;
  });
  return {
    success: true,
    firstFrameDecoded: true,
    blackFrameDetected: false,
    frameFingerprint: frameFingerprint(bytes, 12, 8),
  };
}

function emptyRecorder(host = "192.168.2.20"): DiscoveryResult {
  return {
    device: {
      host, id: host, nameHint: "Intelbras", hardwareHint: "MHDX 1016-C",
      scopes: [], serviceUrls: [], vendorHint: "Intelbras", source: "wsdiscovery", discoveredAt: "",
    },
    information: null,
    vendor: "dahua",
    onvifSupported: true,
    streams: [],
    failure: null,
  };
}

function profile(host: string, image: number, numbered: boolean): DiscoveryResult["streams"][number] {
  return {
    rtspUrl: numbered
      ? `rtsp://${host}/cam/realmonitor?channel=${image}&subtype=0`
      : `rtsp://${host}/media/single-profile`,
    channel: 1, sourceKey: "source-1", profileToken: "profile-1", level: "onvif_discovered",
    displayPath: "", port: 554, stream: "main", validation: frame(image),
  };
}

const channelList = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

for (const count of [1, 8, 16, 32]) {
  test(`validates ${count} physical inputs with a partial ONVIF inventory`, async () => {
    const result = emptyRecorder();
    // The recorder advertises one profile only. Its position is not its channel.
    result.streams.push(profile(result.device.host, count, count === 16));
    const { streams, failure } = await scanPhysicalChannels({
      result, channels: channelList(count), ports: [554],
      probe: async (candidate, port, channel) => ({
        rtspUrl: buildCandidateUrl({ candidate, port, channel, host: result.device.host, credentials: { username: "fixture", password: "fixture" } }),
        validation: frame(channel),
      }),
    });
    assert.equal(failure, null);
    assert.deepEqual([...new Set(streams.map((stream) => stream.channel))].sort((a, b) => a - b), channelList(count));
    assert.ok(streams.every((stream) => stream.validation.frameFingerprint?.contentHash === frame(stream.channel).frameFingerprint.contentHash));
  });
}

test("continues after offline inputs and repeated images, including when input 1 is offline", async () => {
  const result = emptyRecorder();
  result.streams.push(profile(result.device.host, 16, false));
  const available = new Map([[4, 4], [5, 4], [6, 4], [7, 4], [8, 8], [16, 16]]);
  const { streams } = await scanPhysicalChannels({
    result, channels: channelList(16), ports: [554],
    probe: async (candidate, port, channel) => ({
      rtspUrl: buildCandidateUrl({ candidate, port, channel, host: result.device.host, credentials: { username: "fixture", password: "fixture" } }),
      validation: available.has(channel) ? frame(available.get(channel)!) :
        { success: false, firstFrameDecoded: false, blackFrameDetected: false, rtspStatus: 404 },
    }),
  });
  assert.deepEqual([...new Set(streams.map((stream) => stream.channel))], [4, 8, 16]);
});

test("auth rejection stops probing that port and does not contaminate the other recorder", async () => {
  const inaccessible = emptyRecorder("192.168.2.21");
  const accessible = emptyRecorder();
  let refused = 0;
  const [rejected, accepted] = await Promise.all([
    scanPhysicalChannels({
      result: inaccessible, channels: channelList(32), ports: [554],
      probe: async () => {
        refused++;
        return { rtspUrl: "", validation: { success: false, firstFrameDecoded: false, blackFrameDetected: false, rtspStatus: 401 } };
      },
    }),
    scanPhysicalChannels({
      result: accessible, channels: [1], ports: [554],
      probe: async () => ({
        rtspUrl: profile(accessible.device.host, 1, true).rtspUrl,
        validation: frame(1),
      }),
    }),
  ]);
  assert.equal(refused, 2);
  assert.equal(rejected.failure?.code, "unauthorized");
  assert.equal(rejected.streams.length, 0);
  assert.deepEqual(accepted.streams.map(({ channel }) => channel), [1]);
});

test("matches alternate renditions locally across password and explicit default-port changes", () => {
  const main = discoveryStreamKeys("rtsp://old:secret@192.168.2.20/cam/realmonitor?channel=8&subtype=0", true);
  const sub = discoveryStreamKeys("rtsp://new:secret@192.168.2.20:554/cam/realmonitor?subtype=1&channel=8", true);
  const other = discoveryStreamKeys("rtsp://192.168.2.20/cam/realmonitor?channel=9&subtype=0", true);
  assert.equal(main[1], sub[1]);
  assert.notEqual(main[1], other[1]);
  assert.ok(main.every((key) => !key.includes("secret")));
});

test("Windows registration protects existing IDs and keeps numbering when only one input is new", async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", platform));
  const existing = "0e3969df-04ed-476c-916f-70596ef34511";
  const added = "0e3969df-04ed-476c-916f-70596ef34512";
  const result = emptyRecorder();
  result.streams.push(...[1, 8, 16].map((channel) => ({ ...profile(result.device.host, channel, true), channel })));
  const newCalls: Record<string, string[]>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    newCalls.push(body);
    // Simulate an old server returning the ID of another physical input once.
    const id = body.suggestedName === "Intelbras 8" ? existing : added;
    return Response.json({ ok: true, camera: { id, name: body.suggestedName } });
  });

  const service = new AgentService({ mirrorToConsole: false }) as any;
  const previous = result.streams[0]!.rtspUrl.replace("subtype=0", "subtype=1");
  Object.assign(service, {
    discovery: [result],
    config: { apiBaseUrl: "http://localhost", cameras: { [existing]: { protectedRtsp: previous } } },
    token: "fixture",
    vault: { open: async (value: string) => value },
    logger: { warn() {} },
    runDiscovery: async () => {},
    syncConfiguration: async () => {},
    bindDiscovered: async ({ cameraId, channel }: { cameraId: string; channel: number }) => {
      service.config.cameras[cameraId] = { protectedRtsp: result.streams.find((stream) => stream.channel === channel)!.rtspUrl };
    },
  });
  const configured = await service.autoConfigureDiscovered({});
  assert.equal(configured.connected, 1);
  assert.equal(configured.alreadyConnected, 1);
  assert.deepEqual(newCalls.map((body) => body.suggestedName), ["Intelbras 8", "Intelbras 16"]);
  assert.deepEqual(newCalls[0]?.occupiedCameraIds, [existing]);
  assert.equal(service.config.cameras[existing].protectedRtsp, previous);
  assert.match(service.config.cameras[added].protectedRtsp, /channel=16/);
  const repeated = await service.autoConfigureDiscovered({});
  assert.equal(repeated.alreadyConnected, 2);
  assert.deepEqual(newCalls[2]?.occupiedCameraIds, [existing, added]);
  assert.equal(newCalls[2]?.suggestedName, "Intelbras 8");
});

test("server only excludes occupied mappings for the requesting Agent and its own site", () => {
  const mapping = { agentId: "ours", agentSiteId: "site", agentName: null, agentStatus: "online", enabled: true };
  const ours = { id: "occupied", siteId: "site", siteName: "Loja", name: "Intelbras 8", mappings: [mapping] };
  const other = { ...ours, id: "other", siteId: "other-site", mappings: [{ ...mapping, agentId: "another" }] };
  const agent = { id: "ours", siteId: "site" };
  const matchable = excludeOccupiedDiscoveryMappings([ours, other], ["occupied", "other"], agent);
  assert.deepEqual(matchable, [other]);
  assert.equal(findUniqueStrongDiscoveryMatch(matchable, { name: "Intelbras 8", vendor: "Intelbras" })?.camera.id, "other");
});

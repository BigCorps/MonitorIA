import assert from "node:assert/strict";
import test from "node:test";
import { verifyStartReference } from "../agent/src/vip-mosaic/desktop-monitor";
import { openAuthorizedFixedMosaic } from "../agent/src/vip-mosaic/fixed-mosaic";
import { gridRects, type MosaicWindow } from "../agent/src/vip-mosaic/layout";
import { randomUUID } from "node:crypto";
import { retainedSetupSourcesMatch } from "../agent/src/vip-mosaic/setup-map";
import { MosaicFrameMonitor } from "../agent/src/vip-mosaic/frames";

const width = 360, height = 120;
const layout: MosaicWindow = {
  windowId: "window", groupId: "group", revision: "approved", width, height,
  tiles: gridRects(1, 3).map((rect, i) => ({ rect, cameraId: String(i), sourceId: `source-${i}` })),
};
const approval = { owner: true, pilot: true, fixedLayout: true } as const;
function frame(order: readonly number[], light = 0) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y * width + x) * 4;
    const localX = x % 120;
    const scene = order[Math.floor(x / 120)];
    const structure = scene === 0 ? localX > 60 : scene === 1 ? y > 60 : scene === 2 ? (localX > 60) !== (y > 60) : false;
    data.fill((structure ? 150 : 45) + light, index, index + 3);
    data[index + 3] = 255;
  }
  return { width, height, data };
}

test("fixed mosaic tolerates lighting and isolates swapped cameras until explicit reconfirmation", async () => {
  const signal = new AbortController().signal;
  const reference = frame([0, 1, 2]);
  const fixed = openAuthorizedFixedMosaic({ layout, reference, approval });
  assert.equal(Object.values((await fixed.assess(frame([0, 1, 2], 20), signal)).tiles).filter((item) => item === "consistent").length, 3);
  assert.deepEqual(Object.values((await fixed.assess(frame([1, 0, 2]), signal)).tiles), ["uncertain", "uncertain", "consistent"]);
  assert.deepEqual(Object.values((await fixed.assess(reference, signal)).tiles), ["uncertain", "uncertain", "consistent"]);
  const monitor = new MosaicFrameMonitor(layout);
  const now = Date.now();
  assert.ok(monitor.accept({ ...layout, capturedAtMs: now, content: "mosaic", luma: Buffer.alloc(width * height, 50),
    fixedContinuity: { "0": "consistent", "1": "consistent", "2": "consistent" } }, now)
    .every(({ status }) => status === "unverified"));
});

test("fixed mosaic requires approval and rejects indistinguishable sources, page changes, menus and labels that disagree", async () => {
  const signal = new AbortController().signal;
  const reference = frame([0, 1, 2]);
  assert.throws(() => openAuthorizedFixedMosaic({ layout, reference, approval: { ...approval, pilot: false as never } }),
    /mosaic_fixed_approval_required/);
  const duplicate = frame([0, 0, 2]);
  const ambiguous = openAuthorizedFixedMosaic({ layout, reference: duplicate, approval });
  assert.deepEqual(Object.values((await ambiguous.assess(duplicate, signal)).tiles), ["unverified", "unverified", "consistent"]);
  const paged = openAuthorizedFixedMosaic({ layout, reference, approval });
  await paged.assess(frame([2, 0, 1]), signal);
  assert.equal((await paged.assess(reference, signal)).content, "unavailable");

  let screenText = "";
  const menu = openAuthorizedFixedMosaic({ layout, reference, approval, originalNames: { "0": "Entrada" },
    async readLabels() { return { screenText, tiles: { "0": "Estoque" } }; } });
  assert.equal((await menu.assess(reference, signal)).tiles["0"], "uncertain");
  screenText = "Configuração de usuários";
  assert.equal((await menu.assess(reference, signal)).content, "menu");
  screenText = "";
  assert.equal((await menu.assess(reference, signal)).content, "unavailable");
});

test("starting with a newer frame preserves the confirmed layout and rejects source swaps", async () => {
  const draft = { groupId: layout.groupId, revision: layout.revision, previousRevision: null, width, height,
    tiles: layout.tiles.map(({ rect, cameraId }) => ({ rect, cameraId, name: cameraId, originalName: null })) };
  const pinned = { ...frame([0, 1, 2]), identity: { sequence: 1, capturedAtMs: Date.now() - 60_000 } };
  const live = { ...frame([0, 1, 2], 20), identity: { sequence: 99, capturedAtMs: Date.now() } };
  assert.equal(await verifyStartReference(draft, pinned, live), true);
  assert.equal(await verifyStartReference(draft, pinned, frame([3, 1, 2])), true, "an unavailable camera does not stop the others");
  assert.equal(await verifyStartReference(draft, pinned, frame([1, 0, 2])), false, "a swapped source requires reconfirmation");
  assert.equal(await verifyStartReference(draft, pinned, { ...live, height: height + 1 }), false);
});

test("fixed desktop stages three individual photos and a clip after the local checks", { timeout: 30_000 }, async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { setTimeout: wait } = await import("node:timers/promises");
  const { randomUUID } = await import("node:crypto");
  const { startFixedMosaicDesktop } = await import("../agent/src/vip-mosaic/desktop-monitor");
  const { encodeMosaicBgraJpeg } = await import("../tools/vip-mosaic-simulator/local-capture.mjs");
  const root = await mkdtemp(join(tmpdir(), "monitoria-fixed-desktop-"));
  const groupId = randomUUID(), revision = randomUUID();
  const cameraIds = [randomUUID(), randomUUID(), randomUUID()];
  const draft = { groupId, revision, previousRevision: null, width, height,
    tiles: layout.tiles.map(({ rect }, i) => ({ rect, cameraId: cameraIds[i]!, name: `Câmera ${i + 1}`, originalName: null })) };
  const submitted: import("../agent/src/vip-mosaic/installation").VipMosaicEvidenceBatch[] = [];
  let revokedByBackend = false;
  let publication: import("../agent/src/vip-mosaic/installation").VipMosaicMediaManifest | undefined;
  let published!: () => void;
  const delivered = new Promise<void>((resolve) => { published = resolve; });
  const installation = {
    async configuration() {
      if (revokedByBackend) throw new Error("vip_request_denied");
      return { fixedPilotApproved: true, groups: [{ id: groupId, revision, cameraIds }],
        cameras: cameraIds.map((id) => ({ id })) };
    },
    async submitEvidence(batch: typeof submitted[number]) { submitted.push(batch); return "analyzed"; },
    async prepareMedia(_batch: string, _event: string, manifest: typeof publication) {
      publication = manifest;
      return { state: "ready", tickets: manifest!.map(({ label }) => ({
        label, mime: label === "clip" ? "video/mp4" : "image/jpeg", url: null,
      })) };
    },
    async confirmMedia(_batch: string, eventId: string) { published(); return { eventId, state: "delivered" }; },
  } as unknown as import("../agent/src/vip-mosaic/installation").VipMosaicInstallation;
  const ffmpeg = process.env.MONITORIA_VIP_TEST_FFMPEG ?? "ffmpeg";
  const ffprobe = process.env.MONITORIA_VIP_TEST_FFPROBE ?? "ffprobe";
  let monitor: Awaited<ReturnType<typeof startFixedMosaicDesktop>> | undefined;
  try {
    monitor = await startFixedMosaicDesktop({
      draft, root, installation, generation: 1, reference: frame([0, 1, 2]), ownerApproved: true, pilotApproved: true,
      ffmpeg, ffprobe, h264Encoder: process.env.MONITORIA_VIP_TEST_FFMPEG ? "libopenh264" : "libx264", env: process.env, encode: encodeMosaicBgraJpeg,
    });
    const start = Date.now() - 4250;
    const times = [0, 550, 1150, 1710, 2300, 2860, 3400, 3970];
    for (let sequence = 1; sequence <= 8; sequence++) {
      const current = frame([0, 1, 2]);
      if (sequence > 1) {
        for (let y = 20; y < 46; y++) for (let x = 20; x < 48; x++) {
          const offset = (y * width + x) * 4;
          current.data.fill(98, offset, offset + 3);
        }
      }
      monitor.offer({ ...current, generation: 1, sequence, capturedAtMs: start + times[sequence - 1]!,
        async authorize() { return true; } });
      await wait(90);
    }
    await Promise.race([delivered, wait(15_000, undefined, { ref: false }).then(() => {
      throw new Error(JSON.stringify(monitor?.status()));
    })]);
    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0]!.events.map(({ cameraId }) => cameraId), [cameraIds[0]]);
    assert.equal(submitted[0]!.events[0]!.frames.length, 3);
    assert.equal(submitted[0]!.events[0]!.startsAtMs, start);
    assert.equal(submitted[0]!.events[0]!.endsAtMs, start + times.at(-1)! + 1);
    assert.equal(submitted[0]!.events[0]!.frames.at(-1)!.capturedAtMs, start + times.at(-1)!);
    assert.equal(monitor.status().segmentsCompleted, 1);
    assert.deepEqual(publication?.map(({ label }) => label), ["start", "peak", "end", "clip"]);
    assert.ok(publication?.every(({ bytes, sha256 }) => bytes > 100 && sha256.length === 64));
    revokedByBackend = true;
    for (let attempts = 0; attempts < 120 && !monitor.status().revoked; attempts++) await wait(100);
    assert.equal(monitor.status().authorizationIssue, "denied");
    assert.equal(monitor.status().revoked, true);
  } finally {
    await monitor?.revoke();
    await rm(root, { recursive: true, force: true });
  }
});

test("a short inconclusive tile is excluded from recording without locking its healthy neighbors", async () => {
  const signal = new AbortController().signal;
  const reference = frame([0, 1, 2]);
  const fixed = openAuthorizedFixedMosaic({ layout, reference, approval });
  const occluded = frame([3, 1, 2]);
  assert.deepEqual(Object.values((await fixed.assess(occluded, signal)).tiles), ["unverified", "consistent", "consistent"]);
  assert.deepEqual(Object.values((await fixed.assess(reference, signal)).tiles), ["consistent", "consistent", "consistent"]);
  for (let i = 0; i < 3; i++) await fixed.assess(occluded, signal);
  assert.equal(fixed.state().tileMetrics["0"]?.reason, "insufficient_texture");
  assert.deepEqual(Object.values((await fixed.assess(reference, signal)).tiles), ["consistent", "consistent", "consistent"]);
});

test("a local moving object can preserve the original identity without accepting a swapped layout", async () => {
  const signal = new AbortController().signal;
  const reference = frame([0, 1, 2]);
  const fixed = openAuthorizedFixedMosaic({ layout, reference, approval });
  const movement = frame([0, 1, 2]);
  for (let y = 12; y < 55; y++) for (let x = 12; x < 55; x++) {
    const offset = (y * width + x) * 4;
    movement.data.fill(155, offset, offset + 3);
  }
  assert.equal((await fixed.assess(movement, signal)).tiles["0"], "consistent");
  await fixed.assess(frame([2, 0, 1]), signal);
  assert.equal(fixed.state().suspensionReason, "all_tiles_uncertain");
  assert.equal((await fixed.assess(reference, signal)).content, "unavailable");
});


test("a whole-mosaic blackout with no evidence of a channel swap resumes on verified pixels", async () => {
  const signal = new AbortController().signal;
  const reference = frame([0, 1, 2]);
  const fixed = openAuthorizedFixedMosaic({ layout, reference, approval });
  assert.deepEqual(Object.values((await fixed.assess(frame([3, 3, 3]), signal)).tiles), ["unverified", "unverified", "unverified"]);
  assert.equal(fixed.state().reconfirm, false);
  assert.equal(fixed.state().tileMetrics["0"]?.reason, "insufficient_texture");
  assert.deepEqual(Object.values((await fixed.assess(reference, signal)).tiles), ["consistent", "consistent", "consistent"]);
});

test("a nova prévia no mesmo DVR não autoriza reutilizar IDs depois da troca de canais", async () => {
  const previous = { groupId: randomUUID(), revision: randomUUID(), source: randomUUID(), previewId: randomUUID(), width,height,
    tiles: layout.tiles.map(({rect}) => ({id:randomUUID(),name:"Câmera",context:"",rect})) };
  const proposed = { ...previous, revision:randomUUID(), previewId:randomUUID() };
  const reference = frame([0,1,2]);
  const current = { ...frame([0,1,2],20), generation:2,epoch:1 };
  assert.equal(await retainedSetupSourcesMatch(previous,reference.data,proposed,current,AbortSignal.timeout(1000)),true);
  assert.equal(await retainedSetupSourcesMatch(previous,reference.data,proposed,
    { ...frame([1,0,2]), generation:2,epoch:1 },AbortSignal.timeout(1000)),false);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFile, chmod, link, mkdir, mkdtemp, readFile, readdir, rename, rm,
  stat, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { beginRubiClosureJournal } from "../agent/src/v102/rubi-closure-journal.js";
import { readClosedSegments, type ClosedSegment, type JournalOptions } from "../infra/android-lite/journal-reader.js";

const linux = { skip: process.platform !== "linux" };
const hash = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");
const body = (seq: number) => Buffer.alloc(188 * 5, 1 + seq);
const clock = 1800000000000;

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "lite-closed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = randomUUID(), b = randomUUID();
  const options: JournalOptions = { root, cameraIds: [a, b], cameraId: a };
  const camera = path.join(root, a), journal = path.join(camera, ".rubi-closure-v1");
  await mkdir(camera, { mode: 0o700 });
  const read = async (extra: Partial<JournalOptions> = {}) => {
    const out: ClosedSegment[] = [];
    for await (const segment of readClosedSegments({ ...options, ...extra })) out.push(segment);
    return out;
  };
  const produce = async (offset = 0, intervals = [[0, 3], [3, 6]]) => {
    const prefix = String(clock + offset) + "-";
    const name = (seq: number) => prefix + String(seq).padStart(6, "0") + ".ts";
    let failures = 0, tick = 0;
    // Exercise the unmodified production writer. Only disk headroom and wall
    // clock are synthetic so the isolated worker needs neither 22 GiB nor RTSP.
    const writer = beginRubiClosureJournal({
      cameraId: a, directory: camera, prefix, protect: () => () => {},
      report: () => { failures++; },
      clock: () => ({ wallMs: clock + offset + tick, monoUs: tick++ * 1000 }),
      readFilesystem: async () => ({ bsize: 4096, bavail: 10000000 }),
    });
    assert.ok(writer);
    for (const [seq, [from, to]] of intervals.entries()) {
      await writeFile(path.join(camera, name(seq)), body(seq), { mode: 0o600 });
      writer.ingest(Buffer.from([name(seq), from.toFixed(6), to.toFixed(6)].join(",") + "\n"));
    }
    await writer.finish();
    assert.equal(failures, 0);
    for (const entry of await readdir(journal)) {
      const file = path.join(journal, entry);
      const text = await readFile(file, "utf8");
      if (text.includes(name(0))) return { file, text, name };
    }
    throw Error("fixture_missing");
  };
  return { root, options, camera, journal, produce, read };
}

test("reader resumes at the committed row even after an old segment disappears", linux, async t => {
  const q = await fixture(t);
  const { name } = await q.produce();
  const [first] = await q.read({ limit: 1 });
  assert.equal(first.continuity, "start");
  assert.equal(first.name, name(0));
  assert.equal(first.independentCivilProof, false);
  assert.equal(first.observedMs, clock + 1);
  assert.equal(first.relativeEndUs, 3000000);
  assert.equal(first.bytes, body(0).length);
  assert.equal(first.sha256, hash(first.body));
  const original = path.join(q.camera, first.name);
  assert.equal(first.mtimeNs, String((await stat(original, { bigint: true })).mtimeNs));
  assert.deepEqual(first.body, await readFile(original));
  assert.deepEqual((await q.read({ limit: 1 }))[0], first);
  await unlink(original);
  const [second] = await q.read({ cursor: first.cursor });
  assert.equal(second.previous, first.digest);
  assert.equal(second.continuity, "next");
  assert.deepEqual(second.body, body(1));
  assert.deepEqual(await q.read({ cursor: second.cursor }), []);
  await assert.rejects(q.read(), /lite_journal_/);
});

test("transport gaps, overlaps and epoch restarts stay observable across checkpoints", linux, async t => {
  const q = await fixture(t);
  const first = await q.produce(0, [[0, 3], [4, 7], [6, 9]]);
  const rows = await q.read();
  assert.deepEqual(rows.map(r => r.continuity), ["start", "gap", "overlap"]);
  await q.produce(10000);
  const restarted = await q.read({ cursor: rows[2].cursor });
  assert.deepEqual(restarted.map(r => r.continuity), ["restart", "next"]);
  assert.equal(restarted[0].sequence, 0);
  assert.notEqual(restarted[0].epoch, rows[2].epoch);
  await appendFile(first.file, " ");
  await assert.rejects(q.read({ cursor: restarted[1].cursor }), /lite_journal_cursor/);
});

test("an incomplete final row never advances a cursor or skips a new epoch", linux, async t => {
  const q = await fixture(t);
  const { file, text } = await q.produce();
  await truncate(file, text.length - 1);
  const rows = await q.read();
  assert.equal(rows.length, 1);
  const cursor = rows[0].cursor;
  assert.deepEqual(await q.read({ cursor }), []);
  await appendFile(file, "\n");
  const [second] = await q.read({ cursor });
  assert.equal(second.sequence, 1);
  await truncate(file, text.length - 1);
  await assert.rejects(q.read({ cursor: second.cursor }), /lite_journal_partial/);
  await q.produce(10000);
  await assert.rejects(q.read({ cursor }), /lite_journal_partial/);
});

test("the first incomplete line is retried, and unjournaled originals are ignored", linux, async t => {
  const q = await fixture(t);
  const { file, text, name } = await q.produce();
  await writeFile(path.join(q.camera, name(2)), body(2));
  await truncate(file, 42);
  assert.deepEqual(await q.read(), []);
  await appendFile(file, text.slice(42));
  assert.equal((await q.read()).length, 2);
});

test("scope, duplicate camera, cursor and volume substitution fail closed", linux, async t => {
  const q = await fixture(t);
  const { file } = await q.produce();
  const [first] = await q.read();
  const a = q.options.cameraId;
  const sparse = [a]; sparse.length = 2;
  for (const args of [
    { cameraIds: sparse },
    { cameraId: randomUUID() }, { cameraIds: [a, a] }, { cameraIds: [a] },
    { cameraIds: [a, randomUUID()], cursor: first.cursor }, { cursor: "null" },
    { cursor: first.cursor.replace(first.digest, "0".repeat(64)) }, { cursor: "{}" },
    { limit: 0 }, { limit: 1025 }, { root: q.root + "/../" },
  ]) await assert.rejects(q.read(args), /lite_journal_/);
  await rename(file, path.join(q.root, "old"));
  await writeFile(file, await readFile(path.join(q.root, "old")), { mode: 0o600 });
  await assert.rejects(q.read({ cursor: first.cursor }), /lite_journal_cursor/);
});

test("a broken chain, clock, byte bound or scope fails even after recalculating the row digest", linux, async t => {
  const q = await fixture(t);
  const { file, text } = await q.produce();
  const [one, two] = text.trim().split("\n");
  for (const patch of [
    { previous: "0".repeat(64) }, { sequence: 3 }, { cameraId: randomUUID() },
    { epoch: randomUUID() }, { segment: "../../outside.ts" }, { bytes: 32 * 1024 ** 2 + 1 },
    { closeObserved: { wallMs: clock, monoUs: 0 } }, { relativeStartUs: 9000000 },
    { independentCivilProof: true }, { unknown: true },
  ]) {
    const payload = JSON.parse(two);
    delete payload.digest;
    Object.assign(payload, patch);
    const altered = { ...payload, digest: hash(JSON.stringify(payload)) };
    await writeFile(file, one + "\n" + JSON.stringify(altered) + "\n");
    await assert.rejects(q.read(), /lite_journal_/);
  }
  await writeFile(file, one + "\n" + "x".repeat(2000));
  await assert.rejects(q.read(), /lite_journal_oversized/);
});

test("mutable, symlinked, hardlinked or replaced originals cannot be emitted", linux, async t => {
  const q = await fixture(t);
  const { name, file } = await q.produce();
  const target = path.join(q.camera, name(1)), outside = path.join(q.root, "external");
  await chmod(file, 0o644);
  await assert.rejects(q.read(), /lite_journal_entry/);
  await chmod(file, 0o600);
  const g = readClosedSegments(q.options);
  assert.equal((await g.next()).done, false);
  await writeFile(target, body(5));
  await assert.rejects(g.next(), /lite_journal_changed/);
  await writeFile(target, body(1));
  await link(target, outside);
  await assert.rejects(q.read(), /lite_journal_source/);
  await unlink(target);
  await symlink(outside, target);
  await assert.rejects(q.read(), /lite_journal_source/);
  assert.deepEqual(await readFile(outside), body(1));
});

test("symlink components in root, camera or journal and malformed entries are rejected", linux, async t => {
  const q = await fixture(t);
  const { file } = await q.produce();
  const alias = path.join(q.root, "alias");
  await symlink(q.root, alias);
  await assert.rejects(q.read({ root: alias }), /lite_journal_unavailable/);
  await rename(file, path.join(q.root, "original"));
  await symlink(path.join(q.root, "original"), file);
  await assert.rejects(q.read(), /lite_journal_entry/);
  for (const name of [q.journal, q.camera]) {
    await rename(name, name + "-old");
    await symlink(name + "-old", name);
    await assert.rejects(q.read(), /lite_journal_unavailable/);
  }
});

test("real FFmpeg segment list and Agent journal preserve synthetic H.264 and H.265 bytes", {
  skip: linux.skip || spawnSync("ffmpeg", ["-version"]).status !== 0, timeout: 30000,
}, async t => {
  const q = await fixture(t);
  let cursor: string | undefined;
  for (const [i, codec] of ["libx264", "libx265"].entries()) {
    const prefix = String(clock + i * 10000) + "-";
    const ffmpeg = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=160x96:rate=4",
      "-t", "8", "-c:v", codec, "-threads", "1", "-g", "12", "-preset", "ultrafast",
      ...(codec === "libx265" ? ["-x265-params", "pools=none:log-level=error:scenecut=0"] : ["-sc_threshold", "0"]),
      "-f", "segment", "-segment_time", "3", "-segment_format", "mpegts", "-reset_timestamps", "1",
      "-segment_list_type", "csv", "-segment_list", "pipe:1", path.join(q.camera, prefix + "%06d.ts"),
    ], { timeout: 10000 });
    assert.equal(ffmpeg.status, 0);
    let failed = false;
    const writer = beginRubiClosureJournal({
      cameraId: q.options.cameraId, directory: q.camera, prefix,
      protect: () => () => {}, report: () => { failed = true; },
      readFilesystem: async () => ({ bsize: 4096, bavail: 10000000 }),
    });
    assert.ok(writer);
    writer.ingest(ffmpeg.stdout);
    await writer.finish();
    assert.equal(failed, false);
    const rows = await q.read({ cursor });
    assert.equal(rows.length, 3);
    assert.equal(rows[0].continuity, i === 0 ? "start" : "restart");
    for (const row of rows) {
      const original = await readFile(path.join(q.camera, row.name));
      assert.deepEqual(original, row.body);
      assert.equal(hash(original), row.sha256);
    }
    cursor = rows.at(-1)!.cursor;
  }
});

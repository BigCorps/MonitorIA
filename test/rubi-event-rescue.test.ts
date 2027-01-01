import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { eventRescue } from "../app/dashboard/events/[eventId]/event-rescue";

const event = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  sourceKind: "live_camera" as const,
  startedAt: "2026-12-31T12:00:00-03:00",
  endedAt: "2026-12-31T12:01:00-03:00",
};
const row = {
  eventId: event.id, fromMs: Date.parse(event.startedAt), toMs: Date.parse(event.endedAt),
  partial: false, total: 1, index: 1,
};
const other = { ...row, eventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };

test("o vídeo normal tem prioridade e gravações importadas ficam fora", () => {
  assert.equal(eventRescue(event, true, [row]), null);
  assert.equal(eventRescue(event, true, [other]), null);
  assert.equal(eventRescue({ ...event, sourceKind: "local_recording" }, false, [row]), null);
  assert.equal(eventRescue(event, false), null);
});

test("o Caixa usa o evento exato e mantém os trechos privados separados", () => {
  const one = { ...row, partial: true, total: 2 };
  const match = eventRescue(event, false, [one, { ...one, index: 2 }]);
  assert.equal(match?.direct, true);
  assert.equal(match?.partial, true);
  assert.deepEqual(match?.clips.map(clip => clip.url), [1, 2].map(i => `/api/pdv/rubi-rescue/${event.id}/${i}`));
  assert.doesNotMatch(JSON.stringify(match), /download|recuperad|resgatad/i);
  assert.equal(eventRescue(event, false, [row, row]), null);
  assert.equal(eventRescue(event, false, [row, other]), null);
});

test("outro ângulo só oferece contexto quando os intervalos se cruzam", () => {
  const match = eventRescue(event, false, [other]);
  assert.equal(match?.direct, false);
  assert.equal(match?.clips[0]?.url, `/api/pdv/rubi-rescue/${other.eventId}/1`);
  assert.equal(eventRescue({ ...event, endedAt: null }, false, [other]), null);
  assert.equal(eventRescue(event, false, [{ ...other, fromMs: row.toMs, toMs: row.toMs + 1 }]), null);
  assert.equal(eventRescue(event, false, [{ ...other, fromMs: row.fromMs - 1, toMs: row.fromMs }]), null);
  assert.equal(eventRescue(event, false, [{ ...other, eventId: "../asset" }]), null);
});

test("o detalhe usa o mesmo player, sem aba, lista ou download alternativo", async () => {
  const read = (name: string) => readFile(new URL(`../app/dashboard/events/[eventId]/${name}.tsx`, import.meta.url), "utf8");
  const [page, media] = await Promise.all([read("page"), read("event-media")]);
  assert.match(page, /if \(!event\) notFound\(\);[\s\S]*event\.sourceKind === "live_camera" && !clipAsset[\s\S]*loadEventRescues\(organization.id, \[event\]\)/);
  assert.match(page, /rescueByEvent\?\.get\(event.id\)/);
  assert.equal(media.match(/<SpeedControlledVideo/g)?.length, 1);
  assert.equal(media.match(/role="tab"/g)?.length, 2);
  assert.match(media, /clip && !active \? \([\s\S]*\?download=1/);
  assert.match(media, /!context && !mediaGeometry && images\[0\]/);
  assert.match(media, /active \? active.url : /);
  assert.doesNotMatch(page + media, /recuperad[oa]|resgatad[oa]/i);
});

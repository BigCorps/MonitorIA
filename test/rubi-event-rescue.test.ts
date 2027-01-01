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

import {eventAngle,eventPart,eventVideo} from "../src/pdv-legal/rubi-event-period";
import {selectEventVideo} from "../app/dashboard/events/[eventId]/event-rescue";
const start=Date.parse(event.startedAt),day=86400000,now=start+day;
const visible={...event,siteId:"site",cameraId:"g"};
const parent={id:other.eventId,revision:"1".repeat(64),lookup:"a".repeat(64),fromMs:start-10_000,toMs:start+170_000};
const path="/api/pdv/rubi-session/"+parent.id+"/";
const ref="9".repeat(64);
const panel={startMs:parent.fromMs,endMs:parent.toMs,generalPath:path+ref+"/ordinary",checkoutPath:path+ref+"/onii"};

test("a fonte do mesmo período respeita prazo, unidade, câmera e início da Rubi",()=>{
 const angle=(extra:Partial<typeof visible>)=>eventAngle({...visible,...extra},"site","g","c",now);
 assert.equal(angle({}),"Geral");
 assert.equal(angle({cameraId:"c"}),"Caixa");
 for(const change of [{siteId:"outra"},{cameraId:"outra"},{endedAt:event.startedAt},
  {startedAt:"2026-12-29T23:59:00-03:00"},{endedAt:"invalid"}])assert.equal(angle(change),null);
 assert.equal(eventAngle(visible,"site","g","c",start+7*day),null);
 assert.equal(eventAngle(visible,"site","g","g",now),null);
});
test("o vídeo é o da mesma câmera e inicia dentro da parte, sem aceitar página, papel ou parte trocados",()=>{
 const selected=eventPart(parent,visible)!;
 assert.equal(selected.start,10);assert.equal(selected.end,70);
 assert.equal(eventVideo(parent.id,"Geral",selected,panel)?.url,panel.generalPath+"#t=10,70");
 assert.equal(eventVideo(parent.id,"Caixa",selected,panel)?.url,panel.checkoutPath+"#t=10,70");
 for(const fields of [{generalPath:panel.checkoutPath},{generalPath:path+"1-"+ref+"/ordinary"},
  {generalPath:"https://invalid/"+ref},{startMs:start},{endMs:panel.endMs+1}])
  assert.equal(eventVideo(parent.id,"Geral",selected,{...panel,...fields}),null);
 assert.equal(eventVideo(visible.id,"Geral",selected,panel),null);
});
test("visita longa aceita a parte correta, nunca um trecho que corta o evento",()=>{
 const long={...parent,fromMs:start-240_000,toMs:start+480_000};
 const part=eventPart(long,visible)!;
 assert.equal(part.number,2);assert.equal(part.start,0);
 assert.equal(eventPart(long,{...visible,startedAt:new Date(start-1).toISOString()}),null);
 assert.equal(eventPart(parent,{...visible,endedAt:new Date(parent.toMs+1).toISOString()}),null);
 assert.equal(eventPart(parent,{...visible,endedAt:null}),null);
 const second={...panel,startMs:start,endMs:start+240_000,generalPath:path+"1-"+ref+"/ordinary"};
 assert.ok(eventVideo(parent.id,"Geral",part,second));
 assert.equal(eventVideo(parent.id,"Geral",part,panel),null);
});
test("clipe do próprio evento tem prioridade, mesma câmera precede outro ângulo",()=>{
 const period=eventVideo(parent.id,"Geral",eventPart(parent,visible)!,panel)!;
 const direct=eventRescue(event,false,[row]),context=eventRescue(event,false,[other]);
 assert.equal(selectEventVideo(direct,period),direct);
 assert.deepEqual(selectEventVideo(context,period)?.clips,[period]);
 assert.equal(selectEventVideo(context,null),context);
 assert.equal(selectEventVideo(null,null),null);
});

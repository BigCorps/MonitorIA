import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const read = (path: string) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("controle de vídeo contém 4x e mantém 1x como padrão", async () => {
  const code = await read("src/components/video/speed-controlled-video.tsx");
  assert.match(code, /EVENT_VIDEO_SPEEDS = \[0\.5, 1, 1\.5, 2, 3, 4\]/);
  assert.match(code, /useState\(1\)/);
  assert.match(code, /video\.playbackRate = nextSpeed/);
  assert.match(code, /setSpeed\(video\.playbackRate\)/);
  assert.match(code, /onRateChange=\{\(event\) => \{/);
  assert.match(code, /aria-pressed=\{speed === rate\}/);
  assert.match(code, /onLoadedMetadata\?\.\(event\)/);
  assert.match(code, /<video/);
  assert.match(code, /\{\.\.\.videoProps\}/);
});

test("acontecimentos regulares reproduzem MP4 com 4x e preservam download", async () => {
  const code = await read("app/dashboard/events/[eventId]/event-media.tsx");
  assert.match(code, /<SpeedControlledVideo/);
  assert.match(code, /<\/SpeedControlledVideo>/);
  assert.match(code, /preload="metadata"/);
  assert.match(code, /\/api\/storage-assets\/\$\{clip\.id\}/);
  assert.match(code, /\?download=1/);
  assert.match(code, /setClipDurationSeconds/);
});

test("vendas PDV preservam trechos e cada vídeo tem velocidade independente", async () => {
  const code = await read("app/dashboard/events/pdv-sale/sale-media.tsx");
  assert.match(code, /videos\.map\(\(video,index\)=>/);
  assert.match(code, /key=\{video\.id\}/);
  assert.match(code, /<SpeedControlledVideo controls/);
  assert.match(code, /<source src=\{video\.url\} type="video\/mp4"\/>/);
  assert.match(code, /video\.downloadUrl/);
});

test("onboarding VIP utiliza o player 4x em acontecimentos de teste", async () => {
  const [component, events] = await Promise.all([
    read("app/vip/onboarding/vip-event-media.tsx"),
    read("app/vip/onboarding/vip-trial-events.tsx"),
  ]);
  assert.match(component, /<SpeedControlledVideo controls autoPlay playsInline/);
  assert.match(component, /onError=\{\(\) => setFailed\(true\)\}/);
  assert.match(component, /onClick=\{\(\) => \{ setPlaying\(false\); setFailed\(false\); \}\}/);
  assert.match(events, /<VipEventMedia title=\{title\}/);
});

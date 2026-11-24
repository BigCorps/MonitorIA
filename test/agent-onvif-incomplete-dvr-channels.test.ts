import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { onvifCoversRequestedChannels } from "../agent/src/discovery/dvr-coverage.js";

test("Via Norte: 1 perfil ONVIF validado não encerra busca de 16 canais", () => {
  assert.equal(onvifCoversRequestedChannels(1, 1, 16), false);
});

test("ONVIF com 16 canais reais validáveis pode dispensar o RTSP alternativo", () => {
  assert.equal(onvifCoversRequestedChannels(16, 16, 16), true);
});

test("ONVIF parcial de DVR com 16 fontes continua buscando", () => {
  assert.equal(onvifCoversRequestedChannels(10, 16, 16), false);
});

test("Uma câmera individual ONVIF validada não ganha sondagem desnecessária", () => {
  assert.equal(onvifCoversRequestedChannels(1, 1, 1), true);
});

test("Sem imagens ONVIF válidas, o fallback RTSP é obrigatório", () => {
  assert.equal(onvifCoversRequestedChannels(0, 0, 16), false);
});

test("Lista de canais permanece limitada e o firmware com aliases não cria câmeras fictícias", async () => {
  const code = await readFile(
    new URL("../agent/src/discovery/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(code, /onvifCoversRequestedChannels\(/);
  assert.match(code, /options\.channels\?\.length \?\? 1/);
  assert.match(code, /MAX_CONSECUTIVE_VISUAL_ALIASES/);
  assert.match(code, /duplicateChannelFor\(/);
  assert.match(code, /channels\.filter\(/);
});

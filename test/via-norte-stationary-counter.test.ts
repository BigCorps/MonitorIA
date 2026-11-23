import assert from "node:assert/strict";
import test from "node:test";
import { AnalyzedEventSchema } from "../src/contracts/analyzed-event.js";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence.js";
import {
  guardViaNorteUnverifiedCounterMovement,
  isViaNorteUnverifiedCounterClaim,
} from "../src/lib/event-analysis.js";

const viaNorte = {
  organizationId: "85cae213-d3eb-4e91-abea-b6db7be4f866",
  cameraId: "9237b444-7901-47ba-bbce-05b519cec44f",
};

function counterEvent(overrides: Record<string, unknown> = {}) {
  return AnalyzedEventSchema.parse({
    schemaVersion: "1.5",
    headline: "Itens amarelos movidos/retirados na bancada do balcão",
    primaryEventType: "object_removed",
    summary: "Sequência de movimento visível na bancada frontal: itens amarelos nas embalagens amarelas são movidos/retirados da superfície ao longo do balcão.",
    observations: [{
      type: "object_removed",
      description: "Itens amarelos na bancada frontal são movidos/retirados",
      offsetSeconds: 0,
      confidence: 0.85,
      zoneIds: [],
    }],
    people: [],
    vehicles: [],
    objects: [{
      label: "embalagens amarelas",
      state: "present",
      color: "yellow",
      localTrackId: "o1",
      confidence: 0.8,
      zoneIds: [],
    }],
    stateObservations: [],
    sessionSignals: [],
    entityRelations: [],
    sceneComplexity: { ...EmptySceneComplexity },
    zoneIds: [],
    tags: [],
    confidence: 0.88,
    requiresReview: true,
    reviewReasons: ["possível ocultação de itens durante o movimento"],
    ...overrides,
  });
}

test("Via Norte: movimento genérico de pacotes amarelos não vira acontecimento", () => {
  const guarded = guardViaNorteUnverifiedCounterMovement(counterEvent(), viaNorte);
  assert.equal(guarded.primaryEventType, "no_relevant_change");
  assert.equal(guarded.requiresReview, false);
  assert.deepEqual(guarded.observations, []);
  assert.ok(guarded.tags.includes("via_norte_counter_false_motion_guard"));
});

test("Via Norte: histórico genérico equivocado não contamina novas análises", () => {
  assert.equal(isViaNorteUnverifiedCounterClaim({
    ...viaNorte,
    primaryEventType: "object_removed",
    headline: "Itens amarelos movidos/retirados na bancada do balcão",
    summary: "Itens amarelos na bancada foram movidos sem relação com pessoa.",
  }), true);
});

test("Via Norte: ocultação explícita em bolsa permanece para análise e revisão", () => {
  const input = counterEvent({
    headline: "Produto amarelo colocado dentro de bolsa pessoal na bancada",
    summary: "Pessoa coloca produto na bolsa e oculta mercadoria.",
  });
  const guarded = guardViaNorteUnverifiedCounterMovement(input, viaNorte);
  assert.equal(guarded.primaryEventType, "object_removed");
  assert.equal(guarded.requiresReview, true);
});

test("Via Norte: abertura de embalagem permanece como acontecimento", () => {
  const input = counterEvent({
    headline: "Embalagem amarela aberta na bancada do açougue",
    summary: "Pessoa abre a embalagem e consome um alimento.",
  });
  const guarded = guardViaNorteUnverifiedCounterMovement(input, viaNorte);
  assert.equal(guarded.primaryEventType, "object_removed");
});

test("Outras câmeras não sofrem filtragem do piloto Via Norte", () => {
  const input = counterEvent();
  const guarded = guardViaNorteUnverifiedCounterMovement(input, {
    organizationId: viaNorte.organizationId,
    cameraId: "4b95f1b5-56e1-4ea2-a613-69e8b7bb9b71",
  });
  assert.equal(guarded.primaryEventType, "object_removed");
  assert.equal(guarded.headline, input.headline);
});

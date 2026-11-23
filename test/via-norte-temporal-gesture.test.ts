import assert from "node:assert/strict";
import test from "node:test";
import {
  assessViaNorteGesture,
  selectViaNorteTemporalFrames,
  type GestureEvidenceInput,
} from "../src/lib/via-norte-temporal-gesture.js";

const frames = [
  { label: "start" as const, capturedAt: "2026-11-23T22:10:00Z" },
  { label: "peak" as const, capturedAt: "2026-11-23T22:10:06Z" },
  { label: "end" as const, capturedAt: "2026-11-23T22:10:14Z" },
];
const people = [{ localTrackId: "p1", confidence: 0.9 }];
const objects = [{ localTrackId: "o1", confidence: 0.9 }];

function obs(description: string, offsetSeconds: number, confidence=0.89) {
  return { description, offsetSeconds, confidence };
}

function input(overrides: Partial<GestureEvidenceInput> = {}): GestureEvidenceInput {
  return {
    frames, people, objects,
    observations: [
      obs("Cliente pega pacote de biscoito com a mão.", 1),
      obs("Cliente colocou o pacote de biscoito dentro da bolsa pessoal.", 9),
    ],
    entityRelations: [],
    ...overrides,
  };
}

test("Via Norte: gesto mão -> produto -> bolsa em dois momentos é relevante", () => {
  const r = assessViaNorteGesture(input());
  assert.equal(r.status, "confirmed");
  assert.equal(r.kind, "concealment");
  assert.equal(r.reason, "same_actor_object_temporal_sequence");
  assert.deepEqual(r.evidenceOffsets, [1, 9]);
});

test("Via Norte: bebida consumida com relação pessoa-objeto é relevante", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Pessoa bebendo refrigerante no corredor.", 6)],
    entityRelations: [{
      relationType: "interacts_with",
      subjectType: "person", subjectTrackId: "p1",
      objectType: "object", objectTrackId: "o1",
      description: "Pessoa bebendo refrigerante da garrafa.",
      offsetSeconds: 6, confidence: 0.88,
    }],
  }));
  assert.equal(r.status, "confirmed");
  assert.equal(r.kind, "consumption");
  assert.equal(r.reason, "linked_person_product_action");
});

test("Via Norte: abertura visual de embalagem com relação é relevante", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Pessoa abre a embalagem de biscoito.", 7)],
    entityRelations: [{
      relationType: "opens", subjectType: "person", subjectTrackId: "p1",
      objectType: "object", objectTrackId: "o1",
      description: "Pessoa abre a embalagem do produto.",
      offsetSeconds: 7, confidence: 0.8,
    }],
  }));
  assert.equal(r.status, "confirmed");
  assert.equal(r.kind, "opening");
});

test("Via Norte: 19h45, pacote amarelo parado e cliente próximo não geram ocorrência", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Pessoa próxima ao balcão; pacotes amarelos expostos.", 0)],
  }));
  assert.equal(r.status, "irrelevant");
});

test("Via Norte: título de ocultação não sustenta observação genérica", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Pessoa com bolsa próxima de mercadorias.", 6)],
  }));
  assert.equal(r.status, "irrelevant");
});

test("Via Norte: atendimento e entrega regular não são gestos de perda", () => {
  const r = assessViaNorteGesture(input({
    observations: [
      obs("Funcionário pega produto no balcão do açougue.", 1),
      obs("Funcionário entrega pacote ao cliente depois de embalar.", 8),
    ],
  }));
  assert.equal(r.status, "irrelevant");
});

test("Via Norte: única alegação 'colocou produto na bolsa' não comprova sequência", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Cliente colocou produto dentro da bolsa pessoal.", 7)],
  }));
  assert.equal(r.status, "unverified");
});

test("Via Norte: um único quadro não comprova ação, mesmo com relato estruturado", () => {
  const r = assessViaNorteGesture(input({
    frames: [frames[1]],
  }));
  assert.equal(r.status, "unverified");
  assert.equal(r.reason, "insufficient_temporal_frames");
});

test("Via Norte: quadros simultâneos não comprovam movimento temporal", () => {
  const r = assessViaNorteGesture(input({
    frames: [
      { label: "start", capturedAt: "2026-11-23T22:10:00Z" },
      { label: "peak", capturedAt: "2026-11-23T22:10:01Z" },
      { label: "end", capturedAt: "2026-11-23T22:10:02Z" },
    ],
  }));
  assert.equal(r.status, "unverified");
});

test("Via Norte: pessoas múltiplas impedem associação não rastreada", () => {
  const r = assessViaNorteGesture(input({
    people: [...people, {localTrackId:"p2",confidence:0.9}],
  }));
  assert.equal(r.status, "unverified");
});

test("Via Norte: relação pessoa-produto explícita permite cena com múltiplas pessoas", () => {
  const r = assessViaNorteGesture(input({
    people: [...people, {localTrackId:"p2",confidence:0.9}],
    observations: [obs("Cliente colocou pacote de biscoito dentro da bolsa pessoal.", 9)],
    entityRelations: [{
      relationType: "places",
      subjectType: "person", subjectTrackId: "p1",
      objectType: "object", objectTrackId: "o1",
      description: "Pessoa colocou pacote de biscoito dentro da bolsa.",
      offsetSeconds: 9, confidence: 0.85,
    }],
  }));
  assert.equal(r.status, "confirmed");
  assert.equal(r.kind, "concealment");
});

test("Via Norte: não vincula relação a pessoa ou produto não rastreado", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Pessoa abre uma embalagem de biscoito.", 8)],
    entityRelations: [{
      relationType: "opens", subjectType: "person", subjectTrackId: "p9",
      objectType: "object", objectTrackId: "o1",
      description: "Pessoa abre a embalagem do biscoito.",
      offsetSeconds: 8, confidence: 0.95,
    }],
  }));
  assert.equal(r.status, "unverified");
});

test("Via Norte: frases de incerteza nunca confirmam consumo", () => {
  const r = assessViaNorteGesture(input({
    observations: [obs("Pessoa possivelmente consumindo bebida sem evidência clara.", 9)],
  }));
  assert.equal(r.status, "irrelevant");
});

test("Via Norte: gestos descritos após o final do vídeo são inválidos", () => {
  const r = assessViaNorteGesture(input({
    observations: [
      obs("Cliente pega pacote de biscoito.", 2),
      obs("Cliente colocou pacote de biscoito dentro da bolsa pessoal.", 400),
    ],
  }));
  assert.equal(r.status, "irrelevant");
});

test("Via Norte: seleciona início, pico e fim sem duplicar imagens", () => {
  const raw = [
    frames[2],
    {label:"extra" as const,capturedAt:"2026-11-23T22:10:03Z"},
    frames[1],
    frames[0],
  ];
  const selected = selectViaNorteTemporalFrames(raw);
  assert.deepEqual(selected.map(f => f.label), ["start","peak","end"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import { EmptySceneComplexity } from "../src/contracts/scene-intelligence.js";
import {
  EVENT_REVIEW_CONFIDENCE_THRESHOLD,
  normalizeAnalyzedEventZones,
} from "../src/lib/event-analysis.js";

function eventWith(
  confidence: number,
  primaryEventType:
    | "object_removed"
    | "vehicle_present"
    | "person_present"
    | "no_relevant_change" = "vehicle_present",
  requiresReview = false,
  reviewReasons: string[] = [],
) {
  return {
    schemaVersion: "1.5" as const,
    headline:
      primaryEventType === "no_relevant_change"
        ? "Sem mudança relevante"
        : "Acontecimento detectado",
    primaryEventType,
    summary:
      primaryEventType === "no_relevant_change"
        ? "Nenhuma mudança relevante foi confirmada."
        : "A IA detectou um acontecimento visual relevante.",
    observations: [],
    people: [],
    vehicles: [],
    objects: [],
    stateObservations: [],
    sessionSignals: [],
    entityRelations: [],
    sceneComplexity: {
      ...EmptySceneComplexity,
      notes: [...EmptySceneComplexity.notes],
    },
    zoneIds: [],
    tags: [] as string[],
    confidence,
    requiresReview,
    reviewReasons,
  };
}

test("evento relevante com confiança zero sempre exige revisão", () => {
  const result = normalizeAnalyzedEventZones(
    eventWith(0),
    new Set<string>(),
  );

  assert.equal(result.requiresReview, true);
  assert.equal(result.primaryEventType, "other");
  assert.notEqual(result.primaryEventType, "no_relevant_change");
  assert.ok(
    result.reviewReasons.includes("low_event_confidence"),
  );
  assert.ok(
    result.reviewReasons.includes("zero_event_confidence"),
  );
});

test("retirada com confiança zero e sem evidência vira incerteza, preservando o resultado original", () => {
  const original = eventWith(0, "object_removed");
  original.headline = "Objeto removido do caixa";
  original.summary = "Um objeto foi retirado.";
  original.tags = ["object_removed", "retirada"];
  const before = JSON.stringify(original);
  const result = normalizeAnalyzedEventZones(original, new Set<string>());
  assert.equal(JSON.stringify(original), before, "não alterar o payload bruto do fornecedor");
  assert.equal(result.primaryEventType, "other");
  assert.equal(result.confidence, 0);
  assert.equal(result.requiresReview, true);
  assert.match(result.headline, /inconclusiva/);
  assert.doesNotMatch(result.summary, /objeto foi retirado/i);
  assert.deepEqual(result.tags, ["unconfirmed_event"]);
  assert.ok(result.reviewReasons.includes("event_claim_unconfirmed"));
  assert.deepEqual(result.observations, []);
  assert.deepEqual(result.objects, []);
  assert.deepEqual(result.people, []);
  assert.deepEqual(result.stateObservations, []);
  assert.deepEqual(result.sessionSignals, []);
  assert.deepEqual(result.entityRelations, []);
});

test("retirada sem evidência verificável não é confirmada nem com confiança positiva", () => {
  const result = normalizeAnalyzedEventZones(eventWith(0.2, "object_removed"), new Set<string>());
  assert.equal(result.primaryEventType, "other");
  assert.equal(result.requiresReview, true);
  assert.equal(result.reviewReasons.includes("removal_evidence_unverified"), true);
});

test("claims residuais de retirada não sobrevivem à projeção e não acionam o predicado SQL de aviso", async () => {
  const original = {
    ...eventWith(0.99, "object_removed"),
    tags: ["object_removed", "objeto_removido"],
    observations: [{type: "object_removed" as const, offsetSeconds: 1, description: "Retirada sugerida", zoneIds: [], confidence: 0.9}],
    objects: [{localTrackId: null, label: "caixa", color: null, state: "removed" as const, zoneIds: [], confidence: 0.9}],
  };
  const before = structuredClone(original);
  const projected = normalizeAnalyzedEventZones(original, new Set<string>());
  const removedCounts = [projected.observations.filter(o => o.type === "object_removed").length,
    projected.objects.filter(o => o.state === "removed").length];
  assert.deepEqual(original, before);
  assert.deepEqual(projected.observations, []);
  assert.deepEqual(projected.objects, []);
  assert.equal(projected.primaryEventType, "other");
  assert.equal(projected.requiresReview, true);
  assert.equal(projected.confidence, 0);
  assert.ok(projected.reviewReasons.includes("removal_evidence_unverified"));
  assert.equal(projected.reviewReasons.includes("zero_event_confidence"), false, "não inventar confiança bruta zero");
  assert.deepEqual(normalizeAnalyzedEventZones(projected, new Set<string>()), projected, "recovery pago é idempotente");
  // Execute the existing production alert predicate, even with a threshold of
  // zero. No copy of that predicate is maintained in the implementation/test.
  const migration = readFileSync("supabase/migrations/20260808193000_phase12_launch_gate_intelligent_alerts.sql", "utf8");
  const section = migration.slice(migration.indexOf("'object_removed:' || e.id"));
  const predicate = section.slice(section.indexOf("where e.deleted_at"), section.indexOf(";", section.indexOf("where e.deleted_at"))).replace(/\bv_now\b/g, "CURRENT_TIMESTAMP");
  const db = new PGlite();
  try {
    const matches = async (event: typeof projected) => (await db.query<{n: number}>(`
      SELECT count(*)::int n FROM (
        SELECT $1::jsonb->>'primaryEventType' primary_event_type,
          ARRAY(SELECT jsonb_array_elements_text($1::jsonb->'tags')) tags,
          ($1::jsonb->>'confidence')::numeric confidence,
          NULL::timestamptz deleted_at, CURRENT_TIMESTAMP started_at
      ) e CROSS JOIN (SELECT true enabled, ARRAY['object_removed']::text[] enabled_codes, 0::numeric minimum_confidence) s
      ${predicate}`, [JSON.stringify(event)])).rows[0]!.n;
    assert.equal(await matches(original), 1, "fixture realmente ativa o aviso sem a guarda");
    assert.equal(await matches(projected), 0);
    const noChangeRaw = {...original, primaryEventType: "no_relevant_change" as const};
    const noChange = normalizeAnalyzedEventZones(noChangeRaw, new Set<string>());
    assert.equal(await matches(noChangeRaw), 1, "a tag residual também ativava o predicado");
    assert.equal(await matches(noChange), 0);
    assert.equal(noChange.primaryEventType, "no_relevant_change");
    assert.equal(noChange.requiresReview, false);
    const independentRaw = {...original, primaryEventType: "person_present" as const};
    const independent = normalizeAnalyzedEventZones(independentRaw, new Set<string>());
    assert.equal(await matches(independentRaw), 1);
    assert.equal(await matches(independent), 0);
    assert.equal(independent.primaryEventType, "person_present");
    assert.equal(independent.confidence, 0.99);
    assert.deepEqual(removedCounts, [0, 0]);
  } finally { await db.close(); }
});

test("retirada secundária é removida sem apagar classificação independente positiva", () => {
  for (const claim of [
    {tags: ["object_removed"]},
    {tags: ["objeto_removido"]},
    {tags: ["retirada_de_objeto"]},
    {observations: [{type: "object_removed" as const, offsetSeconds: 1, description: "Retirada sugerida", zoneIds: [], confidence: 0.99}]},
    {objects: [{localTrackId: null, label: "caixa", color: null, state: "removed" as const, zoneIds: [], confidence: 0.99}]},
  ]) {
    const result = normalizeAnalyzedEventZones({...eventWith(0.99, "person_present"), ...claim}, new Set<string>());
    assert.equal(result.primaryEventType, "person_present");
    assert.equal(result.confidence, 0.99);
    assert.equal(result.requiresReview, true);
    assert.deepEqual(result.observations, []);
    assert.deepEqual(result.objects, []);
    assert.deepEqual(result.tags, []);
  }
});

test("no_relevant_change com tag de retirada residual mantém ausência sem criar revisão", () => {
  const raw = {...eventWith(0, "no_relevant_change"), tags: ["object_removed", "retirada_de_objeto"]};
  const result = normalizeAnalyzedEventZones(raw, new Set<string>());
  assert.equal(result.primaryEventType, "no_relevant_change");
  assert.equal(result.requiresReview, false);
  assert.deepEqual(result.reviewReasons, []);
  assert.deepEqual(result.tags, []);
  assert.deepEqual(raw.tags, ["object_removed", "retirada_de_objeto"]);
});

test("pessoa positiva e contexto de retirada de pedidos preservam pessoas e tipo, sem alias de aviso", () => {
  const person = {localTrackId: "p1", role: "customer" as const, roleConfidence: 0.9,
    upperClothingColor: null, lowerClothingColor: null, accessories: [], carrying: [], zoneIds: [], confidence: 0.9};
  const raw = {...eventWith(0.9, "person_present"), schemaVersion: "1.1" as const,
    people: [person], tags: ["retirada_de_pedidos", "cliente"]};
  const result = normalizeAnalyzedEventZones(raw, new Set<string>());
  assert.equal(result.primaryEventType, "person_present");
  assert.equal(result.confidence, 0.9);
  assert.equal(result.people.length, 1);
  assert.equal(result.people[0]!.localTrackId, "p1");
  assert.deepEqual(result.tags, ["cliente"]);
  assert.deepEqual(raw.people, [person]);
});

test("evento relevante abaixo de 35% exige revisão", () => {
  const result = normalizeAnalyzedEventZones(
    eventWith(EVENT_REVIEW_CONFIDENCE_THRESHOLD - 0.01),
    new Set<string>(),
  );

  assert.equal(result.requiresReview, true);
  assert.ok(
    result.reviewReasons.includes("low_event_confidence"),
  );
  assert.equal(
    result.reviewReasons.includes("zero_event_confidence"),
    false,
  );
});

test("evento relevante com 35% ou mais preserva decisão do modelo", () => {
  const result = normalizeAnalyzedEventZones(
    eventWith(EVENT_REVIEW_CONFIDENCE_THRESHOLD),
    new Set<string>(),
  );

  assert.equal(result.requiresReview, false);
  assert.deepEqual(result.reviewReasons, []);
});

test("guarda preserva motivos de revisão já informados sem duplicar", () => {
  const result = normalizeAnalyzedEventZones(
    eventWith(
      0.2,
      "person_present",
      true,
      ["occlusion", "low_event_confidence"],
    ),
    new Set<string>(),
  );

  assert.equal(result.requiresReview, true);
  assert.deepEqual(
    result.reviewReasons.sort(),
    ["low_event_confidence", "occlusion"].sort(),
  );
});

test("no_relevant_change não cria fila de revisão só por confiança baixa", () => {
  const result = normalizeAnalyzedEventZones(
    eventWith(0, "no_relevant_change"),
    new Set<string>(),
  );

  assert.equal(result.requiresReview, false);
  assert.deepEqual(result.reviewReasons, []);
});

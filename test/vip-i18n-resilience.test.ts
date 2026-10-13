import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { eventTypeLabel, vipEventTypeLabel } from "../src/lib/event-labels";
import { salesTrialEventTypeLabel } from "../src/lib/trial-results";

test("VIP: principais acontecimentos são sempre apresentados em português", () => {
  const cases: Record<string,string> = {
    "Other": "Outros acontecimentos",
    "Object Moved": "Objeto movido",
    "object_moved": "Objeto movido",
    "Person Entered": "Pessoa entrou",
    "person_entered": "Pessoa entrou",
    "person_exited": "Pessoa saiu",
    "person_present": "Pessoa presente",
    "vehicle_stopped": "Veículo parou",
    "object_appeared": "Objeto apareceu",
    "unknown_new_code": "Acontecimento não classificado",
  };
  for (const [code, portuguese] of Object.entries(cases)) {
    assert.equal(vipEventTypeLabel(code), portuguese);
    if (code !== "unknown_new_code") assert.equal(eventTypeLabel(code), portuguese);
    assert.equal(salesTrialEventTypeLabel(code), portuguese);
  }
});

test("VIP: layout usa rótulos traduzidos, sem alterar códigos gravados", async () => {
  const [closing, events, results] = await Promise.all([
    readFile(new URL("../app/vip/closing/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/vip/onboarding/vip-trial-events.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/trial-results.ts", import.meta.url), "utf8"),
  ]);
  assert.match(closing, /salesTrialEventTypeLabel\(item\.type\)/);
  assert.match(events, /vipEventTypeLabel\(event\.type\)/);
  assert.match(results, /salesTrialEventTypeLabel\(type\)/);
  assert.doesNotMatch(results, /EVENT_TYPE_LABELS: Record<string, string>/);
});

test("VIP: erro na amostra opcional não pode derrubar a consulta principal", async () => {
  const route = await readFile(new URL("../app/api/assistant/query/route.ts", import.meta.url), "utf8");
  assert.match(route, /assistant_vip_examples_unavailable/);
  assert.match(route, /const valid = sampleError \? \[\]/);
  assert.doesNotMatch(route, /throw new Error\("vip_pilot_sample_unavailable"\)/);
  assert.match(route, /assistant_vip_scope_unavailable/);
  assert.match(route, /assistant_vip_plan_unavailable/);
});

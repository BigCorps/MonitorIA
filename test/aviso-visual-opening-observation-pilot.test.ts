import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const x=readFileSync("supabase/migrations/20261021093500_aviso_visual_opening_observation_pilot.sql","utf8");
test("opening requires fresh, verified 80%+ closed-to-open transition and pilot consent",()=>{
  assert.match(x,/enabled boolean NOT NULL DEFAULT false/);
  assert.match(x,/visual_opening_observation_pilot_v1/);
  assert.match(x,/previous_visible_state IN \('closed','opening'\)/);
  assert.match(x,/o\.transition_visible=true AND o\.visibility='clear'/);
  assert.match(x,/o\.confidence>=greatest\(0\.80/);
  assert.match(x,/JOIN private\.aviso_visual_opening_fallback_pilots pilot/);
  assert.match(x,/o\.observed_at BETWEEN clock_timestamp\(\)-interval '15 minutes'/);
  assert.match(x,/e\.created_at>=coalesce\(r\.activated_at,r\.created_at\)/);
  assert.match(x,/e\.expires_at>clock_timestamp\(\)/);
  assert.doesNotMatch(x,/UPDATE public\.events/);
  assert.doesNotMatch(x,/UPDATE private\.aviso_runtime/);
});

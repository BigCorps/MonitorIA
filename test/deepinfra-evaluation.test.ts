import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCompletion, EVALUATION_MODELS } from "../src/vision/deepinfra-evaluation";
import type OpenAI from "openai";
function response(content: string, finish = "stop", usage = true) {
  return { id: "eval-test", choices: [{ message: { content }, finish_reason: finish }], ...(usage ? { usage: { prompt_tokens: 10000, completion_tokens: 6000, prompt_tokens_details: { cached_tokens: 2000 } } } : {}) } as OpenAI.Chat.Completions.ChatCompletion;
}
test("rejected paid completions retain cost and token totals", () => {
  const result = evaluateCompletion(response("{", "length"), EVALUATION_MODELS[1], false);
  assert.equal(result.status, "incomplete");
  assert.equal(result.outputTokens, 6000);
  assert.ok(Math.abs(result.estimatedCostUsd! - 0.001584) < 1e-12);
  assert.equal(result.costUnknown, false);
});
test("unknown usage is not reported as free", () => {
  const result = evaluateCompletion(response("{}", "stop", false), EVALUATION_MODELS[0], false);
  assert.equal(result.costUnknown, true);
  assert.equal(result.estimatedCostUsd, null);
});
test("invalid contract cannot be accepted and logs no offending values in issues", () => {
  const result = evaluateCompletion(response('{"privateText":"camera-secret-example"}'), EVALUATION_MODELS[0], false);
  assert.equal(result.status, "invalid_contract");
  assert.equal(result.event, null);
  assert.ok(!JSON.stringify(result.issues).includes("camera-secret-example"));
});
test("all evaluation candidates meet input ceiling and have nonzero output pricing", () => {
  assert.equal(EVALUATION_MODELS.length, 2);
  for (const model of EVALUATION_MODELS) { assert.ok(model.input <= 0.06); assert.ok(model.output > 0); }
});

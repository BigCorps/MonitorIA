/** Isolated evaluation only. Never imported by the monitoring provider factory. */
import OpenAI from "openai";
import { LIGHTNING_MODEL } from "./deepinfra-image-probe";
import { zodResponseFormat } from "openai/helpers/zod";
import { AnalyzedEventSchema, AnalyzedEventTransportSchema } from "../contracts/analyzed-event";
import { sanitizePostgresJson } from "../lib/postgres-safe-json";
import { childSafetyClassificationEnabled, normalizeChildSafetyOutput } from "./child-safety";
import { buildVisionInstructions, buildVisionStableContext, buildVisionEventContext } from "./prompt";
import type { AnalyzeEventInput } from "./types";

export const EVALUATION_MODELS = [
  { id: "google/gemma-3-4b-it", input: 0.05, cached: 0.05, output: 0.10 },
  { id: "inclusionAI/Ling-3.0-flash-VL", input: 0.06, cached: 0.012, output: 0.18 },
] as const;
export type EvaluationModel = typeof EVALUATION_MODELS[number] | typeof LIGHTNING_MODEL;

export function evaluateCompletion(response: OpenAI.Chat.Completions.ChatCompletion, model: EvaluationModel, childSafety: boolean) {
  const choice = response.choices[0];
  const usage = response.usage;
  const input = usage?.prompt_tokens ?? 0;
  const cached = Math.min(input, Math.max(0, usage?.prompt_tokens_details?.cached_tokens ?? 0));
  const output = usage?.completion_tokens ?? 0;
  let event: unknown = null;
  let status = "invalid_contract";
  let issues: unknown[] = [];
  if (choice?.finish_reason !== "stop") status = "incomplete";
  else {
    try {
      const parsed = AnalyzedEventTransportSchema.safeParse(JSON.parse(choice.message.content ?? ""));
      if (!parsed.success) issues = parsed.error.issues.slice(0, 20).map(({ path, code }) => ({ path, code }));
      else {
        event = AnalyzedEventSchema.parse(normalizeChildSafetyOutput(sanitizePostgresJson(parsed.data), childSafety));
        status = "accepted";
      }
    } catch { status = "invalid_contract"; }
  }
  return {
    status, event, issues, finishReason: choice?.finish_reason ?? null,
    responseId: response.id, inputTokens: input, cachedInputTokens: cached, outputTokens: output,
    reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? 0,
    estimatedCostUsd: usage ? ((input - cached) * model.input + cached * model.cached + output * model.output) / 1e6 : null,
    costUnknown: !usage,
    // Private evaluation ledger only: never console.log or expose through public routes.
    outputText: (choice?.message.content ?? "").slice(0, 40_000),
  };
}

export async function evaluateDeepInfra(client: OpenAI, model: EvaluationModel, input: AnalyzeEventInput) {
  if (model.input > 0.06 || ![...EVALUATION_MODELS, LIGHTNING_MODEL].some((allowed) => allowed.id === model.id)) throw new Error("evaluation_model_not_allowed");
  if (input.frames.length < 1 || input.frames.length > 4) throw new Error("evaluation_frames_invalid");
  const childSafety = childSafetyClassificationEnabled(input.profile);
  const started = performance.now();
  try {
    const response = await client.chat.completions.create({
      model: model.id, temperature: 0, max_tokens: 6000,
      ...((model.id.startsWith("inclusionAI/") || model.id === LIGHTNING_MODEL.id) ? { reasoning_effort: "none" as const } : {}),
      response_format: zodResponseFormat(AnalyzedEventTransportSchema, "monitoria_event"),
      messages: [{ role: "user", content: [
        { type: "text", text: [buildVisionInstructions(input.analysisMode ?? "balanced", false, childSafety), buildVisionStableContext(input), buildVisionEventContext(input), "Responda somente com JSON compacto, sem indentação e sem observações repetidas."].join("\n\n") },
        ...input.frames.map((f) => ({ type: "image_url" as const, image_url: { url: f.imageUrl } })),
      ] }],
    });
    return { ...evaluateCompletion(response, model, childSafety), latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    return { status: "request_error", costUnknown: true, estimatedCostUsd: null, inputTokens: 0, outputTokens: 0,
      cachedInputTokens: 0, reasoningTokens: 0, latencyMs: Math.round(performance.now() - started),
      httpStatus: error instanceof OpenAI.APIError ? error.status ?? null : null,
      errorType: error instanceof Error ? error.name : "unknown" };
  }
}

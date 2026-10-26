import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { normalizeLingEvent, LING_EVENT_RULES } from "./ling-event-rules";
import type { ZodTypeAny } from "zod";
import { VIP_LING_MODEL } from "@/src/ai/model-policy";
import { AnalyzedEventTransportSchema } from "../contracts/analyzed-event";
import { CameraProfileDraftSchema } from "../contracts/camera-profile-draft";
import { sanitizePostgresJson } from "../lib/postgres-safe-json";
import { buildVisionEventContext, buildVisionInstructions, buildVisionStableContext } from "./prompt";
import { childSafetyClassificationEnabled, normalizeChildSafetyOutput } from "./child-safety";
import { buildCameraProfileContext, buildCameraProfileInstructions } from "./profile-prompt";
import type { OpenAIVisionProviderOptions } from "./openai-provider";
import type { AnalyzeCameraProfileInput, AnalyzeEventInput, CameraProfileAnalysisResult, VisionAnalysisResult, VisionProvider, VisionUsage } from "./types";

type PaidDeepInfraCall = { provider: string; model: string; responseId: string; latencyMs: number; usage: VisionUsage; role: "primary" | "verifier" };
export class DeepInfraResponseError extends Error {
  constructor(message: string, readonly paidCall: PaidDeepInfraCall) { super(message); this.name = "DeepInfraResponseError"; }
}

/** DeepInfra image pilot; no global OpenAI endpoint or key is changed. */
export class DeepInfraVisionProvider implements VisionProvider {
  private readonly client: OpenAI;
  private readonly maxTokens: number;

  constructor(options: OpenAIVisionProviderOptions = {}) {
    const apiKey = options.apiKey ?? process.env.DEEPINFRA_API_KEY;
    if (!options.client && !apiKey?.trim()) throw new Error("deepinfra_api_key_missing");
    this.client = options.client ?? new OpenAI({
      apiKey,
      baseURL: "https://api.deepinfra.com/v1/openai",
      timeout: 120_000,
      maxRetries: 0,
    });
    const requested = Number(options.maxOutputTokens ?? 4000);
    this.maxTokens = Number.isFinite(requested) && requested > 0
      ? Math.min(8192, Math.max(6000, Math.floor(requested))) : 6000;
  }

  private async request(
    schema: ZodTypeAny,
    schemaName: string,
    text: string,
    imageUrls: string[],
    maxTokens = this.maxTokens,
    role: "primary" | "verifier" = "primary",
  ) {
    const started = performance.now();
    // Ling supports strict structured output; keep all shared contracts unchanged.
    const response = await this.client.chat.completions.create({
      model: VIP_LING_MODEL,
      temperature: 0,
      reasoning_effort: "none",
      max_tokens: maxTokens,
      response_format: zodResponseFormat(schema, schemaName),
      messages: [{
        role: "user",
        content: [
          { type: "text", text: `${text}\n\nResponda somente com o objeto JSON compacto, sem indentação. Seja conciso nos textos e não repita observações equivalentes.` },
          ...imageUrls.map((url) => ({ type: "image_url" as const, image_url: { url } })),
        ],
      }],
    });
    const usage: VisionUsage | null = response.usage ? {
      inputTokens: response.usage.prompt_tokens, cachedInputTokens: response.usage.prompt_tokens_details?.cached_tokens ?? 0,
      outputTokens: response.usage.completion_tokens, reasoningTokens: response.usage.completion_tokens_details?.reasoning_tokens ?? 0,
      totalTokens: response.usage.total_tokens,
    } : null;
    const fail = (message: string) => usage && response.id
      ? new DeepInfraResponseError(message, { provider: "deepinfra", model: VIP_LING_MODEL, responseId: response.id, latencyMs: Math.round(performance.now() - started), usage, role })
      : new Error(message);
    const choice = response.choices[0];
    if (!response.id || !choice?.message.content || choice.finish_reason !== "stop") {
      throw fail(`deepinfra_incomplete_structured_response:finish=${choice?.finish_reason ?? "missing"};tokens=${response.usage?.completion_tokens ?? 0};id=${Boolean(response.id)};content=${Boolean(choice?.message.content)}`);
    }
    let payload: unknown;
    try {
      payload = schema.parse(JSON.parse(choice.message.content));
    } catch {
      // Never include images, model output or secrets in errors/logs.
      throw fail("deepinfra_invalid_structured_response");
    }
    if (!response.usage) throw new Error("deepinfra_usage_missing");
    return {
      payload,
      provider: "deepinfra",
      model: VIP_LING_MODEL,
      responseId: response.id,
      latencyMs: Math.round(performance.now() - started),
      usage: {
        inputTokens: response.usage.prompt_tokens,
        cachedInputTokens: response.usage.prompt_tokens_details?.cached_tokens ?? 0,
        outputTokens: response.usage.completion_tokens,
        reasoningTokens: response.usage.completion_tokens_details?.reasoning_tokens ?? 0,
        totalTokens: response.usage.total_tokens,
      },
    };
  }

  async analyzeEvent(input: AnalyzeEventInput): Promise<VisionAnalysisResult> {
    if (input.frames.length < 1 || input.frames.length > 4) {
      throw new Error("A análise exige de 1 a 4 quadros por evento.");
    }
    const childSafetyEnabled = childSafetyClassificationEnabled(input.profile);
    const { payload, ...result } = await this.request(
      AnalyzedEventTransportSchema,
      "monitoria_analyzed_event",
      [
        buildVisionInstructions(input.analysisMode ?? "balanced", Boolean(input.verificationCandidate), childSafetyEnabled),
        LING_EVENT_RULES,
        `Contexto estável da câmera:\n${buildVisionStableContext(input)}`,
        `Contexto variável do evento:\n${buildVisionEventContext(input)}`,
      ].join("\n\n"),
      input.frames.map((frame) => frame.imageUrl),
      this.maxTokens,
      input.verificationCandidate ? "verifier" : "primary",
    );
    try {
      return { ...result, event: normalizeLingEvent(normalizeChildSafetyOutput(sanitizePostgresJson(payload), childSafetyEnabled)) };
    } catch {
      throw new DeepInfraResponseError("deepinfra_invalid_event_response", { ...result, role: input.verificationCandidate ? "verifier" : "primary" });
    }
  }

  async analyzeCameraProfile(input: AnalyzeCameraProfileInput): Promise<CameraProfileAnalysisResult> {
    const { payload, ...result } = await this.request(
      CameraProfileDraftSchema,
      "monitoria_camera_profile_draft",
      `${buildCameraProfileInstructions()}\n\nCrie o perfil inicial usando este contexto:\n${buildCameraProfileContext(input)}`,
      [input.imageUrl],
      6000,
    );
    return { ...result, profile: CameraProfileDraftSchema.parse(sanitizePostgresJson(payload)) };
  }
}

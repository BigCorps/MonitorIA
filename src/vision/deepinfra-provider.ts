import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ZodTypeAny } from "zod";
import { VIP_GEMMA_MODEL } from "@/src/ai/model-policy";
import { AnalyzedEventSchema, AnalyzedEventTransportSchema } from "../contracts/analyzed-event";
import { CameraProfileDraftSchema } from "../contracts/camera-profile-draft";
import { sanitizePostgresJson } from "../lib/postgres-safe-json";
import { buildVisionEventContext, buildVisionInstructions, buildVisionStableContext } from "./prompt";
import { childSafetyClassificationEnabled, normalizeChildSafetyOutput } from "./child-safety";
import { buildCameraProfileContext, buildCameraProfileInstructions } from "./profile-prompt";
import type { OpenAIVisionProviderOptions } from "./openai-provider";
import type { AnalyzeCameraProfileInput, AnalyzeEventInput, CameraProfileAnalysisResult, VisionAnalysisResult, VisionProvider } from "./types";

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
  ) {
    const started = performance.now();
    // Keep instructions in the user message for Gemma's chat template.
    // JSON mode avoids constrained-schema generation loops observed in the 4B pilot.
    // The complete schema is supplied in the prompt and enforced locally.
    const response = await this.client.chat.completions.create({
      model: VIP_GEMMA_MODEL,
      temperature: 0,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages: [{
        role: "user",
        content: [
          { type: "text", text: `${text}\n\nEsquema JSON obrigatório da resposta:\n${JSON.stringify(zodResponseFormat(schema, schemaName).json_schema.schema)}\n\nResponda somente com o objeto JSON compacto, sem indentação. Seja conciso nos textos e não repita observações equivalentes.` },
          ...imageUrls.map((url) => ({ type: "image_url" as const, image_url: { url } })),
        ],
      }],
    });
    const choice = response.choices[0];
    if (!response.id || !choice?.message.content || choice.finish_reason !== "stop") {
      throw new Error(`deepinfra_incomplete_structured_response:finish=${choice?.finish_reason ?? "missing"};tokens=${response.usage?.completion_tokens ?? 0};id=${Boolean(response.id)};content=${Boolean(choice?.message.content)}`);
    }
    let payload: unknown;
    try {
      payload = schema.parse(JSON.parse(choice.message.content));
    } catch {
      // Never include images, model output or secrets in errors/logs.
      throw new Error("deepinfra_invalid_structured_response");
    }
    if (!response.usage) throw new Error("deepinfra_usage_missing");
    return {
      payload,
      provider: "deepinfra",
      model: VIP_GEMMA_MODEL,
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
        `Contexto estável da câmera:\n${buildVisionStableContext(input)}`,
        `Contexto variável do evento:\n${buildVisionEventContext(input)}`,
      ].join("\n\n"),
      input.frames.map((frame) => frame.imageUrl),
    );
    return {
      ...result,
      event: AnalyzedEventSchema.parse(normalizeChildSafetyOutput(sanitizePostgresJson(payload), childSafetyEnabled)),
    };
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

import { randomUUID } from "node:crypto";
import OpenAI from "openai";
import { createAdminClient } from "@/src/lib/supabase/admin";
import {
  configuredMonitoriaVisionModel,
  normalizeMonitoriaModel,
  resolveOrganizationAiTrack,
  STANDARD_OPENAI_MODEL,
  visionReasoningEffortForModel,
  VIP_LING_MODEL,
} from "@/src/ai/model-policy";
import { zodTextFormat } from "openai/helpers/zod";
import { DeepInfraVisionProvider } from "./deepinfra-provider";
import {
  AnalyzedEventSchema,
  AnalyzedEventTransportSchema,
} from "../contracts/analyzed-event";
import { CameraProfileDraftSchema } from "../contracts/camera-profile-draft";
import { sanitizePostgresJson } from "../lib/postgres-safe-json";
import {
  buildVisionEventContext,
  buildVisionInstructions,
  buildVisionStableContext,
} from "./prompt";
import {
  childSafetyClassificationEnabled,
  normalizeChildSafetyOutput,
} from "./child-safety";
import {
  buildCameraProfileContext,
  buildCameraProfileInstructions,
} from "./profile-prompt";
import type {
  AnalyzeCameraProfileInput,
  AnalyzeEventInput,
  CameraProfileAnalysisResult,
  VisionAnalysisResult,
  VisionImageDetail,
  VisionProvider,
  VisionUsage,
  VisionCallFailure,
} from "./types";

export class VisionRecoveryError extends Error {
  constructor(readonly failure: VisionCallFailure) { super(failure.code); this.name = "VisionRecoveryError"; }
}

export interface OpenAIVisionProviderOptions {
  apiKey?: string;
  model?: string;
  detail?: VisionImageDetail;
  profileDetail?: VisionImageDetail;
  maxOutputTokens?: number;
  profileMaxOutputTokens?: number;
  store?: boolean;
  client?: OpenAI;
  requestTimeoutMs?: number;
  retryIncomplete?: boolean;
  reasoningEffort?: "none" | "low";
}

function envBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === "true";
}

function positiveInteger(value: number | string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function responseUsage(
  usage:
    | {
        input_tokens?: number;
        input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number; cache_write_tokens_details?: { ttl_30m_tokens?: number; ttl_12h_tokens?: number } };
        output_tokens?: number;
        output_tokens_details?: { reasoning_tokens?: number };
        total_tokens?: number;
      }
    | null
    | undefined,
): VisionUsage {
  return {
    inputTokens: usage?.input_tokens ?? 0,
    cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: usage?.input_tokens_details?.cache_write_tokens ?? ((usage?.input_tokens_details?.cache_write_tokens_details?.ttl_30m_tokens ?? 0) + (usage?.input_tokens_details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0)),
    cacheWrite12hTokens: usage?.input_tokens_details?.cache_write_tokens_details?.ttl_12h_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    reasoningTokens: usage?.output_tokens_details?.reasoning_tokens ?? 0,
    totalTokens: usage?.total_tokens ?? 0,
  };
}

function addUsage(left: VisionUsage, right: VisionUsage): VisionUsage {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    cacheWriteTokens: (left.cacheWriteTokens ?? 0) + (right.cacheWriteTokens ?? 0),
    cacheWrite12hTokens: (left.cacheWrite12hTokens ?? 0) + (right.cacheWrite12hTokens ?? 0),
    outputTokens: left.outputTokens + right.outputTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
    totalTokens: left.totalTokens + right.totalTokens,
  };
}

export class OpenAIVisionProvider implements VisionProvider {
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly detail: VisionImageDetail;
  private readonly profileDetail: VisionImageDetail;
  private readonly maxOutputTokens: number;
  private readonly profileMaxOutputTokens: number;
  private readonly store: boolean;
  private readonly retryIncomplete: boolean;
  private readonly recoveryMode: boolean;
  private readonly reasoningEffort: "none" | "low";

  constructor(options: OpenAIVisionProviderOptions = {}) {
    this.client = options.client ?? new OpenAI({
      apiKey: options.apiKey ?? process.env.OPENAI_API_KEY,
      ...(options.requestTimeoutMs ? { timeout: options.requestTimeoutMs, maxRetries: 0 } : {}),
    });
    // Modelos legados não são aceitos em novas chamadas OpenAI.
    this.retryIncomplete = options.retryIncomplete ?? true;
    this.recoveryMode = Boolean(options.requestTimeoutMs && options.retryIncomplete === false);
    this.model = normalizeMonitoriaModel(
      options.model ?? process.env.VISION_MODEL,
      STANDARD_OPENAI_MODEL,
    );
    this.reasoningEffort = options.reasoningEffort ?? visionReasoningEffortForModel(this.model);
    this.detail = options.detail ??
      (process.env.VISION_DETAIL as VisionImageDetail | undefined) ?? "low";
    this.profileDetail = options.profileDetail ??
      (process.env.VISION_PROFILE_DETAIL as VisionImageDetail | undefined) ?? "high";
    this.maxOutputTokens = positiveInteger(
      options.maxOutputTokens ?? process.env.VISION_MAX_OUTPUT_TOKENS,
      3000,
    );
    this.profileMaxOutputTokens = Math.max(
      5000,
      positiveInteger(
        options.profileMaxOutputTokens ?? process.env.VISION_PROFILE_MAX_OUTPUT_TOKENS,
        5000,
      ),
    );
    this.store = options.store ?? envBoolean(process.env.VISION_STORE_RESPONSES, false);
  }

  async analyzeEvent(input: AnalyzeEventInput): Promise<VisionAnalysisResult> {
    if (input.frames.length < 1 || input.frames.length > 4) {
      throw new Error("A análise exige de 1 a 4 quadros por evento.");
    }

    const childSafetyEnabled =
      childSafetyClassificationEnabled(input.profile);

    const started = performance.now();
    const requestEvent = (maxOutputTokens: number) =>
      this.client.responses.parse({
        model: this.model,
        store: this.store,
        max_output_tokens: maxOutputTokens,
        prompt_cache_key: input.promptCacheKey,
        reasoning: { effort: this.reasoningEffort },
        instructions: buildVisionInstructions(
          input.analysisMode ?? "balanced",
          Boolean(input.verificationCandidate),
          childSafetyEnabled,
        ),
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: `Contexto estável da câmera:\n${buildVisionStableContext({ ...input, routingDecision: undefined })}`,
              },
              {
                type: "input_text",
                text: `Contexto variável do evento:\n${buildVisionEventContext(input)}\nRoteamento deste evento:\n${JSON.stringify(input.routingDecision ?? null)}`,
              },
              ...input.frames.map((frame) => ({
                type: "input_image" as const,
                image_url: frame.imageUrl,
                detail: this.detail,
              })),
            ],
          },
        ],
        text: {
          format: zodTextFormat(
            AnalyzedEventTransportSchema,
            "monitoria_analyzed_event",
          ),
        },
      }).catch((error: unknown) => {
        if (!this.recoveryMode) throw error;
        throw new VisionRecoveryError({ provider: "openai", model: this.model, role: "primary",
          requestId: randomUUID(), responseId: null, usage: null,
          latencyMs: Math.round(performance.now() - started),
          status: error instanceof OpenAI.APIError ? error.status ?? null : null,
          code: error instanceof OpenAI.APIConnectionTimeoutError ? "vip_recovery_timeout" : "vip_recovery_request_failed" });
      });

    let response = await requestEvent(this.maxOutputTokens);
    let combinedUsage = responseUsage(response.usage);
    if (
      this.retryIncomplete && !response.output_parsed &&
      response.status === "incomplete" &&
      response.incomplete_details?.reason === "max_output_tokens"
    ) {
      const retryLimit = Math.max(this.maxOutputTokens * 2, 3200);
      console.warn(
        `Evento interrompido por max_output_tokens (${this.maxOutputTokens}). Repetindo com ${retryLimit}.`,
      );
      const retry = await requestEvent(retryLimit);
      combinedUsage = addUsage(combinedUsage, responseUsage(retry.usage));
      response = retry;
    }

    const latencyMs = Math.round(performance.now() - started);
    if (!response.output_parsed) {
      if (this.recoveryMode) throw new VisionRecoveryError({ provider: "openai", model: this.model,
        role: "primary", requestId: response.id || randomUUID(), responseId: response.id || null,
        usage: response.usage ? combinedUsage : null, latencyMs, status: null, code: "vip_recovery_incomplete_response" });
      const reason = response.incomplete_details?.reason ?? "não informado";
      throw new Error(
        `A OpenAI não retornou evento estruturado. Status: ${response.status}. Motivo: ${reason}.`,
      );
    }

    let event;
    try {
      const sanitized = sanitizePostgresJson(response.output_parsed);
      event = AnalyzedEventSchema.parse(normalizeChildSafetyOutput(sanitized, childSafetyEnabled));
    } catch (error) {
      if (!this.recoveryMode) throw error;
      throw new VisionRecoveryError({ provider: "openai", model: this.model, role: "primary",
        requestId: response.id || randomUUID(), responseId: response.id || null,
        usage: response.usage ? combinedUsage : null, latencyMs, status: null, code: "vip_recovery_invalid_response" });
    }

    return {
      event,
      provider: "openai",
      model: this.model,
      responseId: response.id,
      usage: combinedUsage,
      latencyMs,
    };
  }

  async analyzeCameraProfile(
    input: AnalyzeCameraProfileInput,
  ): Promise<CameraProfileAnalysisResult> {
    const track = await resolveOrganizationAiTrack(
      createAdminClient(),
      input.organizationId,
    );
    const model = configuredMonitoriaVisionModel(
      track,
      process.env.VISION_PROFILE_MODEL ??
        process.env.VISION_MODEL ??
        this.model,
    );
    if (model === VIP_LING_MODEL) {
      return new DeepInfraVisionProvider().analyzeCameraProfile(input);
    }
    const started = performance.now();
    const requestProfile = (maxOutputTokens: number) =>
      this.client.responses.parse({
        model,
        store: this.store,
        max_output_tokens: maxOutputTokens,
        prompt_cache_key: `monitoria-profile-${input.cameraId}`,
        reasoning: { effort: visionReasoningEffortForModel(model) },
        instructions: buildCameraProfileInstructions(),
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: `Crie o perfil inicial usando este contexto:\n${buildCameraProfileContext(input)}`,
              },
              {
                type: "input_image",
                image_url: input.imageUrl,
                detail: this.profileDetail,
              },
            ],
          },
        ],
        text: {
          format: zodTextFormat(
            CameraProfileDraftSchema,
            "monitoria_camera_profile_draft",
          ),
        },
      });

    let response = await requestProfile(this.profileMaxOutputTokens);
    let combinedUsage = responseUsage(response.usage);
    if (
      this.retryIncomplete && !response.output_parsed &&
      response.status === "incomplete" &&
      response.incomplete_details?.reason === "max_output_tokens"
    ) {
      const retryLimit = Math.max(10000, this.profileMaxOutputTokens * 2);
      const retry = await requestProfile(retryLimit);
      combinedUsage = addUsage(combinedUsage, responseUsage(retry.usage));
      response = retry;
    }

    const latencyMs = Math.round(performance.now() - started);
    if (!response.output_parsed) {
      const reason = response.incomplete_details?.reason ?? "não informado";
      throw new Error(
        `A OpenAI não retornou perfil estruturado. Status: ${response.status}. Motivo: ${reason}.`,
      );
    }

    return {
      profile: CameraProfileDraftSchema.parse(sanitizePostgresJson(response.output_parsed)),
      provider: "openai",
      model,
      responseId: response.id,
      usage: combinedUsage,
      latencyMs,
    };
  }
}

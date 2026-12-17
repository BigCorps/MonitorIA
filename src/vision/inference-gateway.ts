import { orderCompleteTemporalEvidence, usesCompleteTemporalEvidence } from "@/src/lib/complete-temporal-evidence";
import { DeepInfraRequestError, DeepInfraResponseError, describeDeepInfraFailure } from "./deepinfra-provider";
import { randomUUID } from "node:crypto";
import {resolveMarketVisualScope} from "@/src/lib/dreams-market-visual-pilot";
import { selectViaNorteTemporalFrames } from "@/src/lib/via-norte-temporal-gesture";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { resolveOrganizationAiTrack, configuredMonitoriaModel, VIP_LING_MODEL } from "@/src/ai/model-policy";
import {
  AnalyzedEventSchema,
  type AnalyzedEvent,
} from "@/src/contracts/analyzed-event";
import type { AnalysisPlanCode } from "@/src/lib/analysis-plans";
import { createVisionProvider } from "./create-provider";
import { acquireLingCircuit, settleLingCircuit, type LingCircuitPermit } from "./ling-circuit";
import {
  assessPostflightComplexity,
  assessPreflightComplexity,
  type VisionRouteCode,
  type VisionRoutingDecision,
} from "./complexity-router";
import { resolveVisionRouteExecution } from "./plans";
import type {
  AnalyzeEventInput,
  VisionAnalysisAttempt,
  VisionPlanOutcome,
} from "./types";

function selectFrames(
  input: AnalyzeEventInput,
  route: VisionRouteCode,
  maximumFrames: number,
) {
  if (maximumFrames <= 0) return [];

  if (maximumFrames === 1) {
    const best =
      input.frames.find((frame) => frame.label === "peak") ??
      input.frames.find((frame) => frame.label === "end") ??
      input.frames[0];
    return best ? [best] : [];
  }

  const order = route === "strong"
    ? ["start", "extra", "peak", "end"]
    : ["start", "peak", "end", "extra"];

  return order
    .flatMap((label) => {
      const frame = input.frames.find((item) => item.label === label);
      return frame ? [frame] : [];
    })
    .slice(0, maximumFrames)
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
}

function deterministicEvent(
  disposition: VisionRoutingDecision["deterministicDisposition"],
): AnalyzedEvent {
  const summary =
    disposition === "reuse_state"
      ? "Nenhuma mudança visual suficiente para alterar o estado anterior."
      : disposition === "await_more_frames"
        ? "A análise foi adiada até que haja mais evidência temporal."
        : "Movimento local descartado por regra determinística de baixa relevância.";

  return AnalyzedEventSchema.parse({
    schemaVersion: "1.5",
    headline: "Sem mudança visual relevante",
    primaryEventType: "no_relevant_change",
    summary,
    observations: [],
    people: [],
    vehicles: [],
    objects: [],
    stateObservations: [],
    sessionSignals: [],
    entityRelations: [],
    sceneComplexity: {
      visiblePersonCount: 0,
      visibleVehicleCount: 0,
      simultaneousActionCount: 0,
      crowdLevel: "none",
      occlusionLevel: "none",
      identityAmbiguity: "low",
      actionAssignmentConfidence: 1,
      notes: ["Resultado produzido sem chamada generativa."],
      confidence: 1,
    },
    zoneIds: [],
    tags: ["deterministic"],
    confidence: 1,
    requiresReview: false,
    reviewReasons: [],
  });
}

export async function runVisionModel(
  input: AnalyzeEventInput,
  options: {
    model: string;
    detail: "low" | "high" | "auto";
    maxOutputTokens: number;
    role: VisionAnalysisAttempt["role"];
    route?: VisionRouteCode;
    recoveryFallback?: boolean;
    reasoningEffort?: "none" | "low";
  },
): Promise<VisionAnalysisAttempt> {
  const provider = createVisionProvider({
    model: options.model,
    detail: options.detail,
    reasoningEffort: options.reasoningEffort,
    maxOutputTokens: options.recoveryFallback ? Math.max(8192, options.maxOutputTokens) : options.maxOutputTokens,
    ...(options.recoveryFallback ? { requestTimeoutMs: 120_000, retryIncomplete: false } : {}),
  });

  const result = await provider.analyzeEvent(input);
  return {
    ...result,
    role: options.role,
    route: options.route,
  };
}

export async function analyzeEventThroughGateway(
  input: AnalyzeEventInput,
  planCode: AnalysisPlanCode,
  options?: {
    recoverDeepInfraFailure?: boolean;
    allowVerification?: (
      decision: VisionRoutingDecision,
    ) => Promise<boolean>;
  },
): Promise<VisionPlanOutcome> {
  const preflight = assessPreflightComplexity(input, planCode);
  const admin = createAdminClient();
  const track = await resolveOrganizationAiTrack(
    admin,
    input.organizationId,
  );
  let execution = resolveVisionRouteExecution(
    planCode,
    preflight.selectedRoute,
    track,
  );

  let recoveryFallback = Boolean(options?.recoverDeepInfraFailure && track === "vip" && execution.model === VIP_LING_MODEL);
  let recoveryReason: VisionPlanOutcome["recoveryReason"] = recoveryFallback ? "previous_provider_failure" : undefined;
  if (recoveryFallback) {
    const fallbackModel = configuredMonitoriaModel("vip");
    execution = { ...execution, model: fallbackModel,
      verifierModel: null };
  }

  if (execution.route === "deterministic") {
    const event = deterministicEvent(preflight.deterministicDisposition);
    const result = {
      event,
      provider: "monitoria",
      model: "deterministic-v1",
      responseId: `det_${randomUUID()}`,
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
      latencyMs: 0,
    };

    return {
      final: result,
      attempts: [
        {
          ...result,
          role: "primary",
          route: "deterministic",
        },
      ],
      escalated: false,
      verified: false,
      routing: preflight,
    };
  }

  if (!execution.model) {
    throw new Error("Rota generativa sem modelo configurado.");
  }

  // Only VIP Ling generative events acquire a permit. Deterministic events,
  // Standard, prepared checkpoints and durable Luna retries never do.
  let circuitPermit: LingCircuitPermit | null = null;
  if (track === "vip" && execution.model === VIP_LING_MODEL && !recoveryFallback) {
    circuitPermit = await acquireLingCircuit(admin, input.organizationId);
    if (!circuitPermit.allowed) {
      recoveryFallback = true;
      recoveryReason = circuitPermit.decision === "probe_inflight" ? "provider_probe_inflight" : "provider_cooldown";
      execution = { ...execution, model: configuredMonitoriaModel("vip"), verifierModel: null };
    }
  }
  const recoveryMetadata = { recoveryFallback, recoveryReason, providerCircuit: circuitPermit?.decision };
  if (!execution.model) throw new Error("Rota generativa sem modelo configurado.");

  // A configured operational marker needs temporal evidence even on the
  // economic Ling route. Select endpoints from frames actually available.
  const needsMarkerSequence = execution.model === VIP_LING_MODEL && execution.route === "economic" &&
    input.profile.visualEntities.some((entity) => entity.primaryOperationalMarker && entity.type === "access_barrier");
  const markerFrames = needsMarkerSequence ? [...input.frames].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt)) : [];
  const viaNorteGesturePilot =
    input.organizationId === "85cae213-d3eb-4e91-abea-b6db7be4f866" &&
    input.profile.cameraId === "9237b444-7901-47ba-bbce-05b519cec44f";
  const postoEmerson = input.organizationId === "a9916a63-3476-42c9-b2a0-082e8ef87e63" &&
    input.profile.cameraId === "c927eeda-ba4f-4ab7-9a60-d5a96f73227a";
  const marketPilot=resolveMarketVisualScope(input.organizationId,input.profile.cameraId,input.profile)!==null;
  const completeTemporalEvidence = usesCompleteTemporalEvidence(input.profile.cameraId, input.profile);
  const routedInput: AnalyzeEventInput = {
    ...input,
    // Temporal evidence is sent together, not in separate provider calls.
    // The economic route may still use a compact output, but must not
    // discard evidence available under the contracted plan.
    analysisMode: viaNorteGesturePilot ? "detailed" : execution.mode,
    frames: completeTemporalEvidence ? orderCompleteTemporalEvidence(input.frames)
      : postoEmerson && execution.maximumFrames >= 4 && input.frames.length === 4
      ? [...input.frames].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
      : viaNorteGesturePilot || postoEmerson || marketPilot
      ? selectViaNorteTemporalFrames(input.frames)
      : markerFrames.length >= 2 ? markerFrames.filter((frame) =>
          frame === markerFrames[0] || frame === markerFrames[markerFrames.length - 1] || frame.label === "peak") : selectFrames(
          input,
          execution.route,
          execution.maximumFrames,
        ),
    routingDecision: preflight,
  };

  preflight.reasons.push({code:"primary_visual_frame_count",weight:0,detail:`Quadros enviados na análise principal: ${routedInput.frames.length} de ${input.frames.length} recebidos.`});
  let primary: VisionAnalysisAttempt;
  try {
    primary = await runVisionModel(routedInput, {
    model: execution.model,
    detail: execution.detail,
    reasoningEffort: track === "standard" && execution.route === "economic" && !postoEmerson && !viaNorteGesturePilot && !preflight.critical ? "none" : "low",
    maxOutputTokens: execution.maxOutputTokens,
    role: "primary",
    route: execution.route,
    recoveryFallback,
    });
  } catch (error) {
    if (circuitPermit?.allowed) await settleLingCircuit(admin, input.organizationId, circuitPermit, false);
    throw error;
  }
  // Resolve health immediately after primary inference, before verification or
  // persistence. A database/post-processing failure is not a provider failure.
  if (circuitPermit?.allowed) await settleLingCircuit(admin, input.organizationId, circuitPermit, true);

  const postflight = assessPostflightComplexity(
    primary.event,
    preflight,
    input.profile.intelligence,
  );

  if (
    postflight.cappedByPlan &&
    (postflight.postflightScore ?? postflight.preflightScore) >=
      input.profile.intelligence.strongThreshold
  ) {
    primary.event = AnalyzedEventSchema.parse({
      ...primary.event,
      requiresReview: true,
      reviewReasons: [
        ...new Set([
          ...primary.event.reviewReasons,
          "scene_complexity_capped_by_plan",
        ]),
      ],
    });
  }

  // Abertura/fechamento é uma função opt-in e depende de uma fotografia
  // estruturada do marcador primário. Se a análise principal omitir esse
  // estado, fazemos uma segunda passagem focada usando os mesmos quadros.
  // Isso é backend-only: não muda captura, fila ou transporte do Agent.
  const primaryOperationalMarkerIds = input.profile.visualEntities
    .filter(
      (entity) =>
        entity.primaryOperationalMarker &&
        entity.type === "access_barrier",
    )
    .map((entity) => entity.id);

  const observedStateEntityIds = new Set(
    primary.event.stateObservations.map(
      (observation) => observation.entityId,
    ),
  );

  const missingOperationalMarkerIds =
    primaryOperationalMarkerIds.filter(
      (entityId) => !observedStateEntityIds.has(entityId),
    );

  const operationalMarkerVerificationRequired =
    missingOperationalMarkerIds.length > 0 || (primary.model === VIP_LING_MODEL &&
      primaryOperationalMarkerIds.length > 0 && primary.event.reviewReasons.includes("single_frame_transition_unconfirmed"));

  const verificationDecision: VisionRoutingDecision =
    operationalMarkerVerificationRequired
      ? {
          ...postflight,
          verificationRequested: true,
          critical: true,
          reasons: [
            ...postflight.reasons,
            {
              code: "primary_operational_marker_missing",
              weight: 12,
              detail:
                "A análise principal não devolveu o estado do marcador operacional configurado.",
            },
          ],
        }
      : postflight;

  const attempts: VisionAnalysisAttempt[] = [primary];

  const verifierWouldRepeatPrimary = Boolean(
    execution.route === "strong" &&
      execution.verifierModel === execution.model &&
      !operationalMarkerVerificationRequired,
  );

  const verificationAllowed =
    verificationDecision.verificationRequested &&
    execution.verifierModel &&
    !verifierWouldRepeatPrimary
      ? await options?.allowVerification?.(verificationDecision) ?? true
      : false;

  if (verificationAllowed && execution.verifierModel) {
    const verifierInput: AnalyzeEventInput = {
      ...input,
      analysisMode: "detailed",
      frames: completeTemporalEvidence ? orderCompleteTemporalEvidence(input.frames)
        : marketPilot?selectViaNorteTemporalFrames(input.frames):selectFrames(
        input,
        "strong",
        Math.min(input.frames.length, planCode === "intensive" ? 4 : 3),
      ),
      routingDecision: verificationDecision,
      verificationCandidate: primary.event,
    };

    let verifier: VisionAnalysisAttempt;
    try {
      verifier = await runVisionModel(verifierInput, {
      model: execution.verifierModel,
      detail: "high",
      maxOutputTokens: Math.max(execution.maxOutputTokens, 3600),
      role: "verifier",
      route: "strong",
      recoveryFallback,
    });

    } catch (error) {
      if (!(error instanceof DeepInfraRequestError || error instanceof DeepInfraResponseError)) throw error;
      // A completed primary is usable, but never label it as verified.
      primary.event = AnalyzedEventSchema.parse({ ...primary.event, requiresReview: true,
        reviewReasons: [...new Set([...primary.event.reviewReasons, "verification_provider_failed"])],
      });
      return { final: primary, attempts, escalated: false, verified: false, routing: verificationDecision,
        failedVerification: describeDeepInfraFailure(error), ...recoveryMetadata };
    }

    attempts.push(verifier);

    return {
      final: verifier,
      attempts,
      escalated:
        execution.route !== "strong" ||
        execution.verifierModel !== execution.model,
      verified: !verifier.event.reviewReasons.includes("single_frame_transition_unconfirmed"),
      routing: verificationDecision,
      ...recoveryMetadata,
    };
  }

  if (recoveryFallback && verificationDecision.verificationRequested) {
    primary.event = AnalyzedEventSchema.parse({ ...primary.event, requiresReview: true,
      reviewReasons: [...new Set([...primary.event.reviewReasons, "recovery_primary_without_verification"])],
    });
  }
  return {
    final: primary,
    attempts,
    escalated: false,
    verified: false,
    ...recoveryMetadata,
    routing: {
      ...verificationDecision,
      verificationLimitedByPlan:
        verificationDecision.verificationRequested &&
        !verificationAllowed,
    },
  };
}

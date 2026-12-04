import type { AnalyzedEvent } from "../contracts/analyzed-event";
import type { CameraProfile } from "../contracts/camera-profile";
import type { CameraProfileDraft } from "../contracts/camera-profile-draft";
import type { AnalysisPlanCode } from "../lib/analysis-plans";
import type {
  VisionRouteCode,
  VisionRoutingDecision,
} from "./complexity-router";

export type VisionImageDetail = "low" | "high" | "auto";
export type VisionAnalysisMode =
  | "economic"
  | "balanced"
  | "detailed";

export interface EventFrame {
  label: "start" | "peak" | "end" | "extra";
  capturedAt: string;
  imageUrl: string;
}

export interface EventLocalMetrics {
  peakMotionPercent: number;
  meanMotionPercent: number;
  durationSeconds: number;
  framesObserved?: number;
  motionRegionCount?: number;
  motionSpreadPercent?: number;
  sceneChangePercent?: number;
  candidateEntityIds?: string[];
  outsideDeclaredHours?: boolean;
  afterConfirmedClosing?: boolean;
  dominantRegion?: string | null;
  closeReason?: string;
  deterministicDisposition?:
    | "none"
    | "ignore"
    | "reuse_state"
    | "await_more_frames";
  [key: string]: unknown;
}

export interface AnalyzeEventInput {
  organizationId: string;
  eventId: string;
  startedAt: string;
  endedAt: string;
  profile: CameraProfile;
  frames: EventFrame[];
  localMetrics: EventLocalMetrics;
  planCode?: AnalysisPlanCode;
  // Derived from the authorized analysis job; never supplied by the Agent.
  trialRunId?: string | null;
  analysisMode?: VisionAnalysisMode;
  promptCacheKey?: string;
  routingDecision?: VisionRoutingDecision;
  verificationCandidate?: AnalyzedEvent;
  recentOperationalContext?: Array<{
    startedAt: string;
    endedAt: string;
    headline: string;
    primaryEventType: string;
    summary: string;
  }>;
  recentVisualStates?: Array<{
    entityId: string;
    state: string;
    lastObservedAt: string;
    confidence: number;
  }>;
}

export interface AnalyzeCameraProfileInput {
  organizationId: string;
  cameraId: string;
  cameraName: string;
  cameraDescription: string;
  siteName: string;
  timezone: string;
  capturedAt: string;
  initialMonitoringGoals: string[];
  userGuidance?: string;
  imageUrl: string;
}

export interface VisionUsage {
  inputTokens: number;
  cachedInputTokens: number;
  /** Cache writes are already included in inputTokens, not cached reads. */
  cacheWriteTokens?: number;
  cacheWrite12hTokens?: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface VisionProviderTimings {
  timeToFirstChunkMs?: number | null;
  receivedReasoningCharacters?: number;
  timeToFirstTokenMs: number | null;
  receivedCharacters: number;
  streamed: boolean;
}

export interface VisionAnalysisResult {
  timings?: VisionProviderTimings;
  event: AnalyzedEvent;
  provider: string;
  model: string;
  responseId: string;
  usage: VisionUsage;
  latencyMs: number;
}

export interface VisionAnalysisAttempt
  extends VisionAnalysisResult {
  role: "primary" | "escalation" | "verifier" | "ab_candidate";
  route?: VisionRouteCode;
}

export interface VisionCallFailure {
  timings?: VisionProviderTimings;
  provider: "deepinfra" | "openai";
  model: string;
  role: "primary" | "verifier";
  requestId: string;
  responseId: string | null;
  usage: VisionUsage | null;
  latencyMs: number;
  status: number | null;
  code: string;
}

export interface VisionPlanOutcome {
  recoveryFallback?: boolean;
  recoveryReason?: "previous_provider_failure" | "provider_cooldown" | "provider_probe_inflight";
  providerCircuit?: import("./ling-circuit").LingCircuitDecision;
  failedVerification?: VisionCallFailure;
  final: VisionAnalysisResult;
  attempts: VisionAnalysisAttempt[];
  escalated: boolean;
  verified: boolean;
  routing: VisionRoutingDecision;
}

export interface CameraProfileAnalysisResult {
  profile: CameraProfileDraft;
  provider: string;
  model: string;
  responseId: string;
  usage: VisionUsage;
  latencyMs: number;
}

export interface VisionProvider {
  analyzeEvent(
    input: AnalyzeEventInput,
  ): Promise<VisionAnalysisResult>;
  analyzeCameraProfile?(
    input: AnalyzeCameraProfileInput,
  ): Promise<CameraProfileAnalysisResult>;
}

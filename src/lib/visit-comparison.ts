/**
 * Private visit comparison. This is intentionally separate from ordinary
 * shadow/live, where a timeout or a selective result can schedule external AI.
 * The caller supplies current server grants and already scoped measurements.
 */
import { createHash } from "node:crypto";
import type { Scope } from "../pdv/visit-capabilities";

export type Feed = Readonly<{
  cameraId: string;
  agentId: string;
  profileRevision: string;
}>;
export type VisitComparison = Readonly<{
  mode: "off" | "compare";
  organizationId: string;
  siteId: string;
  revision: string;
  validFromMs: number;
  validUntilMs: number;
  timeZone: string;
  provider: string;
  moduleId: string;
  branchCode: string;
  terminalId: string;
  entrance: Feed;
  checkout: Feed;
}>;
export type VisitGrant = Feed & Readonly<{
  organizationId: string;
  siteId: string;
  bindingRevision: string;
  role: "entrance" | "checkout";
  allowedFromMs: number;
  allowedUntilMs: number;
  authorized: boolean;
  fiscal: Pick<VisitComparison, "moduleId" | "branchCode" | "terminalId" | "provider"> | null;
}>;

export type ComparisonWindow = Readonly<{
  fromMs: number; toMs: number;
  // Stable internal reference to a visit or closed window, never a shopper ID.
  subjectKey: string;
  sourceRevision: string;
}>;

const policy = Object.freeze({
  evidence: "local_references_only", rawRetentionHours: 30, priority: "background",
  customerVisible: false, allowNotifications: false, allowFiscalWrites: false,
  allowExternalAI: false, allowNewCapture: false,
} as const);
const disabled = Object.freeze({mode: "off", reason: "disabled"} as const);
const nonempty = (v: unknown) => typeof v === "string" && v.trim() === v && v.length > 0;
const instant = (v: number) => Number.isSafeInteger(v) && v > 0 && v <= 8.64e15;
const key = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function authorizedFeed(config: VisitComparison, role: "entrance" | "checkout",
                        grants: readonly VisitGrant[], w: ComparisonWindow, nowMs: number) {
  const feed = config[role];
  const matching = grants.filter(g => g.organizationId === config.organizationId &&
    g.siteId === config.siteId && g.cameraId === feed.cameraId && g.role === role);
  if (matching.length !== 1) return false;
  const g = matching[0];
  if (g.authorized !== true || g.agentId !== feed.agentId ||
      g.profileRevision !== feed.profileRevision || g.bindingRevision !== config.revision ||
      !instant(g.allowedFromMs) || !instant(g.allowedUntilMs) ||
      g.allowedFromMs > w.fromMs || nowMs >= g.allowedUntilMs) return false;
  if (role === "entrance") return g.fiscal === null;
  return g.fiscal?.provider === config.provider && g.fiscal?.moduleId === config.moduleId &&
    g.fiscal?.branchCode === config.branchCode && g.fiscal?.terminalId === config.terminalId;
}

/** A scoped diagnostic, never a reusable token. Re-evaluate before every use.
 * Feed revisions must match the profiles that were valid during capture.
 */
export function planVisitComparison(config: VisitComparison | undefined,
                                    grants: readonly VisitGrant[], w: ComparisonWindow, nowMs: number) {
  if (config?.mode !== "compare") return disabled;
  const {entrance, checkout} = config;
  if (!entrance || !checkout || entrance.cameraId === checkout.cameraId ||
      ![config.organizationId, config.siteId, config.revision, config.provider, config.moduleId,
        config.branchCode, config.terminalId, config.timeZone, w.subjectKey, w.sourceRevision,
        entrance.cameraId, entrance.agentId, entrance.profileRevision,
        checkout.cameraId, checkout.agentId, checkout.profileRevision].every(nonempty)) {
    return {mode:"off", reason:"invalid_binding"} as const;
  }
  try { new Intl.DateTimeFormat("en", {timeZone:config.timeZone}); }
  catch { return {mode:"off", reason:"invalid_timezone"} as const; }
  if (![nowMs, config.validFromMs, config.validUntilMs, w.fromMs, w.toMs].every(instant) ||
      w.fromMs < config.validFromMs || w.toMs <= w.fromMs || w.toMs > nowMs ||
      nowMs >= config.validUntilMs) return {mode:"off", reason:"outside_window"} as const;
  if (!authorizedFeed(config,"entrance",grants,w,nowMs) ||
      !authorizedFeed(config,"checkout",grants,w,nowMs)) {
    return {mode:"off", reason:"grant_mismatch"} as const;
  }
  const terminalScope = key([config.organizationId, config.siteId, config.provider, config.moduleId,
    config.branchCode, config.terminalId, config.timeZone]);
  const scope: Scope = Object.freeze({
    organization:config.organizationId, site:config.siteId, bindingRevision:config.revision,
    terminalScope,
    assessmentKey:key(["visit-comparison-v1", terminalScope, config.revision,
      entrance.cameraId, entrance.agentId, entrance.profileRevision,
      checkout.cameraId, checkout.agentId, checkout.profileRevision,
      w.subjectKey, w.sourceRevision, w.fromMs, w.toMs]),
  });
  return {mode:"compare", scope, policy, checkedAtMs:nowMs,
    window:{fromMs:w.fromMs, toMs:w.toMs},
    cameras:{entrance:entrance.cameraId, checkout:checkout.cameraId},
    source:{provider:config.provider, moduleId:config.moduleId, branchCode:config.branchCode,
      terminalId:config.terminalId, timeZone:config.timeZone}} as const;
}

export type ComparisonPlan = ReturnType<typeof planVisitComparison>;

/** No paid fallback, no second Qwen lane, no per-camera admission quota.
 * Only the existing local scheduler can actually grant an inference slot.
 */
export function nextVisitAction(plan: ComparisonPlan, state: {
  primaryBusy: boolean; capacityReady: boolean; coverageComplete: boolean;
  reusable: boolean; needsReview: boolean; qwenAvailable: boolean; inTime: boolean;
}) {
  if (plan.mode !== "compare") return "off";
  if (state.coverageComplete !== true) return "incomplete";
  if (state.reusable === true) return "reuse";
  if (state.needsReview === false) return "local_rules";
  if (state.inTime !== true) return "manual_review";
  if (state.primaryBusy !== false || state.capacityReady !== true ||
      state.qwenAvailable !== true || state.needsReview !== true) return "pending";
  return "request_shared_qwen";
}

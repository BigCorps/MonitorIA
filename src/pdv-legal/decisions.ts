import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { decideProducts, validDecisionImages } from "../vision/pdv-decisions";
import { corroborateCounterReview } from "./counter-review-selection";
import { matchesPaidFiscalCount, type V4Fiscal } from "./local-pdv-v4-policy";
// This checks distribution of simultaneous-count samples, never continuous tracking.
export function spansSale(offsets: readonly number[], duration: number) {
  return (
    offsets.length >= 4 &&
    offsets[0]! <= duration / 6 &&
    offsets.at(-1)! >= (duration * 5) / 6 &&
    offsets.some((t) => t >= duration / 3 && t <= (2 * duration) / 3) &&
    offsets.every((t, i) => !i || t - offsets[i - 1]! <= Math.min(40_000, duration / 3))
  );
}

const price = z.number().positive().max(100000);
const ticket = z
  .object({
    id: z.string().uuid(),
    mode: z.enum(["compare", "route"]),
    rates: z.object({ input: price, cached: price, write: price, output: z.literal(0) }).strict(),
  })
  .strict();
type Scope = {
  org: string;
  camera: string;
  clip: string;
  hash: string;
  flow: "v4" | "multipart" | "overdue" | "multipart_overdue" | "counter" | "joint" | "context";
  fiscal: V4Fiscal;
  prior: number | null;
  duration: number;
  complete: boolean;
  images: readonly { evidenceId: string; dataUrl: string }[];
  frames: readonly { offsetMs: number }[];
};
export const decisionsEnabled = () =>
  process.env.PDV_DECISIONS_ENABLED === "true" && !!process.env.OPENAI_API_KEY?.trim();
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export async function tryDecision(db: SupabaseClient, s: Scope) {
  if (
    !decisionsEnabled() ||
    !matchesPaidFiscalCount(s.fiscal, s.fiscal.registeredUnits) ||
    matchesPaidFiscalCount(s.fiscal, s.prior)
  )
    return null;
  try {
    const urls = s.images.map((i) => i.dataUrl);
    if (
      !validDecisionImages(urls) ||
      s.frames.length !== urls.length ||
      new Set(s.images.map((i) => i.evidenceId)).size !== urls.length
    )
      return null;
    const samples = s.frames.map((f, i) => ({
      offsetMs: f.offsetMs,
      evidenceId: s.images[i]!.evidenceId,
      sha256: hash(urls[i]!),
      score: 0,
    }));
    if (
      !Number.isSafeInteger(s.duration) ||
      s.duration <= 0 ||
      samples.some(
        (f, i) =>
          !Number.isSafeInteger(f.offsetMs) ||
          f.offsetMs < 0 ||
          f.offsetMs > s.duration ||
          (i > 0 && f.offsetMs <= samples[i - 1]!.offsetMs),
      )
    )
      return null;
    const covered =
      s.complete &&
      spansSale(
        samples.map((f) => f.offsetMs),
        s.duration,
      );
    const reserve = async (run: string | null) => {
      try {
        const r = await db
          .rpc("reserve_pdv_decision_v1", {
            p_org: s.org,
            p_camera: s.camera,
            p_clip: s.clip,
            p_hash: s.hash,
            p_flow: s.flow,
            p_run: run,
            p_covered: covered,
          })
          .abortSignal(AbortSignal.timeout(1500));
        if (r.error) return null;
        return r.data?.denied === true ? ("denied" as const) : ticket.safeParse(r.data).data;
      } catch {
        return null;
      }
    };
    const permit = await reserve(null);
    if (permit === "denied") return { accepted: null, active: false, snapshots: [], compare: async () => false };
    if (!permit || !decisionsEnabled() || (permit.mode === "route" && (!covered || s.flow === "context"))) return null;
    const write = async (fields: Record<string, unknown>) => {
      try {
        const r = await db
          .from("pdv_decision_runs")
          .update(fields)
          .eq("id", permit.id)
          .abortSignal(AbortSignal.timeout(1200))
          .select("id")
          .maybeSingle();
        return !r.error && r.data?.id === permit.id;
      } catch {
        return false;
      }
    };
    const signal = AbortSignal.timeout(3500),
      start = performance.now();
    const result = await decideProducts(urls, signal).catch(() => null);
    const latencyMs = Math.round(performance.now() - start);
    const u = result?.usage,
      v = result?.visual,
      rates = permit.rates;
    const cached = u?.input_tokens_details.cached_tokens ?? 0,
      written = u?.input_tokens_details.cache_write_tokens ?? 0;
    // Long-context pricing applies to the entire input, including cache reads and writes.
    const inputMultiplier = u && u.input_tokens > 272_000 ? 2 : 1;
    const estimatedCostUsd = u
      ? (((u.input_tokens - cached - written) * rates.input + cached * rates.cached + written * rates.write) *
          inputMultiplier +
          u.output_tokens * rates.output) /
        1e6
      : null;
    const verified = v ? corroborateCounterReview(v.views, samples, true) : null;
    const count = verified?.count ?? null;
    const classify = () => {
      if (!result) return signal.aborted ? "timeout" : "provider_error";
      if (!u) return "invalid_usage";
      if (!v) return "inconclusive";
      if (!count) return "uncorroborated";
      if (!matchesPaidFiscalCount(s.fiscal, count)) return "mismatch";
      if (!covered) return "coverage";
      return permit.mode === "route" ? "match" : "compare";
    };
    const reason = classify();
    const metrics = {
      version: 1,
      model: "gpt-6-luna",
      calls: 1,
      latencyMs,
      usage: u ?? null,
      estimatedCostUsd,
      inputMultiplier: u ? inputMultiplier : null,
      reason,
      rejection: result?.rejection ?? null,
      count,
      prior: s.prior,
      covered,
      confidence: v?.confidence ?? null,
      mode: permit.mode,
    };
    const saved = await write({ metrics });
    // Pilot expiry or an unavailable pilot store only disables the shortcut.
    // Explicit loss of the underlying fiscal authorization blocks further review.
    const active = await reserve(permit.id);
    const accepted =
      saved &&
      reason === "match" &&
      decisionsEnabled() &&
      active &&
      active !== "denied" &&
      active.id === permit.id &&
      active.mode === "route"
        ? count
        : null;
    return {
      accepted,
      snapshots: verified?.snapshots ?? [],
      active: active !== "denied",
      compare: async (luna: number | null, contextual: number | null = null, publishedCount: number | null = null) =>
        write({
          comparison: {
            luna,
            contextual,
            fallback: accepted === null,
            agrees: luna === null || count === null ? null : luna === count,
            contextAgrees: contextual === null || count === null ? null : contextual === count,
            lunaAvoided: accepted !== null && publishedCount === accepted ? 1 : 0,
          },
        }),
    };
  } catch {
    return null;
  }
}

import {NextResponse} from "next/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {getPdvPilotAdminScope} from "@/src/pdv-legal/pilot-access";
import {aggregateTemporalMetrics} from "@/src/pdv-legal/temporal-metrics";
export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) => NextResponse.json(body, {status, headers: {"Cache-Control": "private, no-store"}});
/** Administrative pilot accounting only; no credentials, pictures or receipts. */
export async function GET(request: Request) {
  if (process.env.PDV_TEMPORAL_API_ENABLED !== "true") return reply({error: "unavailable"}, 404);
  const scope = await getPdvPilotAdminScope();
  if (!scope || scope.organizationId !== process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID) return reply({error: "unavailable"}, 404);
  const url = new URL(request.url), from = url.searchParams.get("from"), to = url.searchParams.get("to");
  const instant = (v: string | null) => v && /(?:Z|[+-]\d{2}:\d{2})$/i.test(v) ? Date.parse(v) : NaN;
  const start = instant(from), end = instant(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 31 * 86400000) return reply({error: "invalid_period"}, 400);
  try {
    const admin = createAdminClient(), signal = AbortSignal.timeout(8000);
    const gate = await admin.from("pdv_temporal_gates").select("enabled").eq("organization_id", scope.organizationId).abortSignal(signal).maybeSingle();
    if (gate.error || gate.data?.enabled !== true) return reply({error: "unavailable"}, 404);
    const {data, error, count} = await admin.from("pdv_temporal_sessions").select("state,attempts,usage_unknown,usage:visual->analysis->usage", {count: "exact"})
      .eq("organization_id", scope.organizationId).gte("created_at", new Date(start).toISOString()).lt("created_at", new Date(end).toISOString())
      .order("created_at").limit(1001).abortSignal(signal);
    if (error || !data || count === null) return reply({error: "unavailable"}, 503);
    // Never publish a truncated total as a complete accounting period.
    if (count > 1000 || count !== data.length) return reply({error: "narrow_period"}, 422);
    // Fetch only accounting, never hundreds of full observation documents.
    const rows = data.map(row => ({state: row.state, attempts: row.attempts,
      usage_unknown: row.usage_unknown, visual: {analysis: {usage: row.usage}}}));
    return reply({version: 1, from, to, ...aggregateTemporalMetrics(rows)});
  } catch { return reply({error: "unavailable"}, 503); }
}

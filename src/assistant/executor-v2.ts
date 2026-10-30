import { AssistantScopedSearchUnavailableError, scopedSearchFunctionMissing } from "./search-compatibility-v3";
import { createHybridSearchV3, resolveHybridRolloutV3, hybridOperationEligible } from "./hybrid-search-v3";
import { searchEvents, dateOnlyToIso, addDaysToDateOnly } from "@/src/lib/event-search-data";
import type { AssistantExecutionResult, AssistantPlanV2 } from "./v2-contracts";

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function collectEvidence(value: unknown) {
  const found = new Set<string>();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const visit = (current: unknown, key = "", depth = 0) => {
    if (depth > 8 || found.size >= 36 || current == null) return;
    if (typeof current === "string") {
      if (uuid.test(current) && /(event|evidence)/i.test(key) && !/(session|profile|observation)/i.test(key)) found.add(current);
      return;
    }
    if (Array.isArray(current)) return current.forEach((item) => visit(item, key, depth + 1));
    if (typeof current === "object") Object.entries(current as Record<string, unknown>).forEach(([k, v]) => visit(v, k, depth + 1));
  };
  visit(value);
  return [...found];
}

async function rpc(supabase: any, name: string, args: Record<string, unknown>) {
  const result = await supabase.rpc(name, args);
  if (result.error) {
    if (name === "assistant_hybrid_event_search_v3" && scopedSearchFunctionMissing(result.error)) {
      throw new AssistantScopedSearchUnavailableError();
    }
    throw new Error(`${name}: ${result.error.message}`);
  }
  if (objectValue(result.data).error) throw new Error("assistant_execution_unavailable");
  return result.data;
}

export async function executeAssistantPlanV2(input: {
  supabase: any;
  organizationId: string;
  plan: AssistantPlanV2;
  fromIso: string;
  toIso: string;
  compareFromIso: string | null;
  compareToIso: string | null;
  signal?: AbortSignal;
  timeZone?: string;
  selectedPeriod?: boolean;
}): Promise<AssistantExecutionResult> {
  const { organizationId, plan, fromIso, toIso } = input;
  const deadline = input.signal ?? AbortSignal.timeout(50000);
  const supabase = { rpc(name: string, args: Record<string, unknown>) {
    deadline.throwIfAborted();
    const request = input.supabase.rpc(name, args);
    return typeof request.abortSignal === "function" ? request.abortSignal(deadline) : request;
  } };
  const coverage = objectValue(await rpc(supabase, "assistant_coverage_summary_v2", {
    p_organization_id: organizationId,
    p_from: fromIso,
    p_to: toIso,
    p_camera_id: plan.legacyPlan.cameraId,
    p_site_id: plan.legacyPlan.siteId,
  }));
  const coverageCache = new Map<string, Record<string, unknown>>([
    [JSON.stringify([plan.legacyPlan.cameraId, plan.legacyPlan.siteId, fromIso, toIso]), coverage],
  ]);

  const calibratedCache = new Map<string, unknown>();
  const calibrated = async (cameraId: string | null, siteId: string | null, from: string, to: string) => {
    const key = JSON.stringify([cameraId, siteId, from, to]);
    if (!calibratedCache.has(key)) calibratedCache.set(key, await rpc(supabase, "assistant_calibrated_activity_summary_v1", {
      p_organization_id: organizationId, p_from: from, p_to: to,
      p_camera_id: cameraId, p_site_id: siteId,
    }));
    return calibratedCache.get(key);
  };

  const operationResults: Record<string, unknown> = {};
  const hybridTelemetry: unknown[] = [];
  const hybrid = await resolveHybridRolloutV3(organizationId, (name,args) => supabase.rpc(name,args)) ? createHybridSearchV3(async (args) => {
    const timeout = AbortSignal.timeout(2000);
    const request = input.supabase.rpc("assistant_hybrid_event_search_v3", args);
    const result = await request.abortSignal(AbortSignal.any([deadline, timeout]));
    deadline.throwIfAborted();
    if (result.error && !result.error.code && timeout.aborted) throw timeout.reason;
    return result;
  }, undefined, async (id) => {
    deadline.throwIfAborted();
    const checked = await supabase.rpc("assistant_search_access_v3", { p_organization_id: id });
    return !checked.error && checked.data === true;
  }) : null;

  for (const op of plan.operations) {
    deadline.throwIfAborted();
    const cameraId = op.cameraId ?? plan.legacyPlan.cameraId;
    const siteId = op.siteId ?? plan.legacyPlan.siteId;
    const opFrom = !input.selectedPeriod && op.fromDate && input.timeZone ? dateOnlyToIso(op.fromDate, input.timeZone)! : fromIso;
    const opTo = !input.selectedPeriod && op.toDate && input.timeZone ? dateOnlyToIso(addDaysToDateOnly(op.toDate, 1), input.timeZone)! : toIso;
    const scopeKey = JSON.stringify([cameraId, siteId, opFrom, opTo]);
    if (!coverageCache.has(scopeKey)) coverageCache.set(scopeKey, objectValue(await rpc(supabase,
      "assistant_coverage_summary_v2", { p_organization_id: organizationId, p_from: opFrom,
        p_to: opTo, p_camera_id: cameraId, p_site_id: siteId })));
    const scopeCoverage = coverageCache.get(scopeKey)!;

    switch (op.kind) {
      case "period_summary": {
        if (op.metric === "people") {
          if (!hybrid || op.apparentAgeGroup) { operationResults[op.id] = { available: false }; break; }
          operationResults[op.id] = await rpc(supabase, "assistant_people_appearances_v3", {
            p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
            p_camera_id: cameraId, p_site_id: siteId, p_zone_id: op.zoneId,
            p_after_confirmed_closing: op.afterConfirmedClosing,
            p_event_types: op.eventTypes.length ? op.eventTypes : null,
          });
          break;
        }
        const summary = await rpc(supabase, "assistant_period_summary", {
          p_organization_id: organizationId,
          p_from: opFrom,
          p_to: opTo,
          p_camera_id: cameraId,
          p_site_id: siteId,
        });
        operationResults[op.id] = {
          summary,
          calibratedActivity: await calibrated(cameraId, siteId, opFrom, opTo),
          ...(op.metric === "customers"
            ? { customerActivity: await rpc(supabase, "assistant_customer_appearances_v1", {
                p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
                p_camera_id: cameraId, p_site_id: siteId,
              }) }
            : {}),
        };
        break;
      }
      case "search_events": {
        const lexicalQuery = (op.query ?? plan.legacyPlan.query ?? "").trim();
        // A camera classification is stored in analyzed_payload; it need not
        // appear in the event headline. A natural-language full sentence can
        // therefore yield zero lexical hits even when an age-tagged event exists.
        // Keep every structured constraint when trying the definitive age RPC.
        const ageOnlyRetryAllowed = Boolean(op.apparentAgeGroup && lexicalQuery &&
          !/\\b(?:sem|exceto|contendo|sobre)\\b|["']/i.test(lexicalQuery));
        const ageOnlyQuery = () => rpc(supabase, "assistant_structured_event_search_v3", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
          p_zone_id: op.zoneId,
          p_event_types: op.eventTypes.length ? op.eventTypes : null,
          p_after_confirmed_closing: op.afterConfirmedClosing,
          p_requires_review: null,
          p_apparent_age_group: op.apparentAgeGroup,
          p_limit: plan.legacyPlan.evidenceLimit,
        });
        const withAgeRecovery = async (initial: Record<string, unknown>) => {
          const events = Array.isArray(initial.events) ? initial.events : [];
          if (events.length || !ageOnlyRetryAllowed) return initial;
          const verified = objectValue(await ageOnlyQuery());
          if (Number(verified.total ?? 0) <= 0) return initial;
          // The original lexical/location qualifier was not verified. Never
          // claim that an age-tagged event also matches that extra qualifier.
          return { ...verified, ageOnlyFallback: true };
        };
        const hybridResult = hybrid && hybridOperationEligible(op) &&
          !plan.plannerNotes.includes("adolescent:unsupported_separate_class") &&
          !["NO_COVERAGE", "FEATURE_DISABLED"].includes(String(scopeCoverage.dataState))
          ? await hybrid({ organizationId, from: opFrom, to: opTo,
            query: op.query ?? plan.legacyPlan.query ?? "", cameraId, siteId,
            operation: op, limit: plan.legacyPlan.evidenceLimit }) : null;
        if (hybridResult) {
          operationResults[op.id] = await withAgeRecovery(objectValue(hybridResult.result));
          hybridTelemetry.push(hybridResult.telemetry);
          break;
        }
        if (
          op.zoneId ||
          op.apparentAgeGroup ||
          op.afterConfirmedClosing !== null ||
          op.eventTypes.length
        ) {
          // The canonical structured RPC has no text argument. Never discard
          // an additional subject (e.g. child WITH piano). The pending scoped
          // RPC can run lexical-only without enabling semantic rollout/embeddings.
          // If absent on the old schema, fail explicitly; never drop text/filters.
          operationResults[op.id] = await withAgeRecovery(objectValue(await rpc(
            supabase,
            lexicalQuery ? "assistant_hybrid_event_search_v3" : "assistant_structured_event_search_v3",
            {
              p_organization_id: organizationId,
              p_from: opFrom,
              p_to: opTo,
              p_camera_id: cameraId,
              p_site_id: siteId,
              p_zone_id: op.zoneId,
              p_event_types: op.eventTypes.length ? op.eventTypes : null,
              p_after_confirmed_closing: op.afterConfirmedClosing,
              p_requires_review: null,
              p_apparent_age_group: op.apparentAgeGroup,
              p_limit: plan.legacyPlan.evidenceLimit,
              ...(lexicalQuery ? { p_query: lexicalQuery, p_embedding: null, p_semantic_query: null } : {}),
            },
          )));
        } else {
          const result = await searchEvents(organizationId, {
            query: (op.query ?? plan.legacyPlan.query) || null,
            from: opFrom,
            to: opTo,
            cameraId,
            siteId,
            limit: plan.legacyPlan.evidenceLimit,
            offset: 0,
            throwOnError: true,
          });
          operationResults[op.id] = { total: result.total, events: result.rows };
        }
        break;
      }
      case "compare_periods": {
        if (!input.compareFromIso || !input.compareToIso) {
          operationResults[op.id] = {};
          break;
        }
        const [a, b] = await Promise.all([
          rpc(supabase, "assistant_period_summary", {
            p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
            p_camera_id: cameraId, p_site_id: siteId,
          }),
          rpc(supabase, "assistant_period_summary", {
            p_organization_id: organizationId, p_from: input.compareFromIso, p_to: input.compareToIso,
            p_camera_id: cameraId, p_site_id: siteId,
          }),
        ]);
        let customerActivity: [unknown, unknown] | null = null;
        if (op.metric === "customers") {
          customerActivity = await Promise.all([
            rpc(supabase, "assistant_customer_appearances_v1", {
              p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
              p_camera_id: cameraId, p_site_id: siteId,
            }),
            rpc(supabase, "assistant_customer_appearances_v1", {
              p_organization_id: organizationId, p_from: input.compareFromIso, p_to: input.compareToIso,
              p_camera_id: cameraId, p_site_id: siteId,
            }),
          ]);
        }
        operationResults[op.id] = {
          periodA: { summary: a, ...(customerActivity ? { customerActivity: customerActivity[0] } : {}) },
          periodB: { summary: b, ...(customerActivity ? { customerActivity: customerActivity[1] } : {}) },
        };
        break;
      }
      case "routine_deviation":
        operationResults[op.id] = await rpc(supabase, "assistant_routine_deviation_summary", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "operating_hours":
        operationResults[op.id] = await rpc(supabase, "assistant_operating_hours_summary", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "camera_health_current":
        operationResults[op.id] = await rpc(supabase, "assistant_camera_health_summary_v1", {
          p_organization_id: organizationId, p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "camera_health_history":
        operationResults[op.id] = await rpc(supabase, "assistant_camera_health_history_v2", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "cross_camera_sequence":
        operationResults[op.id] = await rpc(supabase, "assistant_cross_camera_journeys_v2", {
          p_organization_id: organizationId,
          p_from: opFrom,
          p_to: opTo,
          p_site_id: siteId,
          p_from_camera_id: op.fromCameraId,
          p_to_camera_id: op.toCameraId,
          p_subject_type: op.metric === "vehicles" ? "vehicle" : op.metric === "customers" ? "person" : null,
        });
        break;
      case "visual_state":
        operationResults[op.id] = await rpc(supabase, "assistant_visual_state_summary", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "interactions":
        operationResults[op.id] = await rpc(supabase, "assistant_operational_sessions_summary", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "continuity_people":
        operationResults[op.id] = await rpc(supabase, "assistant_continuity_summary", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "continuity_vehicles":
        operationResults[op.id] = await rpc(supabase, "assistant_vehicle_continuity_summary", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "staff_activity": {
        const [profiles, activity] = await Promise.all([
          rpc(supabase, "assistant_staff_operational_profile_summary_v1", {
            p_organization_id: organizationId, p_camera_id: cameraId, p_site_id: siteId,
          }),
          calibrated(cameraId, siteId, opFrom, opTo),
        ]);
        operationResults[op.id] = { profiles, calibratedActivity: activity };
        break;
      }
      case "queue_analysis":
        operationResults[op.id] = await rpc(supabase, "assistant_queue_analysis_v1", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "process_summary":
        operationResults[op.id] = await rpc(supabase, "assistant_operational_process_summary_v1", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
      case "attention_summary":
        operationResults[op.id] = await rpc(supabase, "assistant_attention_summary_v2", {
          p_organization_id: organizationId, p_from: opFrom, p_to: opTo,
          p_camera_id: cameraId, p_site_id: siteId,
        });
        break;
    }
    operationResults[op.id] = { ...objectValue(operationResults[op.id]), coverage: scopeCoverage };
  }

  deadline.throwIfAborted();
  const retrievedData = { operationResults, coverage, ...(hybridTelemetry.length ? { hybridTelemetry } : {}) };
  return {
    retrievedData,
    candidateEvidenceIds: [...new Set([
      ...collectEvidence(retrievedData),
      ...plan.operations.filter((op) => op.kind === "search_events").flatMap((op) => {
        const payload = objectValue(operationResults[op.id]);
        const events = payload.events;
        return Array.isArray(events) ? events.map((event) => objectValue(event).id)
          .filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) : [];
      }),
    ])].slice(0, 12),
    coverage,
  };
}

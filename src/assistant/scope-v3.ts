import { AssistantPlanV2Schema, type AssistantDirectoryV2, type AssistantPlanV2 } from "./v2-contracts";

/** Explicit organization-wide language is allowed to override a previously
 * selected camera/site picker, but only within the authenticated organization. */
export function requestsAllCameras(message: string) {
  const n = message.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(?:qualquer(?: uma das)?|todas? as|cada uma das)\s+cameras?\b/.test(n);
}

/** Never turn an unknown/incompatible hard filter into an unfiltered search. */
export function sanitizeAssistantScope(plan: AssistantPlanV2, directory: AssistantDirectoryV2,
  selectedCameraId: string | null, selectedSiteId: string | null): AssistantPlanV2 {
  const invalid = () => { throw new Error("assistant_scope_invalid"); };
  const site = (id: string | null) => {
    if (id && !directory.sites.some(s => s.id === id)) invalid();
    return id;
  };
  const camera = (id: string | null, siteId: string | null) => {
    if (id) {
      const found = directory.cameras.find(c => c.id === id);
      if (!found || (siteId && found.siteId !== siteId)) invalid();
    }
    return id;
  };
  const siteId = site(selectedSiteId ?? plan.legacyPlan.siteId);
  const cameraId = camera(selectedCameraId ?? plan.legacyPlan.cameraId, siteId);
  const operations = plan.operations.map(op => {
    if (op.kind !== "search_events" && !(op.kind === "period_summary" && op.metric === "people") &&
      (op.zoneId || op.apparentAgeGroup || op.eventTypes.length || op.afterConfirmedClosing !== null)) invalid();
    if (op.visualEntityId && op.kind !== "visual_state") invalid();
    if (op.processId && op.kind !== "process_summary") invalid();
    const opSite = site(selectedSiteId ?? op.siteId ?? siteId);
    const opCamera = camera(selectedCameraId ?? op.cameraId ?? cameraId, opSite);
    for (const date of [op.fromDate, op.toDate]) {
      if (date && (!Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) invalid();
    }
    if (op.fromDate && op.toDate && op.fromDate > op.toDate) invalid();
    const constraints = [
      op.zoneId ? directory.zones.find(z => z.id === op.zoneId) : null,
      op.visualEntityId ? directory.visualEntities.find(e => e.id === op.visualEntityId && e.enabled) : null,
      op.processId ? directory.processes.find(p => p.id === op.processId) : null,
    ];
    for (const [index, id] of [op.zoneId, op.visualEntityId, op.processId].entries()) {
      const found = constraints[index];
      if (id && (!found || (opSite && found.siteId !== opSite) || (opCamera && found.cameraId && found.cameraId !== opCamera))) invalid();
    }
    return { ...op, siteId: opSite, cameraId: opCamera,
      fromCameraId: camera(op.fromCameraId, opSite), toCameraId: camera(op.toCameraId, opSite) };
  });
  return AssistantPlanV2Schema.parse({ ...plan, legacyPlan: { ...plan.legacyPlan, siteId, cameraId }, operations });
}

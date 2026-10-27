import { readPilotReport } from "./pilot-report";

export type VisualResultScope = Readonly<{
  organizationId:string; sessionId:string; cameraId:string; zoneId:string;
  branchId:string; terminalId:string; evidenceIds:readonly string[];
}>;

/** Minimal server persistence contract. Experimental diagnostics, model text,
 * paths, provider responses and arbitrary metadata are deliberately discarded.
 * This function validates scope; it does not grant access to any evidence. */
export function sanitizeVisualResult(raw:unknown, scope:VisualResultScope) {
  try {
    if(new Set(scope.evidenceIds).size!==scope.evidenceIds.length)throw new Error();
    const text=typeof raw==="string"?raw:JSON.stringify(raw);
    if(typeof text!=="string"||Buffer.byteLength(text,"utf8")>256*1024)throw new Error();
    const report=readPilotReport(text,scope);
    const {frames,wallMs,cpuMs}=report.metrics;
    // Keep malformed or unbounded telemetry out of stored reports.
    if((wallMs!==undefined&&(!Number.isFinite(wallMs)||wallMs>360000))||
       (cpuMs!==undefined&&(!Number.isFinite(cpuMs)||cpuMs>720000)))throw new Error();
    return {
      version:1 as const,
      organizationId:report.organizationId,sessionId:report.sessionId,
      cameraId:report.cameraId,zoneId:report.zoneId,
      branchId:report.branchId,terminalId:report.terminalId,
      evidenceIds:[...report.evidenceIds].sort(),
      status:"inconclusive" as const,
      validation:"experimental_not_homologated" as const,
      skuIdentification:"none" as const,
      reason:report.reason,
      metrics:{frames,providerCalls:0 as const,providerCostUsd:0 as const,computeCostUsd:null,
        ...(wallMs===undefined?{}:{wallMs}),...(cpuMs===undefined?{}:{cpuMs})},
    };
  } catch {
    // Never expose schema issues containing private data or provider output.
    throw new Error("pdv_visual_result_rejected");
  }
}
export type SanitizedVisualResult=ReturnType<typeof sanitizeVisualResult>;

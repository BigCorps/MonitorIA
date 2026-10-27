import { z } from "zod";
const diagnostic=z.union([z.object({status:z.enum(["matched","review"]),observedUnits:z.number().int().min(0).max(100000),registeredUnits:z.number().int().min(0).max(100000),difference:z.number().int().min(-100000).max(100000)}),z.object({status:z.literal("inconclusive"),reason:z.string().max(100)}),z.object({status:z.literal("waiting_sale")})]);
const report=z.object({version:z.literal(1),organizationId:z.string().uuid(),sessionId:z.string().uuid(),cameraId:z.string().uuid(),zoneId:z.string().uuid(),branchId:z.literal("37766"),terminalId:z.string().max(120),
  evidenceIds:z.array(z.string().uuid()).min(1).max(12),status:z.literal("inconclusive"),validation:z.literal("experimental_not_homologated"),skuIdentification:z.literal("none"),
  reason:z.enum(["video_invalid","video_missing_frames","video_gap","clock_uncertainty","model_not_homologated","deadline","session_budget","processing_failed","invalid_result"]),
  diagnostic:diagnostic.optional(),
  metrics:z.object({frames:z.number().int().min(0).max(12000).nullable(),providerCalls:z.literal(0),providerCostUsd:z.literal(0),computeCostUsd:z.null(),wallMs:z.number().nonnegative().optional(),cpuMs:z.number().nonnegative().optional()})});
export type PilotReport=z.infer<typeof report>;
export function readPilotReport(text:string,scope:{organizationId:string;sessionId:string;cameraId:string;zoneId:string;branchId:string;terminalId:string;evidenceIds:readonly string[]}):PilotReport{
  if(text.length>256*1024)throw new Error("report_limit");
  let value:unknown=JSON.parse(text);
  if(value&&typeof value==="object"&&"result" in value){const r=(value as {result:unknown}).result;value=typeof r==="string"?JSON.parse(r):r;}
  const parsed=report.parse(value);
  if(parsed.organizationId!==scope.organizationId||parsed.sessionId!==scope.sessionId||parsed.cameraId!==scope.cameraId||parsed.zoneId!==scope.zoneId||parsed.branchId!==scope.branchId||parsed.terminalId!==scope.terminalId||
     new Set(parsed.evidenceIds).size!==parsed.evidenceIds.length||parsed.evidenceIds.length!==scope.evidenceIds.length||parsed.evidenceIds.some(id=>!scope.evidenceIds.includes(id)))throw new Error("report_scope");
  if(parsed.diagnostic&&(parsed.diagnostic.status==="matched"||parsed.diagnostic.status==="review")&&parsed.diagnostic.difference!==parsed.diagnostic.observedUnits-parsed.diagnostic.registeredUnits)throw new Error("report_quantity");
  // Local reports are untrusted observations, never authority for server-side outcomes.
  return parsed;
}

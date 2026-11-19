import { z } from "zod";

const instant=z.string().datetime({offset:true});
const id=z.string().regex(/^[a-zA-Z0-9:_-]{1,120}$/);
const point=z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)}).strict();
const item=z.object({reference:z.string().max(120).nullable(),productCode:z.string().max(120).nullable(),productName:z.string().max(150).nullable().optional(),quantity:z.number().min(0).max(100000),cancelled:z.boolean(),movedAt:instant.nullable(),cancelledAt:instant.nullable(),cancellationReason:z.null()}).strict();
export const saleSchema=z.object({externalKey:z.string().max(400),saleId:id,branchId:id,terminalId:id,pointOfSaleId:id.nullable(),openedAt:instant.nullable(),receivedAt:instant.nullable(),reversedAt:instant.nullable(),hasCancellation:z.boolean(),reversed:z.boolean(),zeroTotalCandidate:z.boolean(),totalAmount:z.number().nonnegative().nullable(),cancelledAmount:z.number().nonnegative().nullable(),paymentRecorded:z.boolean(),items:z.array(item).max(2500),registeredUnits:z.number().nonnegative(),cancelledUnits:z.number().nonnegative()}).strict();
/** Local operator export, never a remote authorization token. No URLs, credentials or raw supplier DTO. */
export const pilotManifestSchema=z.object({
  version:z.literal(1),organizationId:z.string().uuid(),sessionId:z.string().uuid(),cameraId:z.string().uuid(),zoneId:z.string().uuid(),
  branchId:z.literal("37766"),terminalId:id,authorizationReference:id,
  startedAt:instant,endedAt:instant,deadline:instant,
  clockOffsetSeconds:z.number().min(-86400).max(86400),clockUncertaintyMs:z.number().min(0),
  unitsComparable:z.boolean(),sessionWindowComplete:z.boolean(),
  sessions:z.array(z.object({id:z.string().uuid(),startedAt:instant,endedAt:instant}).strict()).min(1).max(200),
  zone:z.array(point).min(3).max(24),direction:z.enum(["left-to-right","right-to-left","top-to-bottom","bottom-to-top"]),
  clips:z.array(z.object({assetId:z.string().uuid(),filePath:z.string().startsWith("/"),clipStartedAt:instant,sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict()).min(1).max(12),
  sales:z.array(saleSchema).max(500),
}).strict();
export type PilotManifest=z.infer<typeof pilotManifestSchema>;

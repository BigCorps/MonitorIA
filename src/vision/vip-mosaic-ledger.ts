import { executeMosaicVisionBatch, type MosaicVisionBatch } from "./vip-mosaic";

type Dispatch = Parameters<typeof executeMosaicVisionBatch>[0];

/** Internal worker boundary. Context and hold come from the authenticated server, never the Agent payload. */
export function bindMosaicVisionLedger(
  db: { rpc(name: string, params: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> },
  scope: { organizationId: string; groupId: string; installationId: string; revision: string; reserveMicrosUsd: number },
): Pick<Dispatch, "reserve" | "recordReceipt"> {
  const { organizationId, groupId, installationId, revision, reserveMicrosUsd } = { ...scope };
  if (!Number.isSafeInteger(reserveMicrosUsd) || reserveMicrosUsd <= 0) throw new Error("mosaic_ledger_invalid_hold");

  return {
    async reserve(callId, batch: MosaicVisionBatch) {
      if (!batch.length || batch.some((item) => item.organizationId !== organizationId || item.groupId !== groupId)) {
        throw new Error("mosaic_ledger_outside_scope");
      }
      const result = await db.rpc("reserve_vip_mosaic_batch", {
        p_id: callId, p_organization_id: organizationId, p_group: groupId, p_agent: installationId,
        p_revision: revision, p_camera_ids: batch.map(({ cameraId }) => cameraId),
        p_reserved_usd: reserveMicrosUsd / 1_000_000,
      });
      if (result.error) throw new Error("mosaic_ledger_reserve_failed");
      return result.data === true;
    },
    async recordReceipt({ receipt }) {
      if (receipt.organizationId !== organizationId || receipt.groupId !== groupId || !receipt.providerResponseId) {
        throw new Error("mosaic_ledger_invalid_receipt");
      }
      // An unreported token count uses zeros in usage_events. A NULL billed
      // amount keeps the full hold and remains an unknown charge.
      const result = await db.rpc("record_vip_mosaic_receipt", {
        p_id: receipt.callId, p_organization_id: organizationId, p_provider: receipt.provider, p_model: receipt.model,
        p_response: receipt.providerResponseId, p_input: receipt.usage?.inputTokens ?? 0,
        p_cached: receipt.usage?.cachedInputTokens ?? 0, p_output: receipt.usage?.outputTokens ?? 0,
        p_reasoning: receipt.usage?.reasoningTokens ?? 0, p_latency_ms: receipt.latencyMs,
        p_actual_usd: receipt.measuredCostMicrosUsd === null ? null : receipt.measuredCostMicrosUsd / 1_000_000,
      });
      if (result.error || result.data == null) throw new Error("mosaic_ledger_receipt_failed");
    },
  };
}

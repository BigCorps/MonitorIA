const receipt = [
  "p_provider", "p_model", "p_response", "p_input", "p_cached", "p_output", "p_reasoning", "p_latency_ms", "p_actual_usd",
];
const argsByFunction = new Map([
  ["reserve_vip_mosaic_batch", ["p_id", "p_organization_id", "p_group", "p_agent", "p_revision", "p_camera_ids", "p_reserved_usd"]],
  ["reserve_vip_mosaic_submission", ["p_id", "p_organization_id", "p_group_id", "p_agent_id", "p_revision", "p_key_id", "p_camera_ids", "p_reserved_usd"]],
  ["renew_vip_mosaic_media_path", ["p_agent", "p_key", "p_batch", "p_event", "p_lease", "p_asset"]],
  ["release_vip_mosaic_media_verification", ["p_batch", "p_event", "p_lease"]],
  ["prepare_vip_mosaic_publication", ["p_agent", "p_key", "p_nonce", "p_timestamp", "p_batch", "p_event", "p_manifest"]],
  ["commit_vip_mosaic_publication", ["p_agent", "p_key", "p_batch", "p_event", "p_lease", "p_analysis", "p_verified_assets"]],
  ["record_vip_mosaic_receipt", ["p_id", "p_organization_id", ...receipt]],
  ["stage_vip_mosaic_submission_with_frames", ["p_agent_id", "p_key_id", "p_nonce", "p_timestamp_ms",
    "p_id", "p_group_id", "p_revision", "p_request_sha256", "p_event_ids", "p_camera_ids", "p_started_ats", "p_ended_ats", "p_frames"]],
  ["finish_vip_mosaic_submission", ["p_id", "p_organization_id", "p_results", ...receipt]],
]);

// The local checks use the real migrations. This adapter stands in for PostgREST.
export function mosaicFixtureRpc(db: { query<T>(sql: string, values: unknown[]): Promise<{ rows: T[] }> }) {
  return {
    async rpc(name: string, params: Record<string, unknown>) {
      try {
        const ordered = argsByFunction.get(name);
        if (!ordered) throw new Error("rpc_invalid");
        const values = ordered.map((key) => params[key]);
        const placeholders = values.map((_, index) => "$" + (index + 1)).join(",");
        const response = await db.query<{ data: unknown }>(`select public.${name}(${placeholders}) as data`, values);
        return { data: response.rows[0]?.data, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
  };
}

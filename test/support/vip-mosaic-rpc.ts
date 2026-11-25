import type { PGlite } from "@electric-sql/pglite";

// The local checks use the real migration. This adapter stands in for PostgREST.
export function mosaicFixtureRpc(db: PGlite) {
  return {
    async rpc(name: string, params: Record<string, unknown>) {
      try {
        const ordered = name === "reserve_vip_mosaic_batch"
          ? ["p_id", "p_organization_id", "p_group", "p_agent", "p_revision", "p_camera_ids", "p_reserved_usd"]
          : ["p_id", "p_organization_id", "p_provider", "p_model", "p_response", "p_input", "p_cached",
            "p_output", "p_reasoning", "p_latency_ms", "p_actual_usd"];
        const values = ordered.map((key) => params[key]);
        const placeholders = values.map((_, index) => "$" + (index + 1)).join(",");
        if (name !== "reserve_vip_mosaic_batch" && name !== "record_vip_mosaic_receipt") throw new Error("rpc_invalid");
        const response = await db.query<{ data: unknown }>(`select public.${name}(${placeholders}) as data`, values);
        return { data: response.rows[0]?.data, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
  };
}

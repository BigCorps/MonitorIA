import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";
import type { TouchPayConnection } from "./contract";
import type { Preview } from "./vault";

type Scope = { userId: string; organizationId: string };
type Version = { id: string; revision: string; siteId: string };

export function touchPayStore(scope: Scope) {
  const db = createAdminClient();
  const org = scope.organizationId;
  const common = { p_org: org, p_user: scope.userId };
  return {
    async connections(): Promise<TouchPayConnection[]> {
      const { data, error } = await db
        .from("touchpay_connections")
        .select(
          "id,site_id,revision,point_id,machine_box_id,local_name,audit_day,sale_count,line_count,unit_count,total_cents",
        )
        .eq("organization_id", org)
        .order("local_name")
        .limit(501);
      if (error || !data || data.length > 500) throw Error("touchpay_state");
      return data.map((c) => ({
        id: c.id,
        revision: c.revision,
        siteId: c.site_id,
        point: { id: c.point_id, machineBoxId: c.machine_box_id, localName: c.local_name },
        summary: {
          day: c.audit_day,
          saleCount: c.sale_count,
          lineCount: c.line_count,
          unitCount: Number(c.unit_count),
          totalCents: Number(c.total_cents),
        },
      }));
    },
    async credential(c: Version) {
      const { data, error } = await db
        .from("touchpay_connections")
        .select("credential_ciphertext")
        .eq("organization_id", org)
        .eq("site_id", c.siteId)
        .eq("id", c.id)
        .eq("revision", c.revision)
        .maybeSingle();
      if (error || !data?.credential_ciphertext) throw Error("touchpay_state");
      return String(data.credential_ciphertext);
    },
    async remove(c: Version) {
      const { data, error } = await db.rpc("touchpay_write_setup", {
        ...common,
        p_id: c.id,
        p_site: c.siteId,
        p_revision: c.revision,
        p_intent: "remove",
      });
      return !error && data === true;
    },
    async record(x: Preview, ciphertext: string | null) {
      const { data, error } = await db.rpc("touchpay_write_setup", {
        ...common,
        p_id: x.id,
        p_site: x.siteId,
        p_revision: x.revision,
        p_intent: ciphertext === null ? "recheck" : "save",
        p_ciphertext: ciphertext,
        p_point: x.pointId,
        p_box: x.machineBoxId,
        p_name: x.localName,
        p_day: x.summary.day,
        p_sales: x.summary.saleCount,
        p_lines: x.summary.lineCount,
        p_units: x.summary.unitCount,
        p_cents: x.summary.totalCents,
      });
      return !error && data === true;
    },
  };
}

import type { createAdminClient } from "../lib/supabase/admin";
import { isOniiDailyHeader } from "./onii-daily-snapshot";

type Candidate = {
  id: string;
  organization_id: string;
  site_id: string;
  branch_code: string;
  revision: number;
  store: unknown;
  headers: unknown;
  review: unknown;
  organization: { id: string; name: string } | null;
  site: { id: string; organization_id: string; name: string } | null;
  terminals: { module_id: string; terminal_id: string }[];
};

export type ReportTarget = {
  id: string;
  label: string;
  organizationId: string;
  branchCode: string;
  terminalId: string;
  exportStore: string;
  headers: string[];
  review: unknown;
  revision: number;
};

const key = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const valid = (s: unknown, max: number): s is string =>
  typeof s === "string" && s.length <= max && !!s.trim() && !/[\u0000-\u001f\u007f]/.test(s);

/** The report identifies the store by name only. Never pick the first match,
 * even if a different active module has an incomplete terminal binding. */
export function selectReportTargets(rows: readonly Candidate[]): ReportTarget[] {
  const stores = new Map<string, number>();
  const labels = new Map<string, number>();
  const targets: ReportTarget[] = [];
  for (const row of rows) {
    const { organization, site, terminals, store, headers } = row;
    if (!valid(store, 200)) continue;
    stores.set(key(store), (stores.get(key(store)) ?? 0) + 1);
    if (!organization || !site || organization.id !== row.organization_id ||
        site.id !== row.site_id || site.organization_id !== row.organization_id ||
        !valid(organization.name, 255) || !valid(site.name, 255) ||
        !Number.isSafeInteger(row.revision) || row.revision < 1 ||
        !valid(row.branch_code, 30) || !Array.isArray(terminals) || terminals.length !== 1 ||
        terminals[0]?.module_id !== row.id || !valid(terminals[0].terminal_id, 60) ||
        !Array.isArray(headers) || !headers.every(h => typeof h === "string") ||
        !isOniiDailyHeader(headers, headers)) continue;

    const label = [organization.name.trim(), site.name.trim(), "Onii"].join(" · ");
    labels.set(key(label), (labels.get(key(label)) ?? 0) + 1);
    targets.push({
      id: row.id, label, organizationId: row.organization_id, branchCode: row.branch_code,
      terminalId: terminals[0].terminal_id, exportStore: store, headers,
      review: row.review, revision: row.revision,
    });
  }
  return targets
    .filter(t => stores.get(key(t.exportStore)) === 1 && labels.get(key(t.label)) === 1)
    .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}

/** Server only. Caller must authorize each request before listing or importing.
 * Only id and label are intended for the upload form. */
export async function listReportTargets(admin: ReturnType<typeof createAdminClient>): Promise<ReportTarget[]> {
  const { data, error, count } = await admin.from("agent_pdv_modules")
    .select(`
      id,organization_id,site_id,branch_code,revision,
      store:config->exportStore,headers:config->headers,review:config->oniiVisitReview,
      organization:organizations(id,name),site:sites(id,organization_id,name),
      terminals:agent_pdv_terminals(module_id,terminal_id)
    `, { count: "exact" })
    .eq("provider", "onii").eq("enabled", true).eq("paused", false)
    .not("activated_at", "is", null).is("token_hash", null)
    .eq("config->>kind", "onii_daily_file_v1")
    .limit(2, { referencedTable: "terminals" })
    .overrideTypes<Candidate[], { merge: false }>();
  // A truncated result may conceal a second tenant with the same store name.
  if (error || !data || data.length !== count) throw new Error("report_targets_unavailable");
  return selectReportTargets(data);
}

import { getAuthorizedPdvBranches } from "@/src/pdv-legal/authorized-terminals";

export type PdvNoticeAuthorization = Readonly<{
  enabled: boolean;
  terminals: readonly Readonly<{ organizationId: string; branchCode: string; terminalId: string }>[];
}>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Snapshot of the SAME server-environment gates the dashboard applies in
 * loadPdvMonitoringSales/isAuthorizedPdvTerminal. Fail closed: monitoring off,
 * an invalid/oversized list or a pilot organization mismatch yields no
 * authorized terminal. Never includes credentials or anything client-provided.
 */
export function pdvNoticeAuthorizationFromEnv(env: Readonly<Record<string, string | undefined>>): PdvNoticeAuthorization {
  if (env.PDV_LEGAL_MONITORING_ENABLED !== "true") return { enabled: false, terminals: [] };
  const raw = env.PDV_LEGAL_VERIFIED_TERMINALS_JSON;
  // Exactly the dashboard rule (monitoring-sales.ts): raw value, no trimming.
  const pilot = env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
  let organizations: string[] = [];
  try {
    const rows: unknown = raw && raw.length <= 10000 ? JSON.parse(raw) : [];
    organizations = Array.isArray(rows) ? [...new Set(rows.flatMap(row =>
      row && typeof row === "object" && typeof (row as Record<string, unknown>).organizationId === "string"
        ? [String((row as Record<string, unknown>).organizationId)] : []))] : [];
  } catch { return { enabled: true, terminals: [] }; }
  const terminals = organizations
    .filter(id => uuid.test(id) && (!pilot || pilot === id))
    .flatMap(organizationId => getAuthorizedPdvBranches(raw, organizationId)
      .flatMap(branch => branch.terminalIds.map(terminalId => ({ organizationId, branchCode: branch.code, terminalId }))))
    .slice(0, 2000);
  return { enabled: true, terminals };
}

type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ error: unknown }> };
/** Publishes the snapshot; any failure leaves the previous one to expire (fail closed). */
export async function syncPdvNoticeAuthorization(db: Rpc, env: Readonly<Record<string, string | undefined>>) {
  // Only the production deployment owns the shared snapshot: a preview or
  // local run sharing the database must never overwrite it.
  if (env.VERCEL_ENV !== "production") return "skipped" as const;
  const snapshot = pdvNoticeAuthorizationFromEnv(env);
  const { error } = await db.rpc("aviso_pdv_sync_authorization", {
    p_enabled: snapshot.enabled, p_terminals: snapshot.terminals,
  });
  return error ? "unavailable" as const : "synced" as const;
}

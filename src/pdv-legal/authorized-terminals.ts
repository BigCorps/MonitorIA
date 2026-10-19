/** Server-only configuration populated after supplier discovery has been verified.
 * Never trust branch/terminal identifiers posted by a browser as authorization.
 */
export function isAuthorizedPdvTerminal(raw: string | undefined, organizationId: string,
  branchId: string, terminalId: string): boolean {
  if (!raw || raw.length > 10000) return false;
  try {
    const entries: unknown = JSON.parse(raw);
    return Array.isArray(entries) && entries.length <= 100 && entries.some(value => {
      if (!value || typeof value !== "object") return false;
      const row = value as Record<string, unknown>;
      return row.organizationId === organizationId && row.branchId === branchId &&
        Array.isArray(row.terminalIds) && row.terminalIds.length <= 20 && row.terminalIds.includes(terminalId);
    });
  } catch { return false; }
}

export type PdvAuthorizedBranch = { code: string; name: string; terminalIds: string[] };
export function getAuthorizedPdvBranches(raw: string | undefined, organizationId: string): PdvAuthorizedBranch[] {
  if (!raw || raw.length > 10000) return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > 100) return [];
    return rows.flatMap(value => {
      if (!value || typeof value !== "object") return [];
      const row = value as Record<string, unknown>;
      if (row.organizationId !== organizationId || typeof row.branchId !== "string" ||
          !/^[1-9]\d{0,9}$/.test(row.branchId) || !Array.isArray(row.terminalIds) ||
          !row.terminalIds.length || row.terminalIds.length > 20 ||
          row.terminalIds.some(id => typeof id !== "string" || !/^[A-F0-9]{12}$/.test(id))) return [];
      return [{ code: row.branchId, name: typeof row.branchName === "string" && row.branchName.length <= 150
        ? row.branchName : `Filial ${row.branchId}`, terminalIds: [...row.terminalIds] as string[] }];
    });
  } catch { return []; }
}

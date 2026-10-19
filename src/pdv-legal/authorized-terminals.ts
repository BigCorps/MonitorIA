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

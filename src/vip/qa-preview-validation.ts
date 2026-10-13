/** Pure, strict 24h check for a service-role-issued visual-preview grant. */
export function isQaPreviewValid(value: unknown, now = Date.now()): value is {
  mode: "read_only";
  invoiceNumber: string;
  issuedAt: string;
  expiresAt: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const until = typeof data.expiresAt === "string" ? Date.parse(data.expiresAt) : NaN;
  const issued = typeof data.issuedAt === "string" ? Date.parse(data.issuedAt) : NaN;
  return data.mode === "read_only" &&
    typeof data.invoiceNumber === "string" &&
    /^MON-\d{4}-\d{6}$/.test(data.invoiceNumber) &&
    Number.isFinite(issued) && issued <= now + 60000 &&
    Number.isFinite(until) && until > now && until > issued &&
    until - issued <= 86400000 + 5000;
}

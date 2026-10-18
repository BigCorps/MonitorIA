/** Validates a grant read from service-only vip_projects metadata, never request input. */
export function notificationSetupAllowed(path: string, grant: unknown, now = Date.now()): boolean {
  if (path !== "/dashboard/avisos" || !grant || typeof grant !== "object" || Array.isArray(grant)) return false;
  const value = grant as Record<string, unknown>;
  if (value.mode !== "notifications_only" || typeof value.issuedAt !== "string" || typeof value.expiresAt !== "string") return false;
  const issued = Date.parse(value.issuedAt), expires = Date.parse(value.expiresAt);
  return Number.isFinite(issued) && Number.isFinite(expires) && issued <= now && now < expires &&
    expires > issued && expires - issued <= 72 * 60 * 60 * 1000;
}

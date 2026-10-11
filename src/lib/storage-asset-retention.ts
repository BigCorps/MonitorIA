/** A ready row can outlive its retention deadline while cleanup is delayed. */
export function signedAssetLifetimeSeconds(expiresAt: string | null, nowMs = Date.now()): number | null {
  if (expiresAt === null) return 300;
  const deadline = Date.parse(expiresAt);
  if (!Number.isFinite(deadline)) return null;
  const remaining = Math.floor((deadline - nowMs) / 1000);
  return remaining > 0 ? Math.min(300, remaining) : null;
}

/** Server-only rollout scope. Empty, malformed or wildcard lists admit nobody.
 * This gate authorizes NEW enrollment only; it must never weaken existing PoP
 * or prevent an already accepted key from confirming a lost response.
 */
export function isAgentInV104EnrollmentPilot(
  agentId: string,
  configured = process.env.AGENT_V104_INSTALLATION_PILOT_AGENT_IDS,
): boolean {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(agentId) || !configured?.trim()) return false;
  const ids = configured.split(",").map((id) => id.trim().toLowerCase());
  if (ids.some((id) => !uuid.test(id))) return false;
  return ids.includes(agentId.toLowerCase());
}

/** Public distribution still requires a fresh server-issued enrollment grant.
 * This switch only widens rollout scope; it never authorizes bearer-only
 * enrollment or replacement of an already bound installation key.
 */
export function isAgentAllowedV104Enrollment(
  agentId: string,
  publicRollout = process.env.AGENT_V104_PUBLIC_ENROLLMENT_ENABLED,
  pilots = process.env.AGENT_V104_INSTALLATION_PILOT_AGENT_IDS,
): boolean {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(agentId)) return false;
  return publicRollout === "true" || isAgentInV104EnrollmentPilot(agentId, pilots);
}

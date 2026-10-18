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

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

/** UI only. Server-side grant and cryptographic proof remain mandatory. */
export function installationControlAvailability(
  agent: { id: string; version?: string | null },
  enrollment = process.env.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED,
  recovery = process.env.AGENT_V104_INSTALLATION_RECOVERY_ENABLED,
  publicRollout = process.env.AGENT_V104_PUBLIC_ENROLLMENT_ENABLED,
  pilots = process.env.AGENT_V104_INSTALLATION_PILOT_AGENT_IDS,
) {
  const canEnroll = enrollment === "true" &&
    ((agent.version === "1.0.4" && isAgentAllowedV104Enrollment(agent.id, publicRollout, pilots)) ||
     (agent.version === "1.0.9" && isAgentInV104EnrollmentPilot(agent.id, pilots)));
  const canRecover = agent.version === "1.0.4" && recovery === "true";
  return { canEnroll, canRecover };
}


// Narrow assisted fiscal pilot. The route still requires a fresh grant,
// possession proof, immutable binding and the organization billing opt-in.
export function isAssistedSyndataInstallation(agent:{id:string;siteId:string|null;organizationId:string;platform:string|null;version:string|null}):boolean {
  if(agent.platform!=="win32"||agent.version!=="1.0.9")return false;
  return (agent.id==="f17b478f-5284-409c-b751-3a7899e256da"&&agent.siteId==="11ea971f-c193-4a87-b3a7-bdcdef2e25d7")
    ||(agent.id==="366c6849-2646-450a-9f22-4c43afc157ba"&&agent.siteId==="7a736b2b-793a-4299-ae41-699123322f60"&&agent.organizationId==="f7f8a517-9101-48c6-a352-f1c9144c2d15");
}

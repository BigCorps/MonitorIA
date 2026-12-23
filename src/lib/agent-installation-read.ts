type Installation = {
  agent_id: string;
  key_id: string;
  public_key_pem: string;
  installation_platform: string;
  android_authorization_id?: string | null;
};

// The FK is also the child PK. PostgREST returns an object or explicit null.
// Never interpret a malformed or missing projection as a legacy installation.
export async function readAgentInstallation(
  agent: { id: string; installation?: unknown },
  lookup: () => Promise<{ data: unknown; error: unknown }>,
): Promise<Installation | null | undefined> {
  let row = agent.installation;
  if (!Object.hasOwn(agent, "installation")) {
    const result = await lookup();
    if (result.error) return undefined;
    row = result.data;
  }
  if (row === null) return null;
  if (!row || typeof row !== "object" || Array.isArray(row)) return undefined;
  const key = row as Partial<Installation>;
  if (!agent.id || key.agent_id !== agent.id ||
      typeof key.key_id !== "string" || !key.key_id ||
      typeof key.public_key_pem !== "string" || !key.public_key_pem ||
      typeof key.installation_platform !== "string" || !key.installation_platform) return undefined;
  return key as Installation;
}

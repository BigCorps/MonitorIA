export async function createClient() {
  const state = (globalThis as any).__avisosAuth;
  return {
    auth: { getUser: async () => state.user, mfa: { getAuthenticatorAssuranceLevel: async () => state.assurance } },
    rpc: async () => state.settings,
  };
}
export async function getCurrentOrganization(userId: string) {
  const state = (globalThis as any).__avisosAuth;
  state.lookups.push(userId);
  return state.organization;
}

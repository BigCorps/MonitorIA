export async function createClient() {
  const state = (globalThis as any).__avisosAuth;
  return {
    auth: { getUser: async () => state.user, mfa: { getAuthenticatorAssuranceLevel: async () => state.assurance } },
    rpc: async () => state.settings,
    from: (table: string) => {
      state.lookups.push(table);
      return { select: (columns: string) => {
        state.columns.push(columns);
        return { eq: (column: string, userId: string) => {
          state.filters.push([column, userId]);
          return { limit: async (limit: number) => { state.limits.push(limit); return state.memberships; } };
        } };
      } };
    },
  };
}

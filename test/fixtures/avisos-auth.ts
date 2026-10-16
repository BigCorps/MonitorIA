export async function createClient() {
  const state = (globalThis as any).__avisosAuth;
  return {
    auth: { getUser: async () => state.user, getClaims: async () => ({data:{claims:{session_id:"11111111-1111-4111-8111-111111111111"}},error:null}), mfa: { getAuthenticatorAssuranceLevel: async () => state.assurance } },
    rpc: async (name: string) => name === "aviso_select_organization" ? {data:state.activeOrganization??null,error:null} : state.settings,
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

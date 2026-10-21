/** Synthetic-only SDK substitute. No network implementation exists. */
export default class OpenAI {
  constructor(_options: unknown) {}
  responses = { parse: async (request: unknown, options: { signal?: AbortSignal }) => {
    options.signal?.throwIfAborted();
    const state = (globalThis as any).__followupProvider;
    state.requests.push(request);
    if (state.fail) throw new Error("synthetic_provider_unavailable");
    const output = Array.isArray(state.responses) ? state.responses.shift() : state.response;
    return { id: "synthetic-response", output_parsed: output,
      usage: { input_tokens: 80, output_tokens: 20, total_tokens: 100 } };
  } };
}
export function createAdminClient() { return {}; }
export async function resolveOrganizationAiTrack(_admin: unknown, organizationId: string) { return organizationId === "vip" ? "vip" : "standard"; }
export function configuredMonitoriaModel(track: string) { return track === "vip" ? "gpt-6-luna" : "gpt-5-nano"; }

// Shared API/UI contract: no database details or private question in this error.
export const SCOPED_SEARCH_UNAVAILABLE = "assistant_scoped_search_unavailable";
export const SCOPED_SEARCH_UNAVAILABLE_MESSAGE =
  "A pesquisa com esse assunto e esses filtros está temporariamente indisponível. Tente novamente mais tarde.";

export class AssistantScopedSearchUnavailableError extends Error {
  constructor() {
    super(SCOPED_SEARCH_UNAVAILABLE);
    this.name = "AssistantScopedSearchUnavailableError";
  }
}

export function scopedSearchFunctionMissing(error: { code?: string; message?: string }): boolean {
  if (error.code === "PGRST202") return true; // Missing/stale requested signature.
  // Undefined dependencies inside an installed function are operational errors,
  // not evidence that this requested capability is absent.
  return error.code === "42883" && /function (?:public\.)?assistant_hybrid_event_search_v3\s*\(/i.test(error.message ?? "");
}

import { SCOPED_SEARCH_UNAVAILABLE, SCOPED_SEARCH_UNAVAILABLE_MESSAGE } from "./search-compatibility-v3";
export function assistantErrorMessage(code: string): string {
  const messages: Record<string, string> = {
    [SCOPED_SEARCH_UNAVAILABLE]: SCOPED_SEARCH_UNAVAILABLE_MESSAGE,
    assistant_scope_invalid: "Não consegui relacionar a pergunta aos filtros atuais. Informe a câmera e o período desejados, mantendo os filtros necessários.",
    assistant_clarification_required: "Preciso de mais contexto. Informe o que deseja detalhar ou o nome da câmera.",
    assistant_context_unavailable: "Não consegui recuperar o contexto da conversa agora. Tente novamente em alguns instantes.",
    vip_pilot_unavailable: "Não foi possível acessar os dados do piloto desta organização. Atualize a página e confira se o período de exploração está ativo.",
    search_temporarily_unavailable: "Não consegui consultar as câmeras neste momento. Tente novamente em instantes.",
    assistant_query_failed: "Ocorreu uma dificuldade ao consultar os registros do piloto. Sua pergunta foi preservada; tente novamente.",
    rate_limit_unavailable: "A pesquisa está temporariamente indisponível. Tente novamente em instantes.",
    message_creation_failed: "Não consegui registrar a pergunta. Ela permanece no campo para tentar novamente.",
    invalid_request: "Não consegui interpretar o envio. Atualize a página e tente novamente.",
    thread_not_found: "Esta conversa não está disponível. Inicie uma nova pesquisa.",
    authentication_required: "Sua sessão expirou. Entre novamente para continuar.",
    assistant_access_not_entitled: "A Pesquisa IA não está disponível para esta conta neste momento.",
    assistant_allowance_exhausted: "As perguntas disponíveis foram utilizadas. Confira sua franquia antes de continuar.",
    too_many_requests: "Muitas perguntas em sequência. Aguarde um minuto e tente novamente.",
  };
  return messages[code] ?? "A pesquisa não foi concluída. Tente novamente em alguns instantes; sua pergunta foi preservada para reenviar.";
}

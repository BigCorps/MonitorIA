/** The MCP link is contextual guidance, never the fallback for a missing event.
 * Another client has the same authorized MonitorIA records and permissions.
 * Only explicit dissatisfaction or a request to use those records in another
 * AI app makes it relevant.
 */
export function assistantMaySuggestMcp(message: string): boolean {
  const normalized = message.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const dissatisfied = /\b(?:nao gostei|nao ajudou|nao era isso|nao e isso|resposta errada|resposta incorreta|resposta incompleta|(?:voce|sua resposta|minha pergunta) nao respondeu|resposta (?:esta |foi )?(?:errada|incorreta|incompleta)|insatisfeit[oa]|resposta nao serviu)\b/.test(normalized);
  const externalAi = /\b(?:chatgpt|claude|gemini|copilot|aplicativo de ia|app de ia|minha ia|outra ia|mcp)\b/.test(normalized);
  const requestConnection = /\b(?:conect|integr|usar|use|abrir|acess|envi|consult|vincul|mcp)\w*/.test(normalized);
  return dissatisfied || (externalAi && requestConnection);
}

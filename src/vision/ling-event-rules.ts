import { AnalyzedEventSchema, type AnalyzedEvent } from "../contracts/analyzed-event";

export const LING_EVENT_RULES = [
  "Regras obrigatórias para acontecimentos e categorias:",
  "observations contém SOMENTE ações/presenças efetivamente observadas. Nunca crie observações para negar ações: 'ninguém entrou', 'nenhum veículo' e 'nenhum objeto removido' não são acontecimentos; omita essas entradas.",
  "Uma pessoa sentada, parcialmente encoberta ou ainda visível no último quadro NÃO saiu. Use person_exited somente quando a saída estiver visivelmente confirmada; em dúvida use person_present e requiresReview.",
  "person_entered exige entrada de pessoa observável. Pessoa já presente não entrou; carro/moto não são pessoas. Veículo estacionado usa vehicle_present, nunca person_entered.",
  "Deslocamento de pessoa é person_present, não object_moved. object_moved exige um objeto identificável que mudou de posição. Objeto já existente não usa object_appeared.",
  "Não invente roupa ou ação escondida: cor da camiseta não é cor da calça. Se mãos/teclado não estiverem claramente visíveis, não afirme que a pessoa opera o terminal. Use unknown para atributos ocultos.",
  "Considere todos os veículos visíveis, incluindo moto e carro simultâneos. Não infira mudança de porta por ausência de movimento; use a entidade e a área configuradas e só confirme estados com evidência visual suficiente.",
  "Mantenha observações curtas, com tipo coerente com a descrição, tempo correto e sem duplicatas. Incertezas devem constar em requiresReview/reviewReasons.",
].join("\n");

/** Removes explicit non-events; never fabricates replacement observations. */
export function normalizeLingEvent(value: unknown): AnalyzedEvent {
  const event = AnalyzedEventSchema.parse(value);
  const negative = /^(?:não (?:há|houve|ocorreu|foi|foram|é possível|se observa|se observou)(?=\s|[.,;:!?]|$)|nenhuma?\b|sem (?:mudança|alteração|entrada|saída|movimento|veículo|pessoa|evidência)|ausência (?:de|da|do)\b)/iu;
  const observations = event.observations.filter((item) => !negative.test(item.description.trim()));
  const removed = observations.length !== event.observations.length;
  return AnalyzedEventSchema.parse({ ...event, observations,
    requiresReview: event.requiresReview || removed,
    reviewReasons: removed ? [...event.reviewReasons, "Observações de ausência foram removidas; revisar coerência da análise."] : event.reviewReasons,
  });
}

import { AnalyzedEventSchema, type AnalyzedEvent } from "../contracts/analyzed-event";
import type { EventFrame } from "./types";
import type { CameraProfile } from "../contracts/camera-profile";
import { childSafetyClassificationEnabled } from "./child-safety";

/** Age triage is not staff monitoring and cannot rely on an occluded silhouette. */
export function normalizeLingAgeScope(value: unknown, profile: CameraProfile): AnalyzedEvent {
  const event = AnalyzedEventSchema.parse(value);
  const enabled = childSafetyClassificationEnabled(profile);
  const excluded = new Set(profile.zones.filter((zone) => zone.personRoleHint === "staff" || zone.type === "ignore" || zone.type === "restricted").map((zone) => zone.id));
  const eligible = new Set(profile.zones.filter((zone) => !excluded.has(zone.id)).map((zone) => zone.id));
  const people = event.people.map((person) => {
    const inScope = enabled && person.role !== "staff" && !person.zoneIds.some((id) => excluded.has(id)) &&
      person.zoneIds.some((id) => eligible.has(id)) && person.appearance.visibility === "clear";
    return inScope ? person : { ...person, apparentAgeGroup: "unknown" as const, apparentAgeGroupConfidence: 0 };
  });
  const child = people.some((person) => person.apparentAgeGroup === "child" && person.apparentAgeGroupConfidence >= 0.6);
  const adult = people.some((person) => person.apparentAgeGroup === "adult" && person.apparentAgeGroupConfidence >= 0.6);
  const rejectedChild = event.people.some((person, index) => person.apparentAgeGroup === "child" && people[index].apparentAgeGroup === "unknown");
  const tags = event.tags.filter((tag) => tag !== "probable_child" && tag !== "adult_present");
  if (child) tags.push("probable_child");
  if (adult) tags.push("adult_present");
  // Descriptive prose must not keep a child claim rejected in structured data.
  const neutral = (text: string) => child && !rejectedChild ? text : text.replace(/\bcrianças\b/giu, "pessoas").replace(/\bcriança\b/giu, "pessoa");
  return AnalyzedEventSchema.parse({ ...event, people, tags,
    headline: neutral(event.headline), summary: neutral(event.summary),
    observations: event.observations.map((item) => ({ ...item, description: neutral(item.description) })),
    sessionSignals: event.sessionSignals.map((item) => ({ ...item, description: neutral(item.description) })),
    entityRelations: event.entityRelations.map((item) => ({ ...item, description: neutral(item.description) })),
    requiresReview: event.requiresReview || child || rejectedChild,
    reviewReasons: [...new Set([...event.reviewReasons.filter((reason) => child || reason !== "child_age_group_requires_human_review"), ...(child ? ["child_age_group_requires_human_review"] : []), ...(rejectedChild ? ["child_classification_outside_scope_or_uncertain"] : [])])],
  });
}

export const LING_EVENT_RULES = [
  "Regras obrigatórias para acontecimentos e categorias:",
  "Classificação etária: somente quando habilitada, para pessoas claramente visíveis em zonas de público. Funcionários e pessoas nas zonas de trabalho atrás do balcão ou zonas ignore usam apparentAgeGroup=unknown e confiança 0. Determine o lado do balcão pela geometria, nunca pela altura aparente.",
  "Pessoa sentada, corpo encoberto por balcão, sem escala corporal ou com aparência adolescente/ambígua usa unknown. child não significa menor de 18 anos. Não use criança no título, resumo, tags ou observações para pessoa excluída ou incerta.",
  "observations contém SOMENTE ações/presenças efetivamente observadas. Nunca crie observações para negar ações: 'ninguém entrou', 'nenhum veículo' e 'nenhum objeto removido' não são acontecimentos; omita essas entradas.",
  "Uma pessoa sentada, parcialmente encoberta ou ainda visível no último quadro NÃO saiu. Use person_exited somente quando a saída estiver visivelmente confirmada; em dúvida use person_present e requiresReview.",
  "person_entered exige entrada de pessoa observável. Pessoa já presente não entrou; carro/moto não são pessoas. Veículo estacionado usa vehicle_present, nunca person_entered.",
  "Deslocamento de pessoa é person_present, não object_moved. object_moved exige um objeto identificável que mudou de posição. Objeto já existente não usa object_appeared.",
  "Não invente roupa ou ação escondida: cor da camiseta não é cor da calça. Se mãos/teclado não estiverem claramente visíveis, não afirme que a pessoa opera o terminal. Use unknown para atributos ocultos.",
  "Considere todos os veículos visíveis, incluindo moto e carro simultâneos. Não infira mudança de porta por ausência de movimento; use a entidade e a área configuradas e só confirme estados com evidência visual suficiente.",
  "Um acesso ou piso não é uma barreira. Só diga que o portão ou porta fechou quando a própria barreira visível bloquear a passagem; pessoas, veículos, sombras e ausência de movimento não são fechamento.",
  "transitionVisible e persistenceVisible exigem no mínimo dois quadros distintos enviados nesta chamada; estado anterior do contexto não é quadro. Em um único quadro ambos são false, não descreva ação de abrir/fechar ou passagem de tempo.",
  "Para cada marcador, compare explicitamente os quadros inicial e final. Cite em frameLabels todos os quadros usados: start e end para transição, e ao menos dois com o mesmo estado final para persistência. Histórico recente nunca prova o estado anterior. Se o antes só veio do histórico, previousVisibleState=null e transitionVisible=false. Preserve open/closed como fotografia atual quando claramente visível, mesmo sem transição; não confunda fotografia com abertura/fechamento da loja.",
  "Mantenha observações curtas, com tipo coerente com a descrição, tempo correto e sem duplicatas. Incertezas devem constar em requiresReview/reviewReasons.",
].join("\n");

/** Removes explicit non-events; never fabricates replacement observations. */
export function normalizeLingEvent(value: unknown, frames?: EventFrame[], markerIds: readonly string[] = []): AnalyzedEvent {
  const event = AnalyzedEventSchema.parse(value);
  const negative = /^(?:não (?:há|houve|ocorreu|foi|foram|é possível|se observa|se observou)(?=\s|[.,;:!?]|$)|nenhuma?\b|sem (?:mudança|alteração|entrada|saída|movimento|veículo|pessoa|evidência)|ausência (?:de|da|do)\b)/iu;
  const observations = event.observations.filter((item) => !negative.test(item.description.trim()));
  const removed = observations.length !== event.observations.length;
  const distinctFrames = frames ? Math.min(new Set(frames.map((frame) => frame.capturedAt)).size, new Set(frames.map((frame) => frame.imageUrl)).size) : 2;
  const sentLabels = frames ? new Set(frames.map((frame) => frame.label)) : null;
  const temporalClaim = /\b(?:fecha(?:mento|ndo|ram|r|u)?|fechou|abre|abriu|abrindo|abrir|reabre|reabriu|reabrindo)\b/iu;
  const barrier = /\b(?:port[aã]o|porta|cortina|barreira|abertura|acesso)\b/iu;
  const unsupportedNarrative = [event.headline, event.summary, ...observations.map((item) => item.description)]
    .some((text) => temporalClaim.test(text) && barrier.test(text));
  const hasTemporalLabels = (state: AnalyzedEvent["stateObservations"][number]) => {
    if (!frames || !sentLabels) return true;
    const cited = frames.filter((frame) => state.frameLabels.includes(frame.label));
    return new Set(cited.map((frame) => frame.capturedAt)).size >= 2 && new Set(cited.map((frame) => frame.imageUrl)).size >= 2;
  };
  const narrativeGuard = unsupportedNarrative && (distinctFrames < 2 || event.stateObservations.some((state) => markerIds.includes(state.entityId) && !hasTemporalLabels(state)));
  const inferredPrevious = (state: AnalyzedEvent["stateObservations"][number]) => state.limitations.some((text) =>
    /(?:estado anterior|previous state|transition|transição|mudança).*(?:contexto|hist[oó]rico|recent|inferid|inferred|not.*observ|não.*observ)/iu.test(text) ||
    /(?:contexto|hist[oó]rico|recent).*(?:estado anterior|previous state|transição|transition)/iu.test(text));
  const unsupported = (state: AnalyzedEvent["stateObservations"][number]) =>
    ((state.transitionVisible || state.persistenceVisible || state.observedState === "opening" || state.observedState === "closing") && !hasTemporalLabels(state)) ||
    ((state.transitionVisible || state.previousVisibleState !== null) && inferredPrevious(state)) ||
    (narrativeGuard && markerIds.includes(state.entityId));
  const invalidTransition = narrativeGuard || event.stateObservations.some(unsupported);
  const stateObservations = invalidTransition ? event.stateObservations.map((state) => !unsupported(state) ? state : ({ ...state,
    observedState: state.visibility === "clear" && ["open", "closed", "partially_open"].includes(state.observedState) ? state.observedState : "unknown" as const,
    previousVisibleState: null, transitionVisible: false,
    persistenceVisible: state.persistenceVisible && hasTemporalLabels(state),
    description: state.visibility === "clear" && ["open", "closed", "partially_open"].includes(state.observedState)
      ? `Fotografia visual atual: ${state.observedState}. Transição não confirmada.` : "Estado não confirmado: evidência temporal insuficiente.",
    frameLabels: state.frameLabels.filter((label) => !sentLabels || sentLabels.has(label)).length
      ? state.frameLabels.filter((label) => !sentLabels || sentLabels.has(label)) : frames?.[0] ? [frames[0].label] : state.frameLabels,
    limitations: [...state.limitations, "Transição não confirmada pelas imagens citadas."].slice(-5),
  })) : event.stateObservations;
  // Avoid publishing the unsupported change as a factual headline or scene observation.
  const safeObservations = invalidTransition ? observations.filter((item) => !(item.type === "scene_change" && temporalClaim.test(item.description))) : observations;
  return AnalyzedEventSchema.parse({ ...event, stateObservations, observations: safeObservations,
    sessionSignals: invalidTransition ? event.sessionSignals.filter((signal) => !["opening_step", "closing_step"].includes(signal.type)) : event.sessionSignals,
    entityRelations: invalidTransition ? event.entityRelations.filter((relation) => !(["opens", "closes"].includes(relation.relationType) && barrier.test(relation.description))) : event.entityRelations,
    headline: invalidTransition && temporalClaim.test(event.headline) ? "Estado da abertura precisa de revisão" : event.headline,
    summary: invalidTransition && temporalClaim.test(event.summary) ? "Não foi possível confirmar mudança na abertura com a imagem analisada." : event.summary,
    requiresReview: event.requiresReview || removed || invalidTransition,
    reviewReasons: [...new Set([...event.reviewReasons, ...(removed ? ["Observações de ausência foram removidas; revisar coerência da análise."] : []), ...(invalidTransition ? ["single_frame_transition_unconfirmed"] : [])])],
  });
}

export const EVENT_TYPE_LABELS: Record<string, string> = {
  person_entered: "Pessoa entrou",
  person_exited: "Pessoa saiu",
  person_present: "Pessoa presente",
  vehicle_entered: "Veículo entrou",
  vehicle_exited: "Veículo saiu",
  vehicle_stopped: "Veículo parou",
  vehicle_present: "Veículo presente",
  object_appeared: "Objeto apareceu",
  object_removed: "Objeto removido",
  object_moved: "Objeto movido",
  zone_intrusion: "Entrada em zona",
  unusual_activity: "Atividade incomum",
  scene_change: "Mudança de cena",
  no_relevant_change: "Sem mudança relevante",
  other: "Outros acontecimentos",
  event: "Acontecimento",
  delivery_arrived: "Entrega chegou",
  delivery_completed: "Entrega concluída",
  service_started: "Atendimento iniciado",
  service_continued: "Atendimento em andamento",
  service_completed: "Atendimento concluído",
  opening_activity: "Atividade de abertura",
  closing_activity: "Atividade de fechamento",
  object_left: "Objeto deixado",
  person_detected: "Pessoa detectada",
  vehicle_detected: "Veículo detectado",
};

export const EVENT_TYPE_OPTIONS = Object.entries(
  EVENT_TYPE_LABELS,
).map(([value, label]) => ({ value, label }));

export const REVIEW_LABELS: Record<string, string> = {
  all: "Todos",
  required: "Exige revisão",
  reviewed: "Já revisado",
  not_required: "Não necessária",
  pending: "Pendente",
  confirmed: "Confirmado",
  rejected: "Rejeitado",
  useful: "Útil",
  irrelevant: "Irrelevante",
  incorrect: "Classificação incorreta",
};

/**
 * Os códigos e nomes legados chegam como snake_case, PascalCase ou inglês
 * ("Other", "Object Moved"). Nunca expor esses códigos técnicos ao cliente.
 * Traduções são só de apresentação; não alteram eventos nem classificações.
 */
export function eventTypeLabel(value: string) {
  const key = String(value ?? "").trim()
    .replace(/([a-z\\d])([A-Z])/g, "$1_$2")
    .replace(/[\\s-]+/g, "_")
    .toLowerCase();
  return EVENT_TYPE_LABELS[key] ?? "Acontecimento não classificado";
}

export function reviewLabel(value: string | null) {
  if (!value) return "Sem avaliação";
  return REVIEW_LABELS[value] ?? value.replaceAll("_", " ");
}


export const PERSON_ROLE_LABELS: Record<string, string> = {
  staff: "Funcionário",
  customer: "Cliente",
  delivery_person: "Entregador",
  visitor: "Visitante",
  unknown: "Papel não determinado",
};

export function personRoleLabel(value: string) {
  return PERSON_ROLE_LABELS[value] ?? value.replaceAll("_", " ");
}

import { z } from "zod";
import { AssistantPlanV2Schema, type AssistantDirectoryV2, type AssistantHistoryItemV2, type AssistantPlanV2 } from "./v2-contracts";

export class AssistantClarificationError extends Error {
  constructor(public readonly userMessage = "Preciso de mais contexto. Informe a câmera ou a pergunta que você quer detalhar.") {
    super("assistant_clarification_required");
  }
}
export const ConversationWindowSchema = z.object({ fromIso: z.string().datetime(), toIso: z.string().datetime() }).strict()
  .refine(value => Date.parse(value.fromIso) < Date.parse(value.toIso));
export type ConversationWindow = z.infer<typeof ConversationWindowSchema>;
const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[?!.,]/g, "").replace(/\s+/g, " ").trim();
export function detailFollowup(value: string) {
  return /^(?:detalh(?:e|ar)(?: mais)?(?: (?:a |sua |a sua )?resposta)?|explique(?: melhor| mais)?(?: (?:a |sua |a sua )?resposta)?|por ?que|mais detalhes|me conte mais|me diga mais|aprofunde(?: a resposta)?|elabore(?: mais)?(?: a resposta)?)(?: por favor)?$/.test(normalize(value));
}
export function ambiguousFollowup(value: string) {
  return /\b(resposta anterior|sua resposta|explique melhor|detalhe mais|nessa camera|naquela camera)\b/.test(normalize(value));
}
export function previousAssistantContext(history: AssistantHistoryItemV2[]) {
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role !== "assistant") continue;
    const parsed = AssistantPlanV2Schema.safeParse(history[index].plan);
    if (parsed.success) return { plan: parsed.data, window: ConversationWindowSchema.safeParse(history[index].window), cameraIds: history[index].cameraIds ?? [], exact: history[index].windowExact === true };
  }
  return null;
}
export function conversationalPlan(input: {
  message: string; history: AssistantHistoryItemV2[]; directory: AssistantDirectoryV2;
  selectedCameraId: string | null; selectedSiteId: string | null;
}): AssistantPlanV2 | null {
  const n = normalize(input.message);
  const detail = detailFollowup(input.message);
  const cameraQuestion = /^(?:e )?(?:na|no|nessa|naquela|essa|aquela) (?:camera\b.*|entrada$)/.test(n);
  const chartOnly = /^(?:(?:pode )?(?:gere|gerar|mostre|mostrar|faca|fazer|quero|crie|criar) )?(?:(?:um|o) )?(?:grafico|visualizacao)(?: (?:de|em))?(?: (?:linhas?|barras?|colunas?))?(?: (?:da|do|dos|das) (?:resposta|resultado|periodo|dados)(?: anterior)?)?$/.test(n);
  if (!detail && !cameraQuestion && !chartOnly) return null;
  const prior = previousAssistantContext(input.history);
  // A new thread can request "gerar gráfico" directly: use the current period
  // rather than demanding an unrelated previous question.
  if (!prior && chartOnly) return null;
  if (!prior) throw new AssistantClarificationError("Faça uma pesquisa primeiro para que eu possa detalhar a resposta ou retomar a câmera.");
  if (chartOnly) {
    const previous = prior.plan;
    const summaries = previous.operations
      .filter(op => op.kind === "period_summary" || op.kind === "compare_periods")
      .map(op => ({ ...op, metric: "events" as const,
        aggregation: op.kind === "compare_periods" ? "compare" as const : "summary" as const,
        afterConfirmedClosing: null }));
    // An earlier people-only summary has no hourly histogram. The chart must
    // execute a fresh event summary rather than reuse the previous answer type.
    const base = previous.operations[0];
    const operations = summaries.length ? summaries : [{
      ...base, id: "chart_summary", kind: "period_summary" as const,
      aggregation: "summary" as const, metric: "events" as const,
      subject: null, query: null, zoneId: null, visualEntityId: null,
      processId: null, fromCameraId: null, toCameraId: null,
      eventTypes: [], apparentAgeGroup: null, afterConfirmedClosing: null,
    }];
    const comparison = operations.some(op => op.kind === "compare_periods");
    const notes = [...previous.plannerNotes.filter(note => !note.startsWith("conversation:")),
      "structured_context_reused", "conversation:chart",
      ...(!summaries.length && previous.operations.some(op => op.afterConfirmedClosing === true)
        ? ["chart:general_activity"] : [])];
    return AssistantPlanV2Schema.parse({
      ...previous,
      legacyPlan: {
        ...previous.legacyPlan,
        intent: comparison ? "compare_periods" : "period_summary",
        wantsChart: true,
        chartType: /\blinhas?\b/.test(n) ? "line" : "bar",
        chartMetric: "events_by_hour",
      },
      operations,
      plannerNotes: [...new Set(notes)].slice(0, 8),
    });
  }
  let target: string | null = null;
  if (cameraQuestion) {
    const named = input.directory.cameras.filter(camera => {
      const name = normalize(camera.name);
      return name.length > 1 && [ `e na camera ${name}`, `na camera ${name}`, `e naquela camera ${name}`, `naquela camera ${name}`, `e nessa camera ${name}`, `nessa camera ${name}`, `e na ${name}`, `na ${name}` ].includes(n);
    });
    if (named.length > 1) throw new AssistantClarificationError("Há mais de uma câmera com esse nome. Selecione a câmera desejada nos filtros.");
    if (named.length === 1) target = named[0].id;
    else if (/^(?:e )?(?:nessa|naquela|essa|aquela) camera$/.test(n)) {
      const ids = [...new Set([input.selectedCameraId, prior.plan.legacyPlan.cameraId,
        ...prior.plan.operations.map(op => op.cameraId), ...prior.cameraIds].filter((id): id is string => Boolean(id)))];
      if (ids.length !== 1) throw new AssistantClarificationError("Qual câmera você quer consultar? Informe o nome ou selecione uma câmera nos filtros.");
      target = ids[0];
    } else throw new AssistantClarificationError("Não identifiquei essa câmera. Informe o nome cadastrado ou selecione uma câmera nos filtros.");
    const camera = input.directory.cameras.find(item => item.id === target);
    if (!camera || (input.selectedCameraId && input.selectedCameraId !== target)
      || ((input.selectedSiteId ?? prior.plan.legacyPlan.siteId) && camera.siteId !== (input.selectedSiteId ?? prior.plan.legacyPlan.siteId))) {
      throw new AssistantClarificationError("A câmera não é compatível com o local ou filtro atual. Confira os filtros antes de continuar.");
    }
  }
  if (target && prior.plan.operations.some(op => op.kind === "cross_camera_sequence")) throw new AssistantClarificationError("Para mudar uma sequência entre câmeras, faça uma nova pesquisa informando as câmeras desejadas.");
  const operations = prior.plan.operations.map(op => ({ ...op, ...(target ? { cameraId: target } : {}) }));
  // Add evidence retrieval without replacing exact aggregates or structured filters.
  if (detail && operations.length < 6 && !operations.some(op => op.kind === "search_events")) {
    const summary = operations.find(op => op.kind === "period_summary" && op.metric === "events");
    if (summary) operations.push({ ...summary, id: "detail_evidence", kind: "search_events", aggregation: "list" });
  }
  const notes = [...prior.plan.plannerNotes.filter(note => !note.startsWith("conversation:") && note !== "period:available"),
    "structured_context_reused", detail ? "conversation:detail" : "conversation:camera"].filter((note, index, all) => all.indexOf(note) === index);
  if (notes.length > 8) throw new AssistantClarificationError("Não consegui manter todas as condições desse complemento. Reformule a pesquisa com os mesmos filtros.");
  return AssistantPlanV2Schema.parse({ ...prior.plan,
    legacyPlan: { ...prior.plan.legacyPlan, ...(target ? { cameraId: target } : {}) }, operations,
    plannerNotes: notes,
  });
}
export function resolveConversationWindow(input: {
  message: string; plan: AssistantPlanV2; history: AssistantHistoryItemV2[]; now: Date; selectedPeriod: boolean;
}): ConversationWindow | null {
  const reuse = input.plan.plannerNotes.some(note => note.startsWith("conversation:"))
    || (input.plan.plannerNotes.includes("structured_context_reused") && !/\b(ontem|anteontem|semana|mes|dias)\b/.test(normalize(input.message)));
  const minutes = normalize(input.message).match(/\bultimos? (\d{1,3}) minutos?\b/);
  const previous = reuse ? previousAssistantContext(input.history) : null;
  if (minutes) {
    const value = Number(minutes[1]);
    if (value < 1 || value > 180) throw new AssistantClarificationError("Informe um intervalo entre 1 e 180 minutos, ou use os filtros de período.");
    if (reuse && (!previous?.exact || !previous.window.success)) throw new AssistantClarificationError("Repita a pesquisa com o período desejado para obter um intervalo preciso.");
    const end = previous?.window.success ? Date.parse(previous.window.data.toIso) : input.now.getTime();
    const from = end - value * 60000;
    if (previous?.window.success && from < Date.parse(previous.window.data.fromIso)) throw new AssistantClarificationError("Esse intervalo amplia a pesquisa anterior. Faça uma nova pesquisa com o período desejado.");
    return { fromIso: new Date(from).toISOString(), toIso: new Date(end).toISOString() };
  }
  if (reuse) {
    if (previous?.exact) {
      if (!previous.window.success) throw new AssistantClarificationError("O intervalo anterior não está disponível. Repita a pesquisa com o período desejado.");
      return previous.window.data;
    }
    if (!previous?.plan.legacyPlan.fromDate || !previous.plan.legacyPlan.toDate) throw new AssistantClarificationError("A conversa anterior não tem um intervalo preciso salvo. Repita a pesquisa com o período desejado.");
  }
  return null;
}

export function safeMetaFollowup(value: string) {
  const redacted = value.replace(/(?:https?:|rtsp:)\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:sk-|sb_secret_)[\w-]+/gi, "");
  const allowed = new Set("pode poderia voce me por favor elaborar elabore detalhar detalhe explique explicar melhor mais menos com detalhes sua a o da do de na nessa resposta anterior explicacao resumo porque por que como entendi nao isso entendo clareza simples claramente novamente aprofundar aprofunde entender quero gostaria entenderia".split(" "));
  return normalize(redacted).split(" ").every(word => allowed.has(word));
}

import { conversationalPlan, ambiguousFollowup, previousAssistantContext, AssistantClarificationError } from "./followup-v3";
import {
  answerDeterministically,
  planDeterministically,
} from "./deterministic";
import {
  AssistantAnswerSchema,
  AssistantPlanSchema,
  type AssistantAnswer,
  type AssistantPlan,
} from "./contracts";
import {
  AssistantPlanV2Schema,
  type AssistantDirectoryV2,
  type AssistantHistoryItemV2,
  type AssistantOperation,
  type AssistantPlanV2,
} from "./v2-contracts";

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[“”"'`´]/g, " ")
    .replace(/[^a-z0-9:@/._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function names(value: { name: string; aliases?: string[] }) {
  return [value.name, ...(value.aliases ?? [])]
    .map(normalize)
    .filter((item) => item.length >= 2);
}

function bestNamedMatch<T extends { name: string; aliases?: string[] }>(
  normalized: string,
  items: T[],
) {
  const matches = items
    .map((item) => ({
      item,
      score: Math.max(
        0,
        ...names(item).map((name) =>
          normalized.includes(name)
            ? 1
            : name
                .split(" ")
                .filter((token) => token.length >= 3)
                .filter((token) => normalized.includes(token)).length /
              Math.max(1, name.split(" ").filter((token) => token.length >= 3).length),
        ),
      ),
    }))
    .filter((candidate) => candidate.score >= 0.67)
    .sort((a, b) => b.score - a.score);
  if (!matches.length) return { item: null as T | null, ambiguous: false };
  const ambiguous = Boolean(matches[1] && Math.abs(matches[0].score - matches[1].score) < 0.08);
  return { item: ambiguous ? null : matches[0].item, ambiguous };
}

function explicitNamedZoneMatch<T extends { name: string; aliases?: string[] }>(
  normalized: string,
  items: T[],
) {
  // Age-group words can also be zone names (e.g. "Crianças").
  // Only restrict an age query to a zone when the user names it as a zone.
  const query = ` ${normalized} `;
  const prefixes = ["zona", "area", "regiao", "setor"];
  const articles = ["", "da ", "de ", "do ", "das ", "dos "];
  const explicitlyMentioned = items.filter((item) =>
    names(item).some((name) =>
      (prefixes.some(prefix => name.startsWith(`${prefix} `)) && query.includes(` ${name} `)) || prefixes.some((prefix) =>
        articles.some((article) =>
          query.includes(` ${prefix} ${article}${name} `),
        ),
      ),
    ),
  );
  return bestNamedMatch(normalized, explicitlyMentioned);
}

function cameraMentions(normalized: string, directory: AssistantDirectoryV2) {
  return directory.cameras
    .map((camera) => ({ camera, index: normalized.indexOf(normalize(camera.name)) }))
    .filter((item) => item.index >= 0)
    .sort((a, b) => a.index - b.index);
}

function operation(
  id: string,
  kind: AssistantOperation["kind"],
  aggregation: AssistantOperation["aggregation"],
  metric: AssistantOperation["metric"],
  legacy: AssistantPlan,
  patch: Partial<AssistantOperation> = {},
): AssistantOperation {
  return {
    id,
    kind,
    aggregation,
    metric,
    subject: null,
    query: kind === "search_events" ? legacy.query : null,
    fromDate: legacy.fromDate,
    toDate: legacy.toDate,
    cameraId: legacy.cameraId,
    siteId: legacy.siteId,
    fromCameraId: null,
    toCameraId: null,
    zoneId: null,
    visualEntityId: null,
    processId: null,
    eventTypes: [],
    apparentAgeGroup: null,
    afterConfirmedClosing: null,
    ...patch,
  };
}

// Preserve explicit lexical subjects outside the controlled embedding vocabulary.
// Keep attributes/quoted phrases; never replace an unknown subject with an unfiltered list.
function explicitLexicalSubject(message: string, directory: AssistantDirectoryV2) {
  const match = message.trim().replace(/\?$/, "").match(/^(?:encontre|encontrar|busque|procure|pesquise|mostre|liste)\s+(?:(?:os?\s+)?(?:eventos?|acontecimentos?|crianças?|criancas?|adultos?|pessoas?)\s+(com|sobre|contendo|sem)\s+)?(.+)$/i);
  if (!match || /[?,;]|\b(?:e depois|e quais|quantos|quantas|resumo|compare)\b/i.test(match[2].replace(/"[^"]*"/g, ""))) return null;
  let subject = match[2].trim();
  subject = subject.replace(/\s+(?:hoje|ontem|anteontem|na semana passada|nos [uú]ltimos? \d+ dias?)$/i, "");
  // Strip only explicit, known directory scopes; their filters remain in legacy.
  for (const item of [...directory.cameras, ...directory.sites]) {
    const escaped = item.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    subject = subject.replace(new RegExp(`\\s+(?:na|no|da|do)\\s+(?:c[aâ]mera|local|loja)\\s+${escaped}$`, "i"), "");
  }
  if (/\b(?:sa[uú]de|movimento|c[aâ]meras?|problemas|offline|hor[aá]rios?)\b/i.test(subject.replace(/"[^"]*"/g, ""))) return null;
  if (!subject || /^(?:os?\s+)?(?:eventos?|acontecimentos?|tudo|todos|so|apenas)\b/i.test(subject)) return null;
  if (subject.length > 240) throw new Error("assistant_scope_invalid");
  if (match[1]?.toLocaleLowerCase("pt-BR") !== "sem") return subject;
  // Only single terms or explicitly quoted phrases have unambiguous websearch exclusion.
  if (/\s/.test(subject) && !/^"[^"]+"$/.test(subject)) throw new Error("assistant_scope_invalid");
  return `-${subject}`;
}

function metricFromText(n: string): AssistantOperation["metric"] {
  if (/\bpessoas?\b/.test(n)) return "people";
  if (/\b(clientes?|atendimentos?|visitas?)\b/.test(n)) return "customers";
  if (/\b(funcionarios?|funcionarios|equipe|staff)\b/.test(n)) return "staff";
  if (/\b(entregas?|pacotes?|entregadores?)\b/.test(n)) return "deliveries";
  if (/\b(veiculos?|carros?|motos?|caminhoes?)\b/.test(n)) return "vehicles";
  if (/\b(objetos?|itens?|caixas?|pacotes?)\b/.test(n)) return "objects";
  return "events";
}

function legacyKind(intent: AssistantPlan["intent"]): AssistantOperation["kind"] {
  switch (intent) {
    case "search_events": return "search_events";
    case "compare_periods": return "compare_periods";
    case "routine_deviation": return "routine_deviation";
    case "operating_hours": return "operating_hours";
    case "camera_health": return "camera_health_current";
    case "cross_camera_sequence": return "cross_camera_sequence";
    case "visual_state":
    case "object_history":
    case "equipment_history": return "visual_state";
    case "interaction_sessions":
    case "interaction_summary": return "interactions";
    case "continuity_summary": return "continuity_people";
    case "vehicle_continuity": return "continuity_vehicles";
    case "staff_activity": return "staff_activity";
    case "queue_analysis": return "queue_analysis";
    default: return "period_summary";
  }
}

function aggregationFromText(n: string): AssistantOperation["aggregation"] {
  if (/\b(compare|comparar|comparacao|versus|vs\.?|em relacao)\b/.test(n)) return "compare";
  if (/\bqual\b.*\b(mais|maior|menor)\b/.test(n)) return "rank";
  if (/\b(pico|horario mais|hora mais)\b/.test(n)) return "peak";
  if (/\b(media|média|medio|médio)\b/.test(n)) return "average";
  if (/\bquantos?|quantas?|total\b/.test(n)) return "count";
  if (/\b(mostre|liste|listar|quais)\b/.test(n)) return "list";
  if (/\b(houve|teve|existiu|aconteceu)\b/.test(n)) return "exists";
  return "summary";
}

function explicitHistorical(n: string, currentDate: string, plan: AssistantPlan) {
  if (/\b(ontem|anteontem|semana passada|mes passado|últimos|ultimos|dias atras|atrás)\b/.test(n)) return true;
  if (/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/.test(n)) return true;
  if (/\b20\d{2}-\d{2}-\d{2}\b/.test(n)) return plan.fromDate !== currentDate || plan.toDate !== currentDate;
  return Boolean(plan.toDate && plan.toDate < currentDate);
}

function uniqueOperations(ops: AssistantOperation[]) {
  const seen = new Set<string>();
  return ops.filter((op) => {
    const key = [
      op.kind,
      op.aggregation,
      op.metric,
      op.cameraId,
      op.siteId,
      op.zoneId,
      op.apparentAgeGroup,
      op.visualEntityId,
      op.processId,
      op.fromCameraId,
      op.toCameraId,
      op.query,
      op.fromDate,
      op.toDate,
    ].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 6).map((op, index) => ({ ...op, id: `op${index + 1}` }));
}

function originalClauses(message: string) {
  const clauses: string[] = [];let start=0,inQuote=false;
  for(let i=0;i<message.length;i++) {
    if(message[i]==='"'){inQuote=!inQuote;continue;}
    if(inQuote)continue;
    const connector=message.slice(i).match(/^\s+e\s+(?:depois\s+)?(?=(?:houve|quais|quantas?|quantos?|mostre|teve|encontre|busque|procure|pesquise)\b)/i);
    if(/[,;?]/.test(message[i])||connector){
      const clause=message.slice(start,i).trim();if(clause)clauses.push(clause);
      if(connector)i+=connector[0].length-1;
      start=i+1;
    }
  }
  if(inQuote)throw new Error("assistant_scope_invalid");
  const last=message.slice(start).trim();if(last)clauses.push(last);
  return clauses;
}

function priorStructuredPlan(history: AssistantHistoryItemV2[]) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const parsed = AssistantPlanV2Schema.safeParse(history[i]?.plan);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function planDeterministicallyV2(input: {
  message: string;
  currentDate: string;
  timezone: string;
  selectedFrom: string | null;
  selectedTo: string | null;
  selectedCameraId: string | null;
  selectedSiteId: string | null;
  directory: AssistantDirectoryV2;
  history: AssistantHistoryItemV2[];
}) {
  const conversation = conversationalPlan(input);
  if (conversation) return { plan: conversation, confidence: 0.99, understood: true, reason: "conversation_context" };
  if (ambiguousFollowup(input.message)) {
    const prior = previousAssistantContext(input.history);
    if (!prior) throw new AssistantClarificationError("Faça uma pesquisa primeiro para que eu possa explicar a resposta anterior.");
    const notes = [...prior.plan.plannerNotes.filter(note => !note.startsWith("conversation:")), "conversation:ambiguous"];
    if (notes.length > 8) throw new AssistantClarificationError();
    return { plan: AssistantPlanV2Schema.parse({ ...prior.plan,
      plannerNotes: notes }),
      understood: false, confidence: 0.3, reason: "conversation_ambiguous" };
  }
  const structuralMessage = input.message.replace(/"[^"]*"/g, "");
  const base = planDeterministically({
    ...input, message: structuralMessage,
    directory: { sites: input.directory.sites, cameras: input.directory.cameras },
    history: input.history.map(({ role, content }) => ({ role, content })),
  });
  const n = normalize(structuralMessage);
  const asksAfterClosing = /\b(depois|apos)\b.*\b(fechamento|fechar|expediente)\b/.test(n);
  let legacy = base.plan;
  const lexicalSubject = explicitLexicalSubject(input.message, input.directory);
  if (lexicalSubject) {
    legacy = AssistantPlanSchema.parse({ ...legacy, intent: "search_events", query: lexicalSubject });
  }
  const notes: string[] = [];
  const ops: AssistantOperation[] = [];

  const entity = bestNamedMatch(n, input.directory.visualEntities);
  // "Após o fechamento" describes a time constraint, not a named closing procedure.
  // A generic process called "Fechamento" must not silently restrict this query.
  const process = asksAfterClosing ? { item: null, ambiguous: false }
    : bestNamedMatch(n, input.directory.processes);
  const ageIntentText = normalize(input.message.replace(/"[^"]*"/g, ""));
  const apparentAgeGroup: AssistantOperation["apparentAgeGroup"] =
    /\b(criancas?|crianca|bebes?|bebe|infantil|infancia)\b/.test(ageIntentText)
      ? "child"
      : /\badultos?\b/.test(ageIntentText)
        ? "adult"
        : null;
  const zone = apparentAgeGroup
    ? explicitNamedZoneMatch(n, input.directory.zones)
    : bestNamedMatch(n, input.directory.zones);
  const mentionsAdolescent = /\badolescentes?\b/.test(ageIntentText);
  const availablePeriod =
    /\b(todos os dias existentes|todos os registros existentes|todo o periodo disponivel|periodo completo|desde o primeiro registro|desde que (?:instalei|instalamos|ativei|conectei) (?:o |a )?(?:agent|agente|cameras?)|desde a instalacao (?:do |das? )?(?:agent|agente|cameras?)|desde que o agente esta funcionando)\b/.test(
      n,
    );

  if (availablePeriod) {
    notes.push("period:available");
  }

  if (zone.item) {
    legacy = AssistantPlanSchema.parse({
      ...legacy,
      cameraId: legacy.cameraId ?? zone.item.cameraId,
      siteId: legacy.siteId ?? zone.item.siteId,
    });
    notes.push(`zone:${zone.item.name}`);
  }
  if (entity.item) {
    legacy = AssistantPlanSchema.parse({
      ...legacy,
      cameraId: legacy.cameraId ?? entity.item.cameraId,
      siteId: legacy.siteId ?? entity.item.siteId,
      intent: "visual_state",
    });
    ops.push(operation("entity", "visual_state", aggregationFromText(n), "objects", legacy, {
      visualEntityId: entity.item.id,
      subject: entity.item.name,
    }));
    notes.push(`visual_entity:${entity.item.name}`);
  }
  if (process.item || /\b(processo|procedimento|etapa|fluxo)\b/.test(n)) {
    const item = process.item;
    const processLegacy = AssistantPlanSchema.parse({
      ...legacy,
      cameraId: legacy.cameraId ?? item?.cameraId ?? null,
      siteId: legacy.siteId ?? item?.siteId ?? null,
    });
    ops.push(operation("process", "process_summary", aggregationFromText(n), "processes", processLegacy, {
      processId: item?.id ?? null,
      subject: item?.name ?? null,
    }));
  }

  if (/\b(o que merece.*atencao|merece minha atencao|atencao agora|alertas?|incidentes?|problemas importantes|o que e importante|prioridade)\b/.test(n)) {
    ops.push(operation("attention", "attention_summary", "summary", "attention", legacy));
  }

  if (/\b(camer\w*|imagem)\b.*\b(offline|escura|luminos|desfoc|embacad|obstru|movid|enquadr|congelad|saude|problemas?|falhas?|desconectad\w*|instabilidade)\b|\b(offline|baixa luminosidade|desfocada|obstruida)\b/.test(n)) {
    // A pergunta "quais câmeras tiveram problemas?" consulta incidentes no período,
    // não o estado ao vivo; "estão com problemas?" continua sendo estado atual.
    const pastIssue = /\b(tiveram|apresentaram|ficaram|estiveram|deram)\b/.test(n)
      && /\b(problemas?|falhas?|offline|desconectad\w*)\b/.test(n);
    const history = pastIssue || explicitHistorical(n, input.currentDate, legacy);
    ops.push(operation("health", history ? "camera_health_history" : "camera_health_current", aggregationFromText(n), "camera_health", legacy));
  }

  if (/\b(passagem|trajeto|sequencia|percurso|entre cameras|entre camera)\b/.test(n)) {
    const mentions = cameraMentions(n, input.directory);
    const fromTo = /\b(de|da|do)\b.+\bpara\b/.test(n) && mentions.length >= 2;
    ops.push(operation("journey", "cross_camera_sequence", aggregationFromText(n), metricFromText(n), legacy, {
      fromCameraId: fromTo ? mentions[0].camera.id : null,
      toCameraId: fromTo ? mentions[1].camera.id : null,
      siteId: legacy.siteId ?? mentions[0]?.camera.siteId ?? null,
    }));
  }

  if (asksAfterClosing) {
    // An event tagged after confirmed closing is not the same as a deviation.
    ops.push(operation("after_closing_activity", "search_events", "exists", "events", legacy, {
      query: "", afterConfirmedClosing: true, subject: "Movimento após o fechamento",
    }));
    ops.push(operation("closing_context", "operating_hours", "summary", "none", legacy));
  }
  // After-closing activity is answered by the exact structured search, not by
  // routine_deviation. The latter cannot accept afterConfirmedClosing and used
  // to make the entire natural-language question fail scope validation.
  if (/\b(fora do padrao|fora do normal|desvio|anomali|mais tarde|mais cedo)\b/.test(n)) {
    ops.push(operation("routine", "routine_deviation", aggregationFromText(n), "routine", legacy));
  }

  if (/\b(abriu|abertura|fechou|fechamento|horario de funcionamento|horário de funcionamento)\b/.test(n) && !/\bdepois|apos|após\b/.test(n)) {
    ops.push(operation("hours", "operating_hours", aggregationFromText(n), "none", legacy));
  }

  if (/\b(fila|espera|aguardando)\b/.test(n)) {
    ops.push(operation("queue", "queue_analysis", aggregationFromText(n), "customers", legacy));
  }

  if (/\b(atendimentos?|visitas?|entregas?)\b/.test(n) && /\b(duracao|duração|durou|sessoes|sessões|lista|mostre|quantos?)\b/.test(n)) {
    ops.push(operation("interactions", "interactions", aggregationFromText(n), metricFromText(n), legacy));
  }

  if (/\b(pessoas?|clientes?)\b.*\b(distint|unicos|únicos|mesma visita)\b/.test(n)) {
    ops.push(operation("people", "continuity_people", aggregationFromText(n), "customers", legacy));
  }
  if (/\b(veiculos?|carros?|motos?)\b.*\b(distint|unicos|únicos|voltou|retornou|permaneceu)\b/.test(n)) {
    ops.push(operation("vehicles", "continuity_vehicles", aggregationFromText(n), "vehicles", legacy));
  }
  if (/\b(funcionarios?|funcionários|equipe|staff)\b.*\b(atividade|padrao|padrão|rotina|presenca|presença)\b/.test(n)) {
    ops.push(operation("staff", "staff_activity", aggregationFromText(n), "staff", legacy));
  }

  if (apparentAgeGroup) {
    legacy = AssistantPlanSchema.parse({
      ...legacy,
      intent: "search_events",
      query: lexicalSubject && /^(?:encontre|encontrar|busque|procure|pesquise|mostre|liste)\s+(?:crian[cç]as?|adultos?|pessoas?)\s+(?:com|sobre|contendo|sem)\s+/i.test(input.message.trim())
        ? legacy.query
        : legacy.query.replace(/\b(crian[cç]as?|adultos?|prov[aá]vel|pessoas?)\b/gi, " ").replace(/\s+/g," ").trim(),
    });
    ops.push(
      operation(
        "age_group",
        "search_events",
        aggregationFromText(n),
        "events",
        legacy,
        {
          zoneId: zone.item?.id ?? null,
          subject:
            apparentAgeGroup === "child"
              ? "Provável criança"
              : "Provável adulto",
          apparentAgeGroup,
        },
      ),
    );
    notes.push(`apparent_age_group:${apparentAgeGroup}`);
    if (mentionsAdolescent) {
      notes.push("adolescent:not_separate_class");
    }
  } else if (mentionsAdolescent) {
    notes.push("adolescent:unsupported_separate_class");
  }

  const explicitCountMetric = n.match(/\bquantos?|quantas?|total\b/) && /\b(pessoas?|clientes?|funcionarios?|funcionários|entregas?|veiculos?|veículos|carros?|motos?|eventos?)\b/.test(n);
  if (explicitCountMetric && !apparentAgeGroup) {
    ops.push(operation("count_metric", "period_summary", "count", metricFromText(n), legacy));
  }
  if (/\bqual\b.*\bcamera\b.*\b(mais|maior)\b.*\b(eventos|movimento|atividade)\b/.test(n)) {
    ops.push(operation("rank_camera", "period_summary", "rank", "events", legacy));
  }
  if (/\b(pico|horario mais|hora mais)\b/.test(n)) {
    ops.push(operation("peak", "period_summary", "peak", "events", legacy));
  }
  const asksPeriodMetric = /\b(media|média|mais movimento|mais eventos)\b/.test(n);
  if (asksPeriodMetric && !explicitCountMetric && !/\bqual\b.*\bcamera\b/.test(n)) {
    ops.push(operation("metric", "period_summary", aggregationFromText(n), metricFromText(n), legacy));
  }

  if (legacy.intent === "compare_periods") {
    ops.push(operation("compare", "compare_periods", "compare", metricFromText(n), legacy));
  }

  if (!apparentAgeGroup && (legacy.intent === "search_events" || zone.item)) {
    ops.push(operation("search", "search_events", aggregationFromText(n), metricFromText(n), legacy, {
      zoneId: zone.item?.id ?? null,
      subject: zone.item?.name ?? null,
      afterConfirmedClosing: /\b(depois|apos|após).*\b(fechamento|expediente)\b/.test(n) ? true : null,
    }));
  }

  // A graph always needs aggregated observations over the requested interval.
  // Closing/opening context is not a time series, even if it was the last answer.
  if (legacy.wantsChart && /\b(grafico|visualizacao)\b/.test(n) && legacy.intent !== "compare_periods") {
    legacy = AssistantPlanSchema.parse({ ...legacy,
      intent: "period_summary", chartMetric: "events_by_hour" });
    if (!ops.some(op => op.kind === "period_summary" && op.metric === "events")) {
      ops.push(operation("chart_period", "period_summary", "summary", "events", legacy));
    }
    // When charting is the only request, don't answer an unrelated closing-hours
    // question simply because its vocabulary appeared in the chart prompt.
    if (/^(?:pode\s+)?(?:gere|gerar|mostre|mostrar|faca|fazer|crie|criar|quero)\b.*\bgrafico\b/.test(n)) {
      for (let i = ops.length - 1; i >= 0; i--) {
        if (ops[i].kind === "operating_hours" || ops[i].kind === "routine_deviation") ops.splice(i, 1);
      }
    }
  }
  let operations = uniqueOperations(ops);
  // Each requested subject has its own retrieval text. Never reuse all clauses
  // as an AND query for every operation in the same HTTP request.
  const clauses = originalClauses(input.message);
  if (clauses.length > 1) {
    // Parse each clause's explicit camera/date separately, inheriting only
    // absent constraints. Never merge two periods into an arbitrary global one.
    // Global search/age subjects span clauses and could silently broaden them.
    // Rebuild searches from each original clause, preserving quoted phrases.
    operations = operations.filter(op => !(op.kind === "search_events" && !(op.afterConfirmedClosing === true && op.query === "")) && !(op.kind === "interactions" && clauses.some(raw => /\b(?:houve|teve|mostre|encontre)\b.*\bentregas?\b/.test(normalize(raw.replace(/"[^"]*"/g, ""))))));
    for (const rawClause of clauses) {
      const operationCount = operations.length;
      const clause = normalize(rawClause);
      const clauseAgeText = normalize(rawClause.replace(/"[^"]*"/g, ""));
      const clauseBase = planDeterministically({ ...input, message: rawClause.replace(/"[^"]*"/g, ""),
        directory: { sites: input.directory.sites, cameras: input.directory.cameras }, history: [] }).plan;
      const explicitPeriod = /\b(hoje|ontem|anteontem|semana|mes|ultimos?)\b|20\d{2}-|\d{1,2}\/\d{1,2}/.test(clauseAgeText);
      const clauseLegacy = { ...legacy, cameraId: clauseBase.cameraId ?? legacy.cameraId,
        siteId: clauseBase.siteId ?? legacy.siteId,
        fromDate: explicitPeriod ? clauseBase.fromDate : legacy.fromDate,
        toDate: explicitPeriod ? clauseBase.toDate : legacy.toDate };
      const hard = { zoneId: zone.item?.id ?? null,
        afterConfirmedClosing: /\b(depois|apos).*\b(fechamento|expediente)\b/.test(clause) ? true : null };
      if (/\b(houve|teve|mostre|encontre|busque|procure|pesquise)\b.*\b(entregas?|encomendas?|pacotes?)\b/.test(clauseAgeText)) {
        const deliverySubject=explicitLexicalSubject(rawClause.replace(/^(?:houve|teve)\b/i,"Mostre"),input.directory);
        if (!deliverySubject) throw new Error("assistant_scope_invalid");
        operations.push(operation("deliveries", "search_events", "exists", "deliveries", clauseLegacy,
          { ...hard, query: /^(?:entregas?|encomendas?|pacotes?)$/i.test(deliverySubject)
            ? "entrega OR encomenda OR pacote OR remessa" : deliverySubject, subject: "Entregas" }));
      }
      if (/\b(acontecimentos? importantes?|merece.*atencao)\b/.test(clauseAgeText)) {
        // Qualified attention cannot be represented by the canonical sentinel.
        // Reject instead of discarding its subject during compound cleanup.
        const attentionSubject = explicitLexicalSubject(rawClause.replace(/^quais (?:foram|são|sao) (?:os )?/i, "Mostre ").replace(/acontecimentos?/i, "eventos com"), input.directory);
        if (/\bacontecimentos? importantes?\b/.test(clauseAgeText) && (!attentionSubject || !/^importantes?$/.test(normalize(attentionSubject)))) {
          throw new Error("assistant_scope_invalid");
        }
        operations.push(operation("important", "search_events", "list", "attention", clauseLegacy,
          { ...hard, query: "@important", subject: "Acontecimentos importantes" }));
      }
      if (/\b(quantos?|quantas?)\b.*\bpessoas?\b/.test(clauseAgeText)) {
        operations = operations.filter(op => !(op.kind === "period_summary" && op.metric === "people"));
        operations.push(operation("people", "period_summary", "count", "people", clauseLegacy, hard));
      }
      if (/\b(mostre|encontre|busque|procure|pesquise)\b/.test(clause) && !/\b(entregas?|encomendas?|pacotes?|acontecimentos? importantes?)\b/.test(clauseAgeText)) {
        const age = /\bcriancas?\b/.test(clauseAgeText) ? "child" : /\badultos?\b/.test(clauseAgeText) ? "adult" : null;
        operations.push(operation(`clause${operations.length}`, "search_events", "list", "events", clauseLegacy,
          { ...hard, query: (() => {
            const subject=explicitLexicalSubject(rawClause, input.directory) ?? clauseBase.query;
            return age && /^(?:crian[cç]as?|adultos?|pessoas?)$/i.test(subject.trim()) ? "" : subject;
          })(), apparentAgeGroup: age }));
      }
      if (/^(?:mostre|encontre|busque|procure|pesquise)\b/.test(clause) && operations.length === operationCount) {
        throw new Error("assistant_scope_invalid");
      }
    }
    if (operations.some(op => op.subject === "Entregas" || op.subject === "Acontecimentos importantes")) {
      operations = operations.filter(op => !(op.kind === "search_events" && op.afterConfirmedClosing !== true && op.query === legacy.query && !op.apparentAgeGroup));
    }
    operations = uniqueOperations(operations);
  }
  if (!operations.length) {
    operations = [operation("op1", legacyKind(legacy.intent), aggregationFromText(n), metricFromText(n), legacy)];
  }

  const prior = priorStructuredPlan(input.history);
  const elliptical =
    n.length <= 55 &&
    (/^e\b/.test(n) ||
      /^(mostre so|mostre apenas|ontem|anteontem|semana passada|no|na|so|só|apenas|viu|encontrou|achou|teve|houve)\b/.test(
        n,
      ));
  const refinement = /^(e\b|mostre so\b|mostre apenas\b|so\b|apenas\b)/.test(n);
  if (elliptical && prior && operations.length === 1 && (base.plan.intent === "period_summary" || refinement)) {
    const newSubject = /\b(criancas?|adultos?|pacotes?|encomendas?|objetos?|entregas?|veiculos?|animais|capacetes?|mochilas?)\b/.test(n);
    if (refinement && newSubject && !apparentAgeGroup) {
      const fresh = planDeterministically({ ...input, history: [], directory: { sites: input.directory.sites, cameras: input.directory.cameras } });
      legacy = AssistantPlanSchema.parse({ ...legacy, intent: "search_events", query: fresh.plan.query });
    }
    const inheritedOperations = refinement && newSubject ? operations : prior.operations;
    operations = inheritedOperations.map((op, index) => ({
      ...op,
      ...(refinement && newSubject && !op.apparentAgeGroup ? { kind: "search_events" as const, aggregation: "list" as const, query: legacy.query } : {}),
      id: `op${index + 1}`,
      cameraId: legacy.cameraId ?? op.cameraId ?? prior.legacyPlan.cameraId,
      siteId: legacy.siteId ?? op.siteId ?? prior.legacyPlan.siteId,
      zoneId: zone.item?.id ?? op.zoneId ?? prior.operations[index]?.zoneId ?? null,
      afterConfirmedClosing: op.afterConfirmedClosing ?? prior.operations[index]?.afterConfirmedClosing ?? null,
      fromDate: legacy.fromDate,
      toDate: legacy.toDate,
    }));
    legacy = AssistantPlanSchema.parse({ ...legacy, query: refinement && newSubject ? legacy.query : prior.legacyPlan.query,
      cameraId: legacy.cameraId ?? prior.legacyPlan.cameraId,
      siteId: legacy.siteId ?? prior.legacyPlan.siteId });
    notes.push("structured_context_reused");
  }

  const ambiguous = zone.ambiguous || entity.ambiguous || process.ambiguous;
  const understood = !ambiguous && (base.understood || operations.length > 1 ||
    (legacy.wantsChart && operations.some(op => op.kind === "period_summary")) ||
    Boolean(zone.item || entity.item || process.item));
  const confidence = Math.max(0.1, Math.min(0.99, ambiguous ? 0.35 : operations.length > 1 ? Math.max(base.confidence, 0.86) : base.confidence));

  return {
    plan: AssistantPlanV2Schema.parse({ version: 2, legacyPlan: legacy, operations, plannerNotes: notes }),
    confidence,
    understood,
    reason: ambiguous ? "rich_entity_ambiguous" : understood ? "deterministic_v2" : base.reason,
  };
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function arrayValue(value: unknown) { return Array.isArray(value) ? value : []; }
function numberValue(value: unknown) { const n = Number(value ?? 0); return Number.isFinite(n) ? n : 0; }
function stringValue(value: unknown) { return typeof value === "string" ? value : String(value ?? ""); }
function formatTime(value: unknown) {
  const text = stringValue(value);
  const m = text.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/);
  return m?.[0] ?? null;
}

function coverageCaution(coverage: Record<string, unknown> | null) {
  const state = stringValue(coverage?.dataState);
  if (state === "NO_COVERAGE") return "Não houve cobertura suficiente nesse recorte. Zero registros não deve ser interpretado como prova de que nada aconteceu.";
  if (state === "PARTIAL_COVERAGE") return "A cobertura foi parcial para parte das câmeras selecionadas; a resposta considera somente os dados disponíveis.";
  if (state === "STALE_DATA") return "Há sinal de dados recentes desatualizados em pelo menos uma câmera; resultados de estado atual podem estar defasados.";
  if (state === "FEATURE_DISABLED") return "A inteligência necessária não está habilitada para esse recorte.";
  return null;
}

function hasConfirmedClosing(payload: Record<string, unknown>): boolean {
  // The live Supabase RPC marks canonicalDailyEvidence as authoritative.
  // Legacy sessions may correspond to a different camera or older observation.
  const canonical = arrayValue(payload.canonicalDailyEvidence).map(objectValue);
  const sessions = arrayValue(payload.sessions).map(objectValue);
  const authoritative = canonical.length ? canonical : sessions;
  return authoritative.some(row => Boolean(row.closedAt ?? row.closed_at));
}

function customOperationAnswer(op: AssistantOperation, payload: Record<string, unknown>, confirmedClosing: boolean | null = null) {
  if (op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "") {
    const coverage = stringValue(objectValue(payload.coverage).dataState);
    if (coverage === "NO_COVERAGE" || coverage === "FEATURE_DISABLED") {
      return "Não foi possível verificar se houve movimento após o fechamento, pois não há cobertura suficiente nesse período.";
    }
    const exact = payload.totalIsExact !== false;
    const rawCount = payload.total ?? payload.totalFound;
    const count = typeof rawCount === "number" && Number.isFinite(rawCount) ? rawCount : null;
    if (!exact || count === null) {
      return "Não foi possível confirmar a quantidade de movimentos após o fechamento com os registros disponíveis.";
    }
    if (count === 0) {
      if (confirmedClosing !== true) {
        return "Não foi possível confirmar movimento após o fechamento porque não há um fechamento registrado com evidência suficiente nesse período.";
      }
      return coverage === "PARTIAL_COVERAGE"
        ? "Não identifiquei movimento registrado após o fechamento nos intervalos com dados disponíveis; a cobertura foi parcial."
        : "Não identifiquei movimento registrado após o fechamento no período consultado.";
    }
    const examples = arrayValue(payload.events).map(objectValue).slice(0, 3).map(row => {
      const at = formatTime(row.startedAt ?? row.started_at);
      const title = stringValue(row.headline ?? row.summary);
      return [at ? "às " + at : "", title].filter(Boolean).join(": ");
    }).filter(Boolean);
    return `Identifiquei ${count} ${count === 1 ? "acontecimento registrado" : "acontecimentos registrados"} após o fechamento.` +
      (examples.length ? " Exemplos: " + examples.join("; ") + "." : "");
  }
  if (op.kind === "period_summary" && op.metric === "customers") {
    const activity = objectValue(payload.customerActivity);
    const appearances = activity.customerAppearances;
    const events = activity.eventsWithCustomers;
    if (typeof appearances !== "number" || typeof events !== "number")
      return "Não foi possível confirmar o número de aparições classificadas como clientes; isso não significa zero clientes.";
    return `Encontrei ${appearances} apariç${appearances === 1 ? "ão" : "ões"} visuais de clientes prováveis em ${events} acontecimento${events === 1 ? "" : "s"} no período. A mesma pessoa pode aparecer mais de uma vez; não representa pessoas únicas nem atendimentos concluídos.`;
  }
  if (op.kind === "compare_periods" && op.metric === "customers") {
    const before = objectValue(objectValue(payload.periodB).customerActivity);
    const after = objectValue(objectValue(payload.periodA).customerActivity);
    if (typeof before.customerAppearances !== "number" || typeof after.customerAppearances !== "number")
      return "Não foi possível comparar aparições classificadas como clientes com segurança.";
    const delta = after.customerAppearances - before.customerAppearances;
    return `Foram registradas ${after.customerAppearances} aparições visuais de clientes prováveis neste período e ${before.customerAppearances} no período anterior (diferença: ${delta >= 0 ? "+" : ""}${delta}). A contagem representa aparições, não pessoas únicas.`;
  }
  // This RPC returns exact totals and a bounded sample of 20 sessions.
  // Count customer_service, not the full activity mix or sample length.
  if (op.kind === "interactions") {
    const byType = objectValue(payload.byType);
    const totalSessions = typeof payload.totalSessions === "number" ? payload.totalSessions : null;
    const customerSessions = typeof byType.customer_service === "number" ? byType.customer_service : null;
    const deliverySessions = typeof byType.delivery_or_pickup === "number" ? byType.delivery_or_pickup : null;
    const count = op.metric === "customers" ? customerSessions
      : op.metric === "deliveries" ? deliverySessions : totalSessions;
    if (count === null) return "Não consegui confirmar a contagem consolidada desse tipo de atividade; isso não significa zero atendimentos.";
    const label = op.metric === "customers" ? "atendimentos de clientes"
      : op.metric === "deliveries" ? "entregas/retiradas consolidadas"
      : "sessões operacionais";
    const details = arrayValue(payload.sessions).map(objectValue)
      .filter(row => op.metric === "customers" ? row.session_type === "customer_service"
        : op.metric === "deliveries" ? row.session_type === "delivery_or_pickup" : true)
      .slice(0, 3).map(row => stringValue(row.summary)).filter(Boolean);
    return `Foram consolidados ${count} ${label} no período consultado.${details.length ? ` Exemplos: ${details.join(" ")}` : ""} ${op.metric === "customers" ? "É uma contagem de sessões com evidência visual, não de vendas nem de pessoas únicas." : ""}`.trim();
  }
  if (op.kind === "period_summary" && op.metric === "people") {
    if (payload.available === false || typeof payload.totalAppearances !== "number") return "A contagem de aparições de pessoas ainda não está disponível neste recorte. Isso não significa zero pessoas.";
    return `Foram registradas ${numberValue(payload.totalAppearances)} aparições de pessoas em ${numberValue(payload.totalEvents)} acontecimentos. São observações registradas, não pessoas únicas; a mesma pessoa pode aparecer mais de uma vez.`;
  }
  // Structured visual age classification must precede the generic
  // semantic-top-k message; "returnedCount" is not a verified exact total.
  if (op.kind === "search_events" && op.apparentAgeGroup) {
    const events = arrayValue(payload.events).map(objectValue);
    const exact = payload.totalIsExact !== false;
    const raw = exact ? payload.total ?? payload.totalFound : payload.returnedCount ?? events.length;
    const count = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
    const age = op.apparentAgeGroup === "child" ? "provável criança" : "provável adulto";
    if (payload.recoveryMatchType === "text_only") {
      const sample = events.slice(0, 3).map(event =>
        `${stringValue(event.cameraName) || "Câmera"}: ${stringValue(event.headline) || stringValue(event.summary) || "Registro"}.`
      ).join(" ");
      return `A busca visual não encontrou classificação confirmada de ${age} neste período. Encontrei ${count ?? events.length} menção textual compatível${(count ?? events.length) === 1 ? "" : "s"}, sem confirmação de faixa etária. ${sample}`.trim();
    }
    if (count === null) return `Não foi possível confirmar a contagem visual de ${age} no período.`;
    if (count === 0) return `Não encontrei eventos com classificação visual de ${age} nos filtros consultados.`;
    const details = events.slice(0, 4).map(event => {
      const name = stringValue(event.cameraName) || "Câmera";
      const headline = stringValue(event.headline) || stringValue(event.summary) || "Acontecimento";
      const at = formatTime(event.startedAt);
      return `${name}: ${headline}${at ? `, às ${at}` : ""}.`;
    }).join(" ");
    const qualifier = payload.ageOnlyFallback === true
      ? " A classificação visual foi encontrada no período e nas câmeras autorizadas, mas não foi possível confirmar o detalhe adicional do local ou objeto mencionado na pergunta."
      : "";
    const precision = exact ? "" : " Esses são registros selecionados; não representam uma contagem total.";
    return `Encontrei ${count} ${exact ? "evento" : "registro"}${count === 1 ? "" : "s"} com classificação visual de ${age}.${precision}${qualifier} ${details}`.trim();
  }
  if (op.kind === "search_events" && payload.totalIsExact === false) {
    const events = arrayValue(payload.events).map(objectValue);
    if (!events.length) return "Não encontrei registros compatíveis no recorte disponível. Isso não comprova ausência de acontecimentos.";
    const details = events.slice(0, 4).map((event) =>
      `${stringValue(event.cameraName) || "Câmera"}: ${stringValue(event.headline) || "Acontecimento"}${formatTime(event.startedAt) ? `, às ${formatTime(event.startedAt)}` : ""}.`).join(" ");
    return `Selecionei ${events.length} registro(s) compatível(is) para consulta; esta seleção não é uma contagem total. A semelhança de palavras ou significado não confirma uma detecção visual. ${details}`;
  }
  if (op.kind === "camera_health_history") {
    const summary = objectValue(payload.summary);
    const incidents = arrayValue(payload.incidents).map(objectValue);
    const count = numberValue(summary.incidentCount);
    if (!count) return "Não há incidente de saúde de câmera registrado no período consultado.";
    const details = incidents.slice(0, 3).map((i) => {
      const name = stringValue(i.cameraName) || "Câmera";
      const title = stringValue(i.title) || stringValue(i.summary) || stringValue(i.type);
      const at = formatTime(i.firstObservedAt);
      return `${name}: ${title}${at ? `, a partir de ${at}` : ""}${i.resolvedAt ? " (resolvido no período/histórico)" : ""}.`;
    });
    return `${count} incidente${count === 1 ? "" : "s"} de saúde foi${count === 1 ? "" : "ram"} encontrado${count === 1 ? "" : "s"} no período. ${details.join(" ")}`;
  }

  if (op.kind === "attention_summary") {
    const rows = [
      ...arrayValue(payload.alerts).map(objectValue),
      ...arrayValue(payload.deviations).map(objectValue),
      ...arrayValue(payload.healthIncidents).map(objectValue),
    ];
    const rank: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
    rows.sort((a, b) => (rank[stringValue(b.severity)] ?? 0) - (rank[stringValue(a.severity)] ?? 0));
    if (!rows.length) return "Não há alerta, desvio ou incidente técnico registrado para esse período.";
    const details = rows.slice(0, 4).map((row) => `${stringValue(row.cameraName) || stringValue(row.siteName) || "MonitorIA"}: ${stringValue(row.title) || stringValue(row.summary) || stringValue(row.code)}.`);
    return `Há ${rows.length} item${rows.length === 1 ? "" : "s"} que merece${rows.length === 1 ? "" : "m"} atenção pelos registros disponíveis. ${details.join(" ")}`;
  }

  if (op.kind === "visual_state" && op.subject) {
    const target = normalize(op.subject);
    const transitions = arrayValue(payload.transitions).map(objectValue).filter((row) => normalize(stringValue(row.entityName ?? row.entity_name)).includes(target) || target.includes(normalize(stringValue(row.entityName ?? row.entity_name))));
    const states = arrayValue(payload.currentStates).map(objectValue).filter((row) => normalize(stringValue(row.entityName ?? row.entity_name)).includes(target) || target.includes(normalize(stringValue(row.entityName ?? row.entity_name))));
    if (transitions.length) {
      const row = transitions[0];
      const at = formatTime(row.occurredAt ?? row.occurred_at);
      return `${op.subject} mudou de ${stringValue(row.fromState ?? row.from_state)} para ${stringValue(row.toState ?? row.to_state)}${at ? ` às ${at}` : ""}.`;
    }
    if (states.length) {
      const row = states[0];
      return `${op.subject} está no estado visual “${stringValue(row.state)}” na última observação disponível.`;
    }
    return `Não há estado visual suficiente de ${op.subject} no período consultado.`;
  }

  if (op.kind === "process_summary") {
    const rows = arrayValue(payload.instances ?? payload.processes).map(objectValue);
    if (!rows.length) return "Não há processo operacional consolidado compatível com a pergunta nesse período.";
    const filtered = op.processId ? rows.filter((row) => stringValue(row.process_definition_id ?? row.processDefinitionId) === op.processId) : rows;
    const chosen = filtered.length ? filtered : rows;
    const details = chosen.slice(0, 3).map((row) => {
      const name = stringValue(row.process_name ?? row.processName ?? row.title) || op.subject || "Processo";
      const status = stringValue(row.status || row.result_code || row.resultCode);
      const progress = Number(row.progress_ratio ?? row.progressRatio);
      return `${name}: ${status || "registro disponível"}${Number.isFinite(progress) && progress > 0 ? `, progresso ${(progress * 100).toFixed(0)}%` : ""}.`;
    });
    return details.join(" ");
  }

  if (op.kind === "cross_camera_sequence" && Array.isArray(payload.journeys)) {
    const journeys = payload.journeys.map(objectValue);
    if (!journeys.length) return "Não há passagem provável entre as câmeras compatível com os filtros no período.";
    const first = journeys[0];
    const direction = `${stringValue(first.fromCameraName)} → ${stringValue(first.toCameraName)}`;
    const travel = numberValue(first.travelSeconds);
    return `${journeys.length} passagem${journeys.length === 1 ? " provável" : "ens prováveis"} foi${journeys.length === 1 ? "" : "ram"} registrada${journeys.length === 1 ? "" : "s"}. A mais recente indica ${direction}${travel ? ` em cerca de ${travel}s` : ""}.`;
  }

  return null;
}

/**
 * Preserva o resultado factual de movimento após fechamento mesmo quando a
 * narrativa VIP é reescrita. Reutiliza exatamente a mesma regra determinística
 * das respostas Standard; nunca transforma falta de dados em um "não houve".
 */
export function ensureAfterClosingConclusion(input: {
  answer: string;
  plan: AssistantPlanV2;
  retrievedData: unknown;
}) {
  const afterOp = input.plan.operations.find(op =>
    op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "");
  if (!afterOp) return input.answer;
  const data = objectValue(input.retrievedData);
  const results = objectValue(data.operationResults);
  const hoursOp = input.plan.operations.find(op => op.kind === "operating_hours");
  const confirmed = hoursOp ? hasConfirmedClosing(objectValue(results[hoursOp.id])) : null;
  const conclusion = customOperationAnswer(afterOp, objectValue(results[afterOp.id]), confirmed);
  if (!conclusion) return input.answer;
  // Only the conclusion is mandatory; no sampled descriptions are duplicated.
  const statement = conclusion.split(" Exemplos:")[0];
  if (input.answer.includes(statement)) return input.answer;
  return [statement, input.answer].filter(Boolean).join("\n\n").slice(0, 5000);
}

function legacyPayload(op: AssistantOperation, payload: Record<string, unknown>) {
  switch (op.kind) {
    case "period_summary": return { summary: payload.summary ?? payload, calibratedActivity: payload.calibratedActivity ?? {} };
    case "search_events": return { totalFound: payload.total ?? payload.totalFound ?? 0, events: payload.events ?? [] };
    case "compare_periods": return payload;
    case "routine_deviation": return { routineDeviation: payload };
    case "operating_hours": return { operatingHours: payload };
    case "camera_health_current": return { cameraHealth: payload };
    case "cross_camera_sequence": return { crossCameraSequence: payload };
    case "visual_state": return { visualStates: payload };
    case "interactions": return { operationalSessions: payload };
    case "continuity_people": return { continuity: payload };
    case "continuity_vehicles": return { vehicleContinuity: payload };
    case "staff_activity": return { staffOperationalProfiles: payload.profiles ?? payload, calibratedActivity: payload.calibratedActivity ?? {} };
    case "queue_analysis": return { queueAnalysis: payload };
    default: return payload;
  }
}

function legacyIntentForOperation(op: AssistantOperation): AssistantPlan["intent"] {
  switch (op.kind) {
    case "search_events": return "search_events";
    case "compare_periods": return "compare_periods";
    case "routine_deviation": return "routine_deviation";
    case "operating_hours": return "operating_hours";
    case "camera_health_current": return "camera_health";
    case "cross_camera_sequence": return "cross_camera_sequence";
    case "visual_state": return "visual_state";
    case "interactions": return "interaction_sessions";
    case "continuity_people": return "continuity_summary";
    case "continuity_vehicles": return "vehicle_continuity";
    case "staff_activity": return "staff_activity";
    case "queue_analysis": return "queue_analysis";
    default: return "period_summary";
  }
}

function messageForOperation(op: AssistantOperation, original: string) {
  const metricWord: Record<AssistantOperation["metric"], string> = {
    people: "pessoas",
    events: "eventos", customers: "clientes", staff: "funcionários", deliveries: "entregas",
    vehicles: "veículos", objects: "objetos", camera_health: "câmeras", routine: "rotina",
    attention: "atenção", processes: "processos", none: "eventos",
  };
  if (op.kind !== "period_summary") return original;
  if (op.aggregation === "count") return `Quantos ${metricWord[op.metric]} houve no período?`;
  if (op.aggregation === "rank") return "Qual câmera teve mais eventos no período?";
  if (op.aggregation === "peak") return "Qual horário teve o pico de eventos no período?";
  if (op.aggregation === "average") return `Qual a média de ${metricWord[op.metric]} no período?`;
  return original;
}

export function answerDeterministicallyV2(input: {
  message: string;
  plan: AssistantPlanV2;
  retrievedData: unknown;
  allowedEvidenceIds: string[];
}): AssistantAnswer {
  if (
    input.plan.plannerNotes.includes(
      "adolescent:unsupported_separate_class",
    )
  ) {
    return AssistantAnswerSchema.parse({
      answer:
        "A MonitorIA não possui uma classe visual separada para adolescentes nesta versão. Posso pesquisar por provável criança ou provável adulto, sempre como triagem visual ampla e probabilística.",
      caution:
        "A classificação visual não determina idade exata, maioridade legal ou identidade.",
      evidenceEventIds: [],
      periodLabel: null,
      suggestions: [
        "Mostre provável criança neste período",
        "Mostre provável adulto neste período",
        "Quais câmeras tiveram problemas?",
      ],
    });
  }

  const data = objectValue(input.retrievedData);
  const operationResults = objectValue(data.operationResults);
  const parts: string[] = [];
  const cautions = new Set<string>();
  const evidence = new Set<string>();

  const closingSearch = input.plan.operations.find(op =>
    op.kind === "search_events" && op.afterConfirmedClosing === true && op.query === "");
  const hoursOp = input.plan.operations.find(op => op.kind === "operating_hours");
  const confirmedClosing = hoursOp ? hasConfirmedClosing(objectValue(operationResults[hoursOp.id])) : null;
  for (const op of input.plan.operations) {
    if (closingSearch && op.kind === "routine_deviation" && op.afterConfirmedClosing === true) continue;
    const payload = objectValue(operationResults[op.id]);
    const scopedAnswer = (text: string) => input.plan.operations.length > 1 && op.fromDate && op.toDate
      ? `${op.fromDate === op.toDate ? op.fromDate : `${op.fromDate} a ${op.toDate}`}: ${text}` : text;
    const scopedCaution = coverageCaution(objectValue(payload.coverage));
    if (scopedCaution) cautions.add(scopedCaution);
    const custom = customOperationAnswer(op, payload, confirmedClosing);
    if (custom) {
      parts.push(scopedAnswer(custom));
      if (payload.retrievalFallback === "semantic_timeout" || payload.retrievalFallback === "provider_unavailable") {
        cautions.add("A busca por significado está temporariamente indisponível. Apresentei os resultados seguros encontrados por palavras.");
      } else if (payload.retrievalFallback === "no_embeddings") {
        cautions.add("A busca por significado ainda não cobre este recorte; a resposta usa os registros encontrados por palavras.");
      }
      if (op.kind === "cross_camera_sequence") cautions.add("Passagens entre câmeras são hipóteses por tempo e características visíveis; não confirmam identidade, rosto ou placa.");
      if (op.kind === "camera_health_history") cautions.add("Incidentes de saúde descrevem qualidade, conexão ou enquadramento; não determinam causa ou intenção.");
      if (op.kind === "search_events" && objectValue(payload).recoveryMatchType === "text_only") {
        cautions.add("Correspondência baseada somente no texto dos registros, não em confirmação visual de faixa etária.");
      }
      if (op.kind === "search_events" && op.apparentAgeGroup) {
        cautions.add(
          "A faixa etária é uma triagem visual ampla e probabilística. Não determina idade exata, maioridade legal ou identidade; adolescência não é uma classe separada nesta versão.",
        );
      }
      continue;
    }

    const legacyPlan = AssistantPlanSchema.parse({
      ...input.plan.legacyPlan,
      intent: legacyIntentForOperation(op),
      cameraId: op.cameraId,
      siteId: op.siteId,
    });
    const answer = answerDeterministically({
      message: messageForOperation(op, input.message),
      plan: legacyPlan,
      retrievedData: legacyPayload(op, payload),
      allowedEvidenceIds: input.allowedEvidenceIds,
    });
    parts.push(scopedAnswer(answer.answer));
    if (answer.caution) cautions.add(answer.caution);
    for (const id of answer.evidenceEventIds) evidence.add(id);
  }

  if (closingSearch) {
    cautions.add("A conclusão se limita aos registros analisados e à cobertura das câmeras; ausência de registros não comprova ausência de atividade.");
  }
  const coverage = coverageCaution(objectValue(data.coverage));
  if (coverage) cautions.add(coverage);
  const allowed = new Set(input.allowedEvidenceIds);
  const recursivelyFound: string[] = [];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const visit = (value: unknown, key = "", depth = 0) => {
    if (depth > 7 || recursivelyFound.length >= 24 || value == null) return;
    if (typeof value === "string" && uuid.test(value) && /(event|evidence)/i.test(key) && allowed.has(value)) recursivelyFound.push(value);
    else if (Array.isArray(value)) value.forEach((item) => visit(item, key, depth + 1));
    else if (typeof value === "object") Object.entries(value as Record<string, unknown>).forEach(([k, v]) => visit(v, k, depth + 1));
  };
  visit(input.retrievedData);
  recursivelyFound.forEach((id) => evidence.add(id));

  const suggestions = ["Compare com o período anterior", "O que merece minha atenção agora?", "Quais câmeras tiveram problemas?"].slice(0, 3);
  return AssistantAnswerSchema.parse({
    answer: parts.filter(Boolean).join("\n\n") || "Não encontrei dados suficientes para responder com segurança.",
    caution: cautions.size ? [...cautions].join(" ").slice(0, 600) : null,
    evidenceEventIds: [...evidence].filter((id) => allowed.has(id)).slice(0, 12),
    periodLabel: null,
    suggestions,
  });
}

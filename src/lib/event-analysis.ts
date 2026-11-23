import {
  AnalyzedEventSchema,
  type AnalyzedEvent,
} from "@/src/contracts/analyzed-event";
import type { PersonAppearance } from "@/src/contracts/person-memory";
import { EmptySceneComplexity } from "@/src/contracts/scene-intelligence";
import type {
  EntityRelation,
  SceneComplexity,
  VehicleAppearance,
} from "@/src/contracts/scene-intelligence";
import type {
  CameraVisualEntity,
  VisualStateObservation,
} from "@/src/contracts/visual-state";
import { normalizeVisualStateObservations } from "@/src/vision/visual-state";
import {
  assessViaNorteGesture,
  type GestureFrame,
} from "@/src/lib/via-norte-temporal-gesture";

export const EVENT_REVIEW_CONFIDENCE_THRESHOLD = 0.35;
export const CHILD_SAFETY_REVIEW_THRESHOLD = 0.6;

function allowedZoneIds(
  values: string[],
  allowed: ReadonlySet<string>,
): string[] {
  return [...new Set(values.filter((value) => allowed.has(value)))];
}

function uniqueReviewReasons(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function uniqueTags(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function applyChildSafetyReviewGuard(
  event: AnalyzedEvent,
): AnalyzedEvent {
  const probableChild = event.people.some(
    (person) =>
      person.apparentAgeGroup === "child" &&
      person.apparentAgeGroupConfidence >=
        CHILD_SAFETY_REVIEW_THRESHOLD,
  );

  if (!probableChild) return event;

  return AnalyzedEventSchema.parse({
    ...event,
    tags: uniqueTags([
      ...event.tags,
      "probable_child",
    ]),
    requiresReview: true,
    reviewReasons: uniqueReviewReasons([
      ...event.reviewReasons,
      "child_age_group_requires_human_review",
    ]),
  });
}

function applyConfidenceReviewGuard(
  event: AnalyzedEvent,
): AnalyzedEvent {
  if (event.primaryEventType === "no_relevant_change") {
    return event;
  }

  if (event.confidence >= EVENT_REVIEW_CONFIDENCE_THRESHOLD) {
    return event;
  }

  const reviewReasons = uniqueReviewReasons([
    ...event.reviewReasons,
    "low_event_confidence",
    ...(event.confidence === 0
      ? ["zero_event_confidence"]
      : []),
  ]);

  return AnalyzedEventSchema.parse({
    ...event,
    requiresReview: true,
    reviewReasons,
  });
}

type LegacyPerson = Omit<
  AnalyzedEvent["people"][number],
  "appearance" | "apparentAgeGroup" | "apparentAgeGroupConfidence"
> & {
  appearance?: PersonAppearance;
  apparentAgeGroup?: "child" | "adult" | "unknown";
  apparentAgeGroupConfidence?: number;
};

type LegacyVehicle = Omit<
  AnalyzedEvent["vehicles"][number],
  "appearance"
> & {
  appearance?: VehicleAppearance;
};

type LegacyAnalyzedEvent = Omit<
  AnalyzedEvent,
  | "schemaVersion"
  | "stateObservations"
  | "sessionSignals"
  | "entityRelations"
  | "sceneComplexity"
  | "people"
  | "vehicles"
> & {
  schemaVersion: "1.1" | "1.2" | "1.3" | "1.4" | "1.5";
  stateObservations?: VisualStateObservation[];
  sessionSignals?: AnalyzedEvent["sessionSignals"];
  entityRelations?: EntityRelation[];
  sceneComplexity?: SceneComplexity;
  people: LegacyPerson[];
  vehicles: LegacyVehicle[];
};

export function normalizeAnalyzedEventZones(
  event: AnalyzedEvent | LegacyAnalyzedEvent,
  allowed: ReadonlySet<string>,
  visualEntities: CameraVisualEntity[] = [],
): AnalyzedEvent {
  const normalized = AnalyzedEventSchema.parse({
    ...event,
    zoneIds: allowedZoneIds(event.zoneIds, allowed),
    observations: event.observations.map((observation) => ({
      ...observation,
      zoneIds: allowedZoneIds(observation.zoneIds, allowed),
    })),
    people: event.people.map((person) => ({
      ...person,
      zoneIds: allowedZoneIds(person.zoneIds, allowed),
    })),
    vehicles: event.vehicles.map((vehicle) => ({
      ...vehicle,
      zoneIds: allowedZoneIds(vehicle.zoneIds, allowed),
      plateSuggestion: null,
    })),
    objects: event.objects.map((object) => ({
      ...object,
      zoneIds: allowedZoneIds(object.zoneIds, allowed),
    })),
    schemaVersion: event.schemaVersion,
    stateObservations: normalizeVisualStateObservations(
      event.stateObservations ?? [],
      visualEntities,
    ),
    sessionSignals: (event.sessionSignals ?? []).map((signal) => ({
      ...signal,
      zoneIds: allowedZoneIds(signal.zoneIds, allowed),
    })),
    entityRelations: (event.entityRelations ?? []).map((relation) => ({
      ...relation,
      zoneIds: allowedZoneIds(relation.zoneIds, allowed),
    })),
    sceneComplexity: event.sceneComplexity ?? EmptySceneComplexity,
  });

  return applyConfidenceReviewGuard(
    applyChildSafetyReviewGuard(normalized),
  );
}

// Temporary, organization/camera-scoped pilot guard. It never concludes that
// no transaction happened: ambiguous object claims remain available for review.
// Only the Dreams Foods checkout camera is affected; no changes to Agent.
export function guardDreamsPdvUnverifiedObjectChange(
  event: AnalyzedEvent,
  scope: Readonly<{organizationId:string;cameraId:string}>,
): AnalyzedEvent {
  if(scope.organizationId!=="551ce365-83ed-40b4-9b28-574e0adb228f"||
     scope.cameraId!=="0d161b00-3643-4908-a40b-e22f90f16c2e"||
     !["object_removed","object_moved","object_appeared"].includes(event.primaryEventType)||
     event.people.length!==0||event.sceneComplexity.visiblePersonCount!==0||
     event.entityRelations.length!==0||event.stateObservations.some(x=>x.transitionVisible))return event;

  const generic=(label:string)=>{
    const v=label.normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().toLowerCase();
    return /nao especificad|nao identificad|desconhecid|indefinid/.test(v)||
      ["objeto","produto","embalagem","produto/embalagem","item"].includes(v);
  };
  if(event.objects.some(object=>!generic(object.label)))return event;

  return AnalyzedEventSchema.parse({
    ...event,
    primaryEventType:"scene_change",
    headline:"Mudança visual sem retirada de produto comprovada",
    summary:"Mudança de imagem registrada no PDV, mas sem pessoa visível ou produto identificado de forma suficiente. Possível iluminação/reflexo; não comprova movimentação de mercadoria. Revisão necessária.",
    observations:event.observations.filter(observation=>
      !["object_removed","object_moved","object_appeared"].includes(observation.type)),
    objects:[],
    confidence:Math.min(event.confidence,0.34),
    requiresReview:true,
    reviewReasons:uniqueReviewReasons([...event.reviewReasons,"pdv_unverified_object_change"]),
    tags:uniqueTags([...event.tags,"pdv_visual_unverified"]),
    sceneComplexity:{...event.sceneComplexity,simultaneousActionCount:0},
  });
}


// Via Norte pilot: record ONLY observed product-consumption, opening or
// concealment interactions. A headline or speculative summary does not
// establish evidence; the model repeatedly labeled stationary yellow packs
// as removed/consumed. Other cameras and their policies are unchanged.
const VIA_NORTE_ORGANIZATION_ID = "85cae213-d3eb-4e91-abea-b6db7be4f866";
const VIA_NORTE_COUNTER_CAMERA_ID = "9237b444-7901-47ba-bbce-05b519cec44f";

const VIA_NORTE_ROUTINE_EVENT_TYPES = new Set([
  "object_moved", "object_removed", "object_appeared",
  "person_present", "person_entered", "person_exited",
  "other", "unusual_activity", "scene_change", "zone_intrusion",
]);

function normalizedCounterText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function hasObservedLossPreventionAction(description: string): boolean {
  const text = normalizedCounterText(description);
  const product = /\b(produt|mercador|item|embalag|pacot|aliment|comid|bebid|garraf|lacre|lata\b|refrigerant|suco|agua|liquid|lanch|biscoit|salgad|chocolat)/;
  if (!product.test(text)) return false;

  // Speculation, denial and general handling are not confirmations.
  // Descriptions without concrete actions are discarded. Review flags and
  // event titles never override this gate.
  if (/\b(sem evidencia|nao ha evidencia|nenhuma evidencia|sem sinais|sem indicio|nao foi possivel confirmar|possivelmente|potencialmente|parece|parecem|supostamente|talvez|poderia|apenas expost|so expost)\b/.test(text)) {
    return false;
  }

  const consumption = /\b(consumiu|consumindo|consome|consumindo-se|ingeriu|ingerindo|ingere|comeu|comendo|comia|bebeu|bebendo|bebia|tomando|tomou|provou)\b/;
  const opened = /\b(abriu|abrindo|abre|abriram|abrindo-se|desembalou|desembalando|violou|violando|rasgou|rasgando|rompeu|rompendo)\b/;
  if (consumption.test(text) || opened.test(text)) return true;

  const hide = /\b(escondeu|escondendo|esconde|ocultou|ocultando|oculta)\b/;
  const body = /\b(roupa|corpo|bolsa|mochila|ecobag|capacete|sacola pessoal|carrinho de bebe|carrinho infantil)\b/;
  if (hide.test(text) && body.test(text)) return true;

  const place = /\b(coloca|colocou|colocando|colocado|colocada|guarda|guardou|guardando|guardado|guardada|insere|inseriu|inserindo|introduz|introduziu|introduzindo|enfia|enfiou|enfiando|transfere|transferiu|transferindo|poe|pos|puseram)\b/;
  const intoContainer = /\b(dentro|na|no|em|para|sob|debaixo|embaixo)\b.{0,48}\b(bolsa|mochila|ecobag|capacete|sacola pessoal|carrinho de bebe|carrinho infantil|roupa)\b/;
  return place.test(text) && intoContainer.test(text);
}

export function isViaNorteUnverifiedCounterClaim(input: Readonly<{
  organizationId: string;
  cameraId: string;
  primaryEventType: string;
  headline: string;
  summary: string;
  observations?: readonly string[];
  corroboratingEvidence?: readonly string[];
  hasEntityRelations?: boolean;
}>): boolean {
  if (
    input.organizationId !== VIA_NORTE_ORGANIZATION_ID ||
    input.cameraId !== VIA_NORTE_COUNTER_CAMERA_ID ||
    !VIA_NORTE_ROUTINE_EVENT_TYPES.has(input.primaryEventType)
  ) return false;

  // At analysis time, use observations and explicit structured evidence,
  // NEVER headline or summary: either may be speculative or contradictory.
  // Historical rows lack observations in this query, so evaluate their
  // summary alone to avoid feeding old hallucinations to the next prompt.
  const evidence = input.observations === undefined
    ? [input.summary]
    : [...input.observations, ...(input.corroboratingEvidence ?? [])];
  return !evidence.some(hasObservedLossPreventionAction);
}

export function guardViaNorteUnverifiedCounterMovement(
  event: AnalyzedEvent,
  scope: Readonly<{organizationId: string; cameraId: string}>,
): AnalyzedEvent {
  const evidence = event.entityRelations
    .filter((relation) =>
      relation.confidence >= 0.65 &&
      ["opens", "places", "carries", "removes", "hands_object_to"].includes(relation.relationType),
    )
    .map((relation) => relation.description);
  const stateEvidence = event.stateObservations
    .filter((state) => state.transitionVisible && state.confidence >= 0.65)
    .map((state) => state.description);
  if (!isViaNorteUnverifiedCounterClaim({
    ...scope,
    primaryEventType: event.primaryEventType,
    headline: event.headline,
    summary: event.summary,
    observations: event.observations.map((observation) => observation.description),
    corroboratingEvidence: [...evidence, ...stateEvidence],
  })) return event;

  return AnalyzedEventSchema.parse({
    ...event,
    primaryEventType: "no_relevant_change",
    headline: "Sem atividade de prevenção de perdas comprovada",
    summary: "As observações não demonstram consumo, abertura ou ocultação de mercadorias. Presença e movimentação rotineiras não são acontecimentos de prevenção de perdas.",
    observations: [],
    objects: [],
    people: [],
    zoneIds: [],
    confidence: 1,
    requiresReview: false,
    reviewReasons: [],
    tags: uniqueTags([...event.tags, "via_norte_routine_counter_filtered"]),
    sceneComplexity: { ...event.sceneComplexity, simultaneousActionCount: 0 },
  });
}


/**
 * Secondary evidence gate for the Via Norte pilot. All frames were already
 * collected by the Agent; only this camera receives up to 3 frames in a
 * single vision call. This guard verifies a structured temporal gesture,
 * not the intent to steal or whether the item was paid for.
 */
export function guardViaNorteTemporalGesture(
  event: AnalyzedEvent,
  scope: Readonly<{
    organizationId: string;
    cameraId: string;
    frames: readonly GestureFrame[];
  }>,
): AnalyzedEvent {
  if (
    scope.organizationId !== VIA_NORTE_ORGANIZATION_ID ||
    scope.cameraId !== VIA_NORTE_COUNTER_CAMERA_ID ||
    event.primaryEventType === "no_relevant_change"
  ) return event;

  const decision = assessViaNorteGesture({
    frames: scope.frames,
    observations: event.observations,
    entityRelations: event.entityRelations,
    people: event.people,
    objects: event.objects,
  });

  if (decision.status !== "confirmed" || !decision.kind) {
    return AnalyzedEventSchema.parse({
      ...event,
      primaryEventType: "no_relevant_change",
      headline: "Ação sobre mercadoria não confirmada nos quadros",
      summary: "Os quadros não apresentaram uma sequência verificável entre pessoa, produto e ação de consumo, abertura ou possível ocultação. Atendimento normal não gera alerta.",
      observations: [],
      people: [],
      objects: [],
      zoneIds: [],
      confidence: 1,
      requiresReview: false,
      reviewReasons: [],
      tags: uniqueTags([...event.tags, "via_norte_temporal_evidence_rejected", decision.reason]),
      sceneComplexity: { ...event.sceneComplexity, simultaneousActionCount: 0 },
    });
  }

  const headline = decision.kind === "consumption"
    ? "Consumo de produto observado — revisar"
    : decision.kind === "opening"
      ? "Embalagem aberta durante atendimento — revisar"
      : "Possível ocultação de produto — revisar evidências";
  // Remove generic unsupported titles/summaries: use only the observed
  // action(s) that actually passed the temporal evidence gate.
  const descriptions = event.observations
    .filter(observation =>
      decision.evidenceOffsets.includes(observation.offsetSeconds))
    .map(observation => observation.description);
  return AnalyzedEventSchema.parse({
    ...event,
    primaryEventType: "unusual_activity",
    headline,
    summary: descriptions.join(" | ").slice(0, 800) ||
      "Interação com mercadoria observada em momentos distintos; revisar as imagens.",
    requiresReview: true,
    reviewReasons: uniqueReviewReasons([
      ...event.reviewReasons,
      "via_norte_temporal_gesture_requires_human_review",
    ]),
    tags: uniqueTags([
      ...event.tags, "via_norte_temporal_gesture_verified", "gesture_" + decision.kind,
    ]),
  });
}

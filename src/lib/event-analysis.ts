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


// Pilot-only guard for Via Norte supermarket's butcher counter.
// General scene descriptions, recurring product displays and ordinary
// attendance are not loss-prevention events. Deliberately scoped to one
// camera; existing analysis, media and other customers stay unchanged.
const VIA_NORTE_ORGANIZATION_ID = "85cae213-d3eb-4e91-abea-b6db7be4f866";
const VIA_NORTE_COUNTER_CAMERA_ID = "9237b444-7901-47ba-bbce-05b519cec44f";

const VIA_NORTE_ROUTINE_EVENT_TYPES = new Set([
  "object_moved",
  "object_removed",
  "object_appeared",
  "person_present",
  "other",
]);

function normalizedCounterText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function hasViaNorteTargetAction(raw: string): boolean {
  const text = normalizedCounterText(raw);
  const product = /produt|mercador|item|embalag|pacot|aliment|bebid|garraf|lacre|lata\b|refrigerant|suco|agua|liquid|refeic|lanch|biscoit|salgad|chocolat/;
  if (!product.test(text)) return false;

  // Mere presence of a bag, helmet or stroller is not an action.
  const consume = /\bconsum|inger|comendo|comeu|bebendo|bebeu|\btomando\b|provando/;
  const unpack = /\babre\b|\babrem\b|\babriu\b|\babrindo\b|abertur|\baberta\b|\baberto\b|desembal|violad|rompeu|rompend|rasgou|rasgando/;
  const container = /bolsa|mochil|ecobag|capacete|carrinho de bebe|carrinho infantil|sacola pessoal|roupa|compartimento pessoal/;
  const concealAction = /escond|ocult|coloc|guard|introdu|inser|enfiou|enfiando|transfer|pos o|poe o|meteu/;
  const body = /junto ao corpo|proximo ao corpo|sob a roupa|dentro da roupa|embaixo da roupa|debaixo da roupa/;

  return consume.test(text) ||
    unpack.test(text) ||
    (container.test(text) && concealAction.test(text)) ||
    (body.test(text) && /produt|mercador|item|pacot|embalag/.test(text));
}

export function isViaNorteUnverifiedCounterClaim(input: Readonly<{
  organizationId: string;
  cameraId: string;
  primaryEventType: string;
  headline: string;
  summary: string;
  observations?: readonly string[];
  hasEntityRelations?: boolean;
}>): boolean {
  if (
    input.organizationId !== VIA_NORTE_ORGANIZATION_ID ||
    input.cameraId !== VIA_NORTE_COUNTER_CAMERA_ID ||
    !VIA_NORTE_ROUTINE_EVENT_TYPES.has(input.primaryEventType) ||
    input.hasEntityRelations
  ) return false;

  // Do not mistake speculative AI reviewReasons or visible objects
  // for proof of product consumption, opening or concealment.
  const evidence = [
    input.headline,
    input.summary,
    ...(input.observations ?? []),
  ].join(" ");
  return !hasViaNorteTargetAction(evidence);
}

export function guardViaNorteUnverifiedCounterMovement(
  event: AnalyzedEvent,
  scope: Readonly<{organizationId: string; cameraId: string}>,
): AnalyzedEvent {
  if (!isViaNorteUnverifiedCounterClaim({
    ...scope,
    primaryEventType: event.primaryEventType,
    headline: event.headline,
    summary: event.summary,
    observations: event.observations.map((observation) => observation.description),
    hasEntityRelations: event.entityRelations.length > 0 ||
      event.stateObservations.some((state) => state.transitionVisible),
  })) return event;

  return AnalyzedEventSchema.parse({
    ...event,
    primaryEventType: "no_relevant_change",
    headline: "Sem atividade relevante para prevenção de perdas",
    summary: "Foram observados elementos do balcão ou atendimento de rotina, sem evidência visual descrita de consumo, abertura ou possível ocultação de produto.",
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

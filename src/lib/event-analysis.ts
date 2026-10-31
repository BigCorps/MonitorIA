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
import {eventTypeLabel} from "./event-labels";

export const EVENT_REVIEW_CONFIDENCE_THRESHOLD = 0.35;
export const CHILD_SAFETY_REVIEW_THRESHOLD = 0.6;
const UNCONFIRMED_HEADLINE = "Análise visual inconclusiva";
const UNCONFIRMED_SUMMARY = "Não foi possível confirmar o acontecimento. É necessária revisão das imagens.";

/** A zero-confidence claim is uncertainty, never evidence of an occurrence or
 * evidence that nothing happened. This projection never mutates the original
 * provider input or adds a new copy/retention of that input. */
function isZeroConfidenceEventClaim(event: AnalyzedEvent): boolean {
  return event.confidence === 0 && event.primaryEventType !== "no_relevant_change";
}

function containsRemovalAssertion(text: string): boolean {
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  // Explicit assertions only, not generic pickup vocabulary such as "retirada
  // de pedidos". This is a bounded vocabulary, not semantic proof or an LLM.
  // A bare verb ("removeu o cadeado e abriu a porta", "retirou o pedido") is
  // not a removal claim: verbs only count with an explicit object noun.
  return /\b(?:object_removed|objeto_removido|(?:objeto|item|produto|caixa|pacote|equipamento)s?\s+(?:(?:foi|foram)\s+)?(?:retirad[oa]s?|removid[oa]s?)|(?:retirada|remocao)\s+(?:(?:de|do|da|dos|das)\s+)?(?:objeto|item|produto|caixa|pacote|equipamento)s?|(?:retirou|removeu|removed|removes)\s+(?:(?:o|a|os|as|um|uma|the|an?)\s+)?(?:objeto|item|produto|caixa|pacote|equipamento|object|product|box|package)s?)\b/.test(normalized);
}

function isRemovalState(observation: VisualStateObservation): boolean {
  return observation.observedState === "absent" && observation.previousVisibleState === "present" ||
    containsRemovalAssertion([observation.description, ...observation.limitations].join(" "));
}

function hasUnverifiedRemovalClaim(event: AnalyzedEvent): boolean {
  // These fields are model claims, not references to verifiable before/after
  // evidence. The current contract cannot establish a confirmed removal.
  return event.primaryEventType === "object_removed" ||
    containsRemovalAssertion(event.headline + " " + event.summary) ||
    event.observations.some(observation => observation.type === "object_removed" || containsRemovalAssertion(observation.description)) ||
    event.objects.some(object => object.state === "removed" || containsRemovalAssertion(object.label)) ||
    // Match the existing generated-headline vocabulary as well as alert tags.
    event.tags.some(tag => /object_removed|objeto_removido|retirada/i.test(tag)) ||
    event.stateObservations.some(isRemovalState) ||
    event.sessionSignals.some(signal => containsRemovalAssertion(signal.description + " " + (signal.objectLabel ?? ""))) ||
    event.entityRelations.some(relation => relation.relationType === "removes" || containsRemovalAssertion(relation.description)) ||
    event.sceneComplexity.notes.some(containsRemovalAssertion);
}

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
  const removalUnverified = hasUnverifiedRemovalClaim(event);
  if (event.primaryEventType === "no_relevant_change") {
    if (!removalUnverified) return event;
    // Contradictory secondary claims cannot promote an absence classification
    // into an occurrence or a review queue. Preserve that original disposition.
    return withoutRemovalClaims(event, false);
  }
  if (removalUnverified && event.primaryEventType !== "object_removed" && event.confidence > 0) {
    // An unconfirmed secondary removal must not erase independent people,
    // vehicles or other primary activity. Keep those claims and their score.
    return applyConfidenceReviewGuard(withoutRemovalClaims(event, true));
  }

  // A paid checkpoint can already contain this safe projection. Do not invent
  // a new claim about the original provider's confidence on recovery.
  if (event.primaryEventType === "other" && event.confidence === 0 && event.requiresReview &&
      event.headline === UNCONFIRMED_HEADLINE && event.summary === UNCONFIRMED_SUMMARY &&
      !removalUnverified && event.tags.includes("unconfirmed_event") &&
      event.reviewReasons.includes("event_claim_unconfirmed") &&
      event.reviewReasons.includes("removal_evidence_unverified")) {
    // Removal projection below: independent claims were kept on purpose.
    return event;
  }
  if (event.primaryEventType === "other" && event.confidence === 0 && event.requiresReview &&
      event.headline === UNCONFIRMED_HEADLINE && event.summary === UNCONFIRMED_SUMMARY &&
      event.tags.length === 1 && event.tags[0] === "unconfirmed_event" &&
      event.reviewReasons.includes("event_claim_unconfirmed") &&
      [event.observations, event.people, event.vehicles, event.objects,
        event.stateObservations, event.sessionSignals, event.entityRelations, event.zoneIds].every(values => values.length === 0) &&
      event.sceneComplexity.visiblePersonCount === 0 && event.sceneComplexity.visibleVehicleCount === 0 &&
      event.sceneComplexity.simultaneousActionCount === 0 && event.sceneComplexity.confidence === 0 &&
      event.sceneComplexity.notes.length === 0 && event.sceneComplexity.actionAssignmentConfidence === 0) {
    return event;
  }

  if (event.confidence >= EVENT_REVIEW_CONFIDENCE_THRESHOLD && !removalUnverified) {
    return event;
  }

  const reviewReasons = uniqueReviewReasons([
    ...event.reviewReasons,
    ...(event.confidence < EVENT_REVIEW_CONFIDENCE_THRESHOLD ? ["low_event_confidence"] : []),
    ...(event.confidence === 0
      ? ["zero_event_confidence"]
      : []),
    ...(removalUnverified ? ["removal_evidence_unverified"] : []),
  ]);

  if (event.primaryEventType === "object_removed" && event.confidence > 0) {
    // The removal classification is unverified, but door/equipment states,
    // restricted-access signals, people and vehicles carry their own scores
    // and feed independent avisos (abertura, acesso restrito). Keep them.
    const independent = withoutRemovalClaims(event, true);
    return AnalyzedEventSchema.parse({
      ...independent,
      primaryEventType: "other",
      headline: UNCONFIRMED_HEADLINE,
      summary: UNCONFIRMED_SUMMARY,
      tags: uniqueTags([...independent.tags, "unconfirmed_event"]),
      confidence: 0,
      requiresReview: true,
      reviewReasons: uniqueReviewReasons([...reviewReasons, "event_claim_unconfirmed"]),
    });
  }

  if (isZeroConfidenceEventClaim(event) || removalUnverified) {
    return AnalyzedEventSchema.parse({
      ...event,
      primaryEventType: "other",
      headline: UNCONFIRMED_HEADLINE,
      summary: UNCONFIRMED_SUMMARY,
      observations: [],
      people: [],
      vehicles: [],
      objects: [],
      stateObservations: [],
      sessionSignals: [],
      entityRelations: [],
      sceneComplexity: {...EmptySceneComplexity, notes: []},
      zoneIds: [],
      tags: ["unconfirmed_event"],
      confidence: 0,
      requiresReview: true,
      reviewReasons: uniqueReviewReasons([...reviewReasons, "event_claim_unconfirmed"]),
    });
  }

  return AnalyzedEventSchema.parse({
    ...event,
    requiresReview: true,
    reviewReasons,
  });
}

function withoutRemovalClaims(event: AnalyzedEvent, review: boolean): AnalyzedEvent {
  return AnalyzedEventSchema.parse({
    ...event,
    headline: event.primaryEventType === "no_relevant_change"
      ? "Sem mudança visual confirmada" : eventTypeLabel(event.primaryEventType),
    summary: event.primaryEventType === "no_relevant_change"
      ? "A análise não confirmou um acontecimento relevante."
      : "Confira o acontecimento nas imagens. Detalhes sem confirmação foram desconsiderados.",
    observations: event.observations.filter(observation => observation.type !== "object_removed" && !containsRemovalAssertion(observation.description)),
    objects: event.objects.filter(object => object.state !== "removed" && !containsRemovalAssertion(object.label)),
    stateObservations: event.stateObservations.filter(observation => !isRemovalState(observation)),
    sessionSignals: event.sessionSignals.filter(signal => !containsRemovalAssertion(signal.description + " " + (signal.objectLabel ?? ""))),
    entityRelations: event.entityRelations.filter(relation => relation.relationType !== "removes" && !containsRemovalAssertion(relation.description)),
    sceneComplexity: {...event.sceneComplexity, notes: event.sceneComplexity.notes.filter(note => !containsRemovalAssertion(note))},
    // The legacy generated-headline mapper also interprets any 'retirada'
    // tag as removal. Strip that alias, without downgrading the primary event.
    tags: event.tags.filter(tag => !/object_removed|objeto_removido|retirada/i.test(tag)),
    requiresReview: review ? true : event.requiresReview,
    reviewReasons: review ? uniqueReviewReasons([...event.reviewReasons, "removal_evidence_unverified"]) : event.reviewReasons,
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

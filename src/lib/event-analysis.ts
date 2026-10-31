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
const UNCONFIRMED_HEADLINE = "Análise visual inconclusiva";
const UNCONFIRMED_SUMMARY = "Não foi possível confirmar o acontecimento. É necessária revisão das imagens.";

/** A zero-confidence claim is uncertainty, never evidence of an occurrence or
 * evidence that nothing happened. This projection never mutates the original
 * provider input or adds a new copy/retention of that input. */
function isZeroConfidenceEventClaim(event: AnalyzedEvent): boolean {
  return event.confidence === 0 && event.primaryEventType !== "no_relevant_change";
}

function hasUnverifiedRemovalClaim(event: AnalyzedEvent): boolean {
  // These fields are model claims, not references to verifiable before/after
  // evidence. The current contract cannot establish a confirmed removal.
  return event.primaryEventType === "object_removed" ||
    event.observations.some(observation => observation.type === "object_removed") ||
    event.objects.some(object => object.state === "removed") ||
    // Match the existing generated-headline vocabulary as well as alert tags.
    event.tags.some(tag => /object_removed|objeto_removido|retirada/i.test(tag));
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
  if (event.primaryEventType === "no_relevant_change") {
    return event;
  }

  // A paid checkpoint can already contain this safe projection. Do not invent
  // a new claim about the original provider's confidence on recovery.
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

  const removalUnverified = hasUnverifiedRemovalClaim(event);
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

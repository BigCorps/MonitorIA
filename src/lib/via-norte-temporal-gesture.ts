/**
 * Via Norte: zero-extra-call temporal evidence gate. This is NOT an
 * independent hand/object computer-vision tracker. It requires a temporal
 * sequence supported by structured observations/relations from the model;
 * speculative titles, spatial proximity and static merchandise never count.
 */
export type GestureKind = "consumption" | "opening" | "concealment";
export type GestureDecision = {
  status: "confirmed" | "unverified" | "irrelevant";
  kind: GestureKind | null;
  reason: string;
  evidenceOffsets: number[];
};

export type GestureFrame = {
  label: "start" | "peak" | "end" | "extra";
  capturedAt: string;
};

export type GestureObservation = {
  description: string;
  offsetSeconds: number;
  confidence: number;
};

export type GestureRelation = {
  relationType: string;
  subjectType: string;
  subjectTrackId: string;
  objectType: string | null;
  objectTrackId: string | null;
  description: string;
  offsetSeconds: number;
  confidence: number;
};

export type GestureActor = { localTrackId: string | null; confidence: number };
export type GestureObject = { localTrackId: string | null; confidence: number };

export type GestureEvidenceInput = {
  frames: readonly GestureFrame[];
  observations: readonly GestureObservation[];
  entityRelations: readonly GestureRelation[];
  people: readonly GestureActor[];
  objects: readonly GestureObject[];
};

function norm(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const product = /\b(produt|mercador|item|embalag|pacot|aliment|comid|bebid|garraf|lacre|lata\b|refrigerant|suco|agua|liquid|lanch|biscoit|salgad|chocolat)/;
const consumer = /\b(pessoa|cliente|homem|mulher|funcionario|colaborador|alguem|mao|maos)\b/;
const uncertain = /\b(sem evidencia|nao ha evidencia|nenhuma evidencia|sem sinais|sem indicio|nao foi possivel|possivel|possivelmente|provavel|provavelmente|potencial|potencialmente|parece|parecem|suposto|supostamente|talvez|poderia|sem confirmacao|nao confirmado|nao observad)\b/;
const consumption = /\b(consumiu|consumindo|consome|ingeriu|ingerindo|ingere|comeu|comendo|comia|bebeu|bebendo|bebia|tomando|tomou|provou)\b/;
const opening = /\b(abriu|abrindo|abre|abriram|desembalou|desembalando|violou|violando|rasgou|rasgando|rompeu|rompendo)\b/;
const hiding = /\b(escondeu|escondendo|esconde|ocultou|ocultando|oculta)\b/;
const placing = /\b(coloca|colocou|colocando|colocado|colocada|guarda|guardou|guardando|guardado|guardada|insere|inseriu|inserindo|introduz|introduziu|introduzindo|enfia|enfiou|enfiando|transfere|transferiu|transferindo|poe|pos|puseram)\b/;
const personalContainer = /\b(bolsa|mochila|ecobag|capacete|sacola pessoal|carrinho de bebe|carrinho infantil|roupa|corpo)\b/;
const destination = /\b(dentro|na|no|em|para|sob|debaixo|embaixo|junto ao)\b.{0,60}\b(bolsa|mochila|ecobag|capacete|sacola pessoal|carrinho de bebe|carrinho infantil|roupa|corpo)\b/;
const pickup = /\b(pega|pegou|pegando|retira|retirou|retirando|segura|segurou|segurando|apanha|apanhou|recolhe|recolheu|na mao|nas maos|com a mao|com as maos)\b/;

function directAction(raw: string): GestureKind | null {
  const text = norm(raw);
  if (!consumer.test(text) || !product.test(text) || uncertain.test(text)) return null;
  if ((hiding.test(text) && personalContainer.test(text)) ||
      (placing.test(text) && destination.test(text))) return "concealment";
  if (opening.test(text) && /\b(embalag|pacot|lacre|garraf|lata\b|produt)/.test(text)) return "opening";
  if (consumption.test(text)) return "consumption";
  return null;
}

function isPickup(raw: string): boolean {
  const text = norm(raw);
  return consumer.test(text) && product.test(text) &&
    pickup.test(text) && !uncertain.test(text);
}

function usableFrameSpan(frames: readonly GestureFrame[]): number | null {
  const times = frames.map(f => Date.parse(f.capturedAt))
    .filter((v) => Number.isFinite(v)).sort((a,b) => a-b);
  const differentTimes = [...new Set(times)];
  if (differentTimes.length < 3 ||
      differentTimes[differentTimes.length-1] - differentTimes[0] < 4000) return null;
  return (differentTimes[differentTimes.length-1] - differentTimes[0]) / 1000;
}

function trackedObjects(input: GestureEvidenceInput) {
  const people = input.people.filter(p => p.localTrackId && p.confidence >= 0.65);
  const objects = input.objects.filter(o => o.localTrackId && o.confidence >= 0.65);
  return { people, objects };
}

export function assessViaNorteGesture(input: GestureEvidenceInput): GestureDecision {
  const span = usableFrameSpan(input.frames);
  if (span === null) {
    return { status: "unverified", kind: null, reason: "insufficient_temporal_frames", evidenceOffsets: [] };
  }

  const candidates = input.observations
    .filter(o => o.confidence >= 0.72 && Number.isFinite(o.offsetSeconds) &&
      o.offsetSeconds >= 0 && o.offsetSeconds <= span + 2)
    .map(o => ({ ...o, kind: directAction(o.description) }))
    .filter((o): o is GestureObservation & {kind: GestureKind} => o.kind !== null);
  if (candidates.length === 0) {
    return { status: "irrelevant", kind: null, reason: "no_observed_target_action", evidenceOffsets: [] };
  }

  const {people,objects} = trackedObjects(input);
  // Same-frame proximity or a model-generated title do not confirm a gesture.
  // When multiple people or products are present, require an explicit linked
  // relation to avoid attributing one person's action to another.
  for (const candidate of candidates) {
    const relations = input.entityRelations.filter(r =>
      r.confidence >= 0.75 &&
      r.subjectType === "person" && r.objectType === "object" &&
      people.some(p => p.localTrackId === r.subjectTrackId) &&
      objects.some(o => o.localTrackId === r.objectTrackId) &&
      Number.isFinite(r.offsetSeconds) && r.offsetSeconds >= 0 &&
      r.offsetSeconds <= span + 2 &&
      directAction(r.description) === candidate.kind &&
      (candidate.kind === "opening" ? r.relationType === "opens" :
       candidate.kind === "concealment" ? r.relationType === "places" :
       ["interacts_with","carries"].includes(r.relationType))
    );
    if (relations.length > 0) {
      return {
        status: "confirmed", kind: candidate.kind,
        reason: "linked_person_product_action",
        evidenceOffsets: [candidate.offsetSeconds, relations[0].offsetSeconds],
      };
    }

    const earlierPickups = input.observations.filter(o =>
      o.confidence >= 0.70 && Number.isFinite(o.offsetSeconds) &&
      o.offsetSeconds >= 0 &&
      candidate.offsetSeconds - o.offsetSeconds >= 2 &&
      isPickup(o.description)
    );
    // No unlinked multi-person/multi-product matches in crowded scenes.
    if (earlierPickups.length > 0 && people.length === 1 && objects.length === 1) {
      return {
        status: "confirmed", kind: candidate.kind,
        reason: "same_actor_object_temporal_sequence",
        evidenceOffsets: [earlierPickups[0].offsetSeconds, candidate.offsetSeconds],
      };
    }
  }

  return {
    status: "unverified",
    kind: candidates[0].kind,
    reason: "missing_temporal_actor_object_corroboration",
    evidenceOffsets: candidates.map(c => c.offsetSeconds),
  };
}

/** Prefer start, peak, end from existing Agent frames; no extra image capture. */
export function selectViaNorteTemporalFrames<T extends GestureFrame>(frames: readonly T[]): T[] {
  const sorted = [...frames].sort((a,b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  if (sorted.length <= 3) return sorted;
  const chosen = [
    sorted.find(f => f.label === "start") ?? sorted[0],
    sorted.find(f => f.label === "peak") ?? sorted[Math.floor((sorted.length-1)/2)],
    sorted.find(f => f.label === "end") ?? sorted[sorted.length-1],
  ];
  const unique = [...new Set(chosen)];
  for (const f of [sorted[0],sorted[Math.floor(sorted.length/2)],sorted[sorted.length-1],...sorted]) {
    if (unique.length === 3) break;
    if (!unique.includes(f)) unique.push(f);
  }
  return unique.sort((a,b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
}

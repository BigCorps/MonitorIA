import { embeddingQueryAge, projectEmbeddingQuery, projectEmbeddingSource } from "./embedding-v3";

/** Offline evaluator mirrors SQL gates. Product enforcement lives in the RLS RPC. */
export type SemanticScene = {
  text: string; type: string; age: string | null; ageConfidence?: number;
  vehicleTypes?: string[];
};
export function semanticCompatible(query: string, scene: SemanticScene, ageFilter: string | null = null): boolean {
  const projection = projectEmbeddingQuery(query);
  if (!projection) return false;
  const age = embeddingQueryAge(query);
  if (age && ageFilter !== age) return false;
  if (ageFilter && (scene.age !== ageFilter || (scene.ageConfidence ?? 0) < 0.6)) return false;
  const required = projection.split(" ").slice(1);
  const present = new Set(projectEmbeddingSource(scene.text, scene.type).split(" "));
  if (!required.every(concept => concept === "pessoa" && ageFilter !== null || present.has(concept))) return false;
  if (required.includes("entrar") && !["person_entered","person_entry","vehicle_entered","vehicle_entry"].includes(scene.type)) return false;
  if (required.includes("retirada") && scene.type !== "object_removed") return false;
  // A removed object can mention its former location; lexical evidence stays
  // available, but an unqualified object-at-location query must not gain a
  // semantic presence match from that mention alone.
  if (scene.type === "object_removed" && !required.includes("retirada") &&
    required.some(c => ["pacote","objeto"].includes(c)) &&
    required.some(c => ["entrada","porta","balcao"].includes(c))) return false;
  if (required.includes("presenca") && ["object_removed", "person_exited", "vehicle_exited"].includes(scene.type)) return false;
  if (required.includes("saida") && !["person_exited", "person_exit", "vehicle_exited", "vehicle_exit"].includes(scene.type)) return false;
  const vehicles: Record<string, string> = { carro: "car", moto: "motorcycle", bicicleta: "bicycle", caminhao: "truck" };
  return required.filter(concept => vehicles[concept]).every(concept => scene.vehicleTypes?.includes(vehicles[concept]));
}

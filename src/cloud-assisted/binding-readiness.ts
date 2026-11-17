import { z } from "zod";

/**
 * Decide se o operador pode confirmar o vínculo. O UUID da câmera vem SOMENTE
 * do banco (RPC cloud_assisted_binding_candidate, mesmas regras do bind): o
 * Agent 1.0.6 pode reportar connected=1 com connectedCameraIds=[]. Dados da VM
 * servem só como evidência e, se divergirem do banco, bloqueiam.
 */
const uuid = z.string().uuid();
export const bindingCandidateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), agentId: uuid, cameraId: uuid, installationId: uuid }).strict(),
  z.object({ status: z.enum(["not_prepared", "agent_not_paired", "agent_mismatch"]) }).strict(),
  z.object({ status: z.literal("camera_not_registered"), agentId: uuid }).strict(),
  z.object({ status: z.literal("ambiguous_cameras"), agentId: uuid, cameraCount: z.number().int().min(2) }).strict(),
]);
export type BindingCandidate = z.infer<typeof bindingCandidateSchema>;

type Evidence = {
  isolatedFirewall: boolean; persistentMount: boolean; ipc: boolean; backendTls: boolean;
  paired?: boolean | null; camerasRunning?: number | null;
};
type VmResult = { installationId?: string; agentId?: string; cameraId?: string; connectedCameras?: number; verification?: Evidence };

export const BINDING_BLOCK_REASON: Record<string, string> = {
  not_prepared: "Instalação ainda não preparada.",
  agent_not_paired: "Agent ainda não pareado com o código desta instalação.",
  agent_mismatch: "Agent diferente do registrado nesta instalação.",
  camera_not_registered: "Câmera ainda não cadastrada por este Agent.",
  ambiguous_cameras: "Mais de uma câmera neste Agent: revisar manualmente.",
  vm_evidence_missing: "Faça “Verificar imagem” com sucesso antes do vínculo.",
  vm_mismatch: "Dados da VM divergem do cadastro: não vincular.",
  state: "O pedido não está aguardando vínculo.",
};

export function bindingReadiness(input: {
  state: string;
  candidate: unknown;
  provisioned?: VmResult;
  verified?: VmResult;
}): { ok: true; agentId: string; cameraId: string } | { ok: false; reason: string } {
  if (input.state !== "conectando") return { ok: false, reason: "state" };
  const parsed = bindingCandidateSchema.safeParse(input.candidate);
  if (!parsed.success) return { ok: false, reason: "not_prepared" };
  const candidate = parsed.data;
  if (candidate.status !== "ready") return { ok: false, reason: candidate.status };
  const evidence = input.verified?.verification;
  const received = (input.verified?.connectedCameras ?? 0) > 0 || (evidence?.camerasRunning ?? 0) > 0;
  if (!evidence || !evidence.isolatedFirewall || !evidence.persistentMount || !evidence.ipc || !evidence.backendTls || !received) {
    return { ok: false, reason: "vm_evidence_missing" };
  }
  const conflicts = [
    [input.provisioned?.agentId, candidate.agentId],
    [input.verified?.cameraId, candidate.cameraId],
    [input.verified?.installationId, candidate.installationId],
    [input.provisioned?.installationId, candidate.installationId],
  ].some(([vm, db]) => vm !== undefined && vm !== db);
  if (conflicts) return { ok: false, reason: "vm_mismatch" };
  return { ok: true, agentId: candidate.agentId, cameraId: candidate.cameraId };
}

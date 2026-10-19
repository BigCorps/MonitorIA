/**
 * A integração não altera o monitoramento normal de organizações sem PDV.
 * "Credenciais salvas" ou "câmera em rascunho" sozinhas NÃO significam conexão ativa.
 *
 * Não recebe segredos, eventos ou dados de outras organizações.
 */
export type PdvMonitoringCandidate = Readonly<{
  requestedOrganizationId: string;
  connectionOrganizationId: string | null;
  credentialStatus: string | null;
  branchCode: string;
  terminalId: string;
  cameraId: string;
  bindingOrganizationId: string;
  bindingStatus: string;
  checkpointStatus: string | null;
  budgetEnabled: boolean;
  allowedTerminal: boolean;
  featureEnabled: boolean;
}>;

export type PdvMonitoringVisibility = "normal" | "connected";

export function pdvMonitoringVisibility(input: PdvMonitoringCandidate): PdvMonitoringVisibility {
  if (!input.featureEnabled ||
      !input.requestedOrganizationId ||
      input.connectionOrganizationId !== input.requestedOrganizationId ||
      input.bindingOrganizationId !== input.requestedOrganizationId ||
      input.credentialStatus !== "paused" ||
      input.bindingStatus !== "draft" ||
      input.checkpointStatus !== "enabled" ||
      input.budgetEnabled !== true ||
      input.allowedTerminal !== true ||
      !/^[1-9]\d{0,9}$/.test(input.branchCode) ||
      !/^[A-Fa-f0-9]{12}$/.test(input.terminalId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.cameraId)
  ) return "normal";
  return "connected";
}

export type PdvCameraPairing = Readonly<{
  pairingStatus: string | null;
  cameraStatus: string | null;
  operationalAccessEnabled: boolean;
  monitoringAllowed: boolean;
  lastSeenAt: string | null;
  nowIso: string;
}>;

/** Apenas a captura ativa pode disparar o início da consulta; histórico é separado. */
export function pdvMayStartWithCamera(
  visibility: PdvMonitoringVisibility,
  camera: PdvCameraPairing,
): boolean {
  return visibility === "connected" &&
    camera.pairingStatus === "paired" &&
    camera.cameraStatus === "online" &&
    camera.operationalAccessEnabled &&
    camera.monitoringAllowed &&
    camera.lastSeenAt!==null &&
    Number.isFinite(Date.parse(camera.lastSeenAt)) &&
    Number.isFinite(Date.parse(camera.nowIso)) &&
    Date.parse(camera.lastSeenAt)<=Date.parse(camera.nowIso)+30_000 &&
    Date.parse(camera.nowIso)-Date.parse(camera.lastSeenAt)<180_000;
}

/** Em caso de duas câmeras mapeadas ao mesmo caixa, falhar fechado. */
export function uniquePdvTerminalCameraKeys<T extends Readonly<{
  cameraId: string; branchCode: string; terminalId: string;
}>>(bindings: readonly T[]): T[] {
  const counts = new Map<string, number>();
  for (const binding of bindings) {
    const key = [binding.branchCode,binding.terminalId.toUpperCase()].join(":");
    counts.set(key,(counts.get(key)??0)+1);
  }
  return bindings.filter(binding=>
    counts.get([binding.branchCode,binding.terminalId.toUpperCase()].join(":"))===1);
}

export type PdvPilotReadinessInput = Readonly<{
  schemaAvailable: boolean; privateEvidence: boolean; backendEnabled: boolean;
  organizationEnabled: boolean; authorizedCameras: number; providerConfigured: boolean;
  lastAcceptedAt: string | null;
}>;
/** Readiness for a controlled diagnostic test is separate from proof of correct
 * product counting, payment, complete coverage or a signed Windows package. */
export function assessPdvPilotReadiness(input: PdvPilotReadinessInput) {
  const checks = [
    {code: "schema", label: "Preparação do processamento", ready: input.schemaAvailable},
    {code: "evidence", label: "Evidências privadas", ready: input.privateEvidence},
    {code: "backend", label: "Processamento habilitado", ready: input.backendEnabled},
    {code: "organization", label: "Organização autorizada para o piloto", ready: input.organizationEnabled},
    {code: "camera", label: "Câmera vinculada e autorizada", ready: Number.isSafeInteger(input.authorizedCameras) && input.authorizedCameras > 0},
    {code: "provider", label: "Provedor de análise configurado", ready: input.providerConfigured},
  ];
  const readyForControlledCapture = checks.every(c => c.ready);
  return {version: 1, diagnosticOnly: true, readyForControlledCapture,
    automaticReconciliationReady: false, signedPackageVerified: false,
    providerConnectionVerified: false, checks,
    lastAcceptedAt: input.lastAcceptedAt && Number.isFinite(Date.parse(input.lastAcceptedAt)) ? new Date(input.lastAcceptedAt).toISOString() : null};
}

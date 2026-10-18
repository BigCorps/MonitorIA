/** Type-safe import surface for the standalone Node.js release verifier. */
export declare function verifyMonitoriaV104Release(
  root: string,
  publicKeyPath: string,
  trustedFingerprint: string,
): Promise<{ verifiedArtifacts: number; trustedFingerprint: string }>;

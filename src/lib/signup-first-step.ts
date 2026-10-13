/**
 * The business category is optional and used only as onboarding context.
 * The only required step-one answer is the camera count.
 */
export function signupFirstStepReady(cameraCount: string): boolean {
  const value = cameraCount.trim();
  if (!/^\d+$/.test(value)) return false;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 1 && count <= 64;
}

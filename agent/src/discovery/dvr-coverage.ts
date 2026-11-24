/**
 * ONVIF on many DVRs returns only one usable profile even when multiple
 * physical channels are configured. A single valid ONVIF image must not
 * silently stop RTSP probing when the user requested additional channels.
 * This function decides whether the Agent can safely skip the bounded
 * fallback scan (which itself stops after repeated blank/duplicate streams).
 */
export function onvifCoversRequestedChannels(
  validatedChannelCount: number,
  enumeratedSourceCount: number,
  requestedChannelCount: number,
): boolean {
  if (!Number.isInteger(validatedChannelCount) || validatedChannelCount < 1) return false;
  const knownSources = Math.max(1, Math.min(64, enumeratedSourceCount || 1));
  const requested = Math.max(1, Math.min(64, requestedChannelCount || 1));
  return validatedChannelCount >= knownSources && validatedChannelCount >= requested;
}

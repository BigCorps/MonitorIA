/** Canonical VIP trial-time scope. Never trust dates supplied by the browser.
 * A VIP trial's capture window is fixed when the 60-minute capture closes.
 * Its exploration period only determines how long the client may ask.
 */
export type VipPilotCapture = {
  fromIso: string;
  toIso: string;
  trialId: string;
};

export function boundedVipPilotWindow(input: {
  captureStartedAt: string;
  captureEndsAt: string;
  now: Date;
  requested: { fromIso: string; toIso: string } | null;
}): { fromIso: string; toIso: string; wasClamped: boolean } {
  const start = Date.parse(input.captureStartedAt);
  const finish = Math.min(Date.parse(input.captureEndsAt), input.now.getTime());
  if (!Number.isFinite(start) || !Number.isFinite(finish) || finish <= start) {
    throw new Error("vip_pilot_capture_window_unavailable");
  }
  const proposedStart = input.requested ? Date.parse(input.requested.fromIso) : start;
  const proposedFinish = input.requested ? Date.parse(input.requested.toIso) : finish;
  if (!Number.isFinite(proposedStart) || !Number.isFinite(proposedFinish) || proposedStart >= proposedFinish) {
    throw new Error("vip_pilot_requested_window_invalid");
  }
  const from = Math.max(start, proposedStart);
  const to = Math.min(finish, proposedFinish);
  if (from >= to) {
    throw new Error("vip_pilot_requested_window_outside_capture");
  }
  return {
    fromIso: new Date(from).toISOString(),
    toIso: new Date(to).toISOString(),
    wasClamped: from !== proposedStart || to !== proposedFinish,
  };
}

export function vipPilotAnchorNow(captureEndsAt: string, now: Date): Date {
  const end = Date.parse(captureEndsAt);
  if (!Number.isFinite(end)) throw new Error("vip_pilot_capture_window_unavailable");
  return new Date(Math.min(end, now.getTime()));
}

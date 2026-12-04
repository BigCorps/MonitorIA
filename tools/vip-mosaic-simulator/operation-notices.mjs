/** Report observed state only. A missing heartbeat cannot explain why Windows stopped talking. */
export function operationState(capture, monitor, transport, operation) {
  if (!transport?.paired) return "setup";
  if (transport.connection === "unavailable") return "connection";
  if (!operation?.requestedRevision) return "setup";
  if (operation.authorization === "unavailable" || monitor?.authorizationIssue === "expired") return "authorization";
  if (!capture?.ready) return "capture";
  if (monitor?.reconfirm || operation.issue === "reference_missing" || operation.issue === "source_changed") return "review";
  if (monitor?.processingFailed || monitor?.failed) return "processing";
  if (monitor?.pendingBatches > 0 && monitor.deliveryFailed) return "pending";
  if (monitor?.observing) return monitor.cameraSamples?.some(({ status }) => status !== "available") ? "partial" : "active";
  return "waiting";
}

export function createOperationNotices(send, clock = Date.now, graceMs = 60_000) {
  let observed;
  let since = 0;
  let published;
  return (state) => {
    const now = clock();
    if (state !== observed) { observed = state; since = now; return; }
    if (now - since < (state === "active" ? 30_000 : graceMs) || published === state) return;
    if (state === "active" && published) send("recovered");
    else if (["connection", "capture", "review", "processing", "pending", "partial"].includes(state)) send(state);
    else return;
    published = state;
  };
}

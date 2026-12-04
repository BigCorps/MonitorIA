import { validSetupMap, validateSetupMapSource, storeSetupMap } from "../../agent/src/vip-mosaic/setup-map.ts";

export function createMosaicMapSync(capture) {
  let applied;
  let pending;
  let attemptedSource;

  function authorized(entry, source) {
    const state = capture.state();
    return !!entry && entry.source === source && entry.generation === state.generation &&
      entry.epoch === state.epoch && state.ready && entry.map.width === state.width && entry.map.height === state.height;
  }

  async function retainPrevious(source, fresh, signal) {
    if (!applied) return;
    if (!fresh || !authorized(applied, source) ||
        await validateSetupMapSource(applied.map, applied.reference, fresh, null, signal)) applied = undefined;
  }

  async function finish(client, source, signal) {
    let candidate = pending;
    if (!candidate) return;
    if (candidate.map && !authorized(candidate, source)) {
      pending = undefined;
      return;
    }
    try {
      if (candidate.map) {
        const fresh = await capture.authorizedSnapshot(signal);
        if (!fresh || !authorized(candidate, source) || !await capture.confirmSnapshot(fresh, signal)) return;
        const reason = await validateSetupMapSource(candidate.map, candidate.reference, fresh, applied?.map ?? null, signal);
        if (reason) {
          await retainPrevious(source, fresh, signal);
          candidate = pending = { ack: { result: "rejected", revision: candidate.map.revision, reason } };
        } else if (!authorized(candidate, source) || !await capture.confirmSnapshot(fresh, signal)) return;
      }
      signal.throwIfAborted();
      await client.installation.confirmSetupMap(source, candidate.ack, signal);
    } catch (error) {
      if (error?.message === "vip_setup_map_superseded" || error?.message === "vip_request_denied") pending = undefined;
      return;
    }
    if (candidate.map && authorized(candidate, source)) applied = candidate;
    pending = undefined;
  }

  return {
    current() {
      return authorized(applied, attemptedSource) ? applied.map : null;
    },
    async exchange(client, source, anchors, signal) {
      if (source !== attemptedSource) {
        attemptedSource = source;
        pending = undefined;
      }
      if (pending) { await finish(client, source, signal); return; }
      const map = await client.installation.readSetupMap(source, signal);
      if (!map) return;
      if (typeof map.revision !== "string") return;
      let reason = !validSetupMap(map) ? "invalid_geometry" : map.source !== source ? "source_changed" : null;
      const reference = anchors.get(map.previewId);
      const fresh = await capture.authorizedSnapshot(signal);
      if (!fresh) return;
      if (!reason) {
        reason = !reference ? "reference_missing"
          : await validateSetupMapSource(map, reference, fresh, applied?.map ?? null, signal);
      }
      if (!reason && fresh) {
        try { await storeSetupMap(client.root, map); }
        catch { reason = "storage_unavailable"; }
        if (!reason && !await capture.confirmSnapshot(fresh, signal)) return;
      }
      if (reason) await retainPrevious(source, fresh, signal);
      const revision = map.revision;
      pending = reason || !fresh
        ? { ack: { result: "rejected", revision, reason: reason ?? "source_changed" } }
        : { ack: { result: "applied", revision }, map, source, generation: fresh.generation, epoch: fresh.epoch, reference };
      await finish(client, source, signal);
    },
  };
}

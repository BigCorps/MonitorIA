import { validSetupMap, validateSetupMapSource, storeSetupMap, storeSetupReference, readSetupReference, retainedSetupSourcesMatch, pruneSetupReferences } from "../../agent/src/vip-mosaic/setup-map.ts";

export function createMosaicMapSync(capture) {
  let applied;
  let pending;
  let attemptedSource;
  let operationRequested = false;
  let activeMap = null;
  let referenceMissing = false;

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
          candidate = pending = { rejectedGroup: candidate.map.groupId, ack: { result: "rejected", revision: candidate.map.revision, reason } };
        } else if (!authorized(candidate, source) || !await capture.confirmSnapshot(fresh, signal)) return;
      }
      signal.throwIfAborted();
      await client.installation.confirmSetupMap(source, candidate.ack, signal);
    } catch (error) {
      if (error?.message === "vip_setup_map_superseded" || error?.message === "vip_request_denied") pending = undefined;
      return;
    }
    if (candidate.map && authorized(candidate, source)) {
      const prior = activeMap?.revision ?? applied?.map.revision;
      applied = candidate;
      await pruneSetupReferences(client.root,candidate.map.groupId,[candidate.map.revision,...(prior ? [prior] : [])]).catch(()=>undefined);
    }
    if (candidate.rejectedGroup) {
      const keep = [activeMap?.revision,applied?.map.revision].filter(Boolean);
      await pruneSetupReferences(client.root,candidate.rejectedGroup,keep).catch(()=>undefined);
    }
    pending = undefined;
  }

  return {
    current() {
      return authorized(applied, attemptedSource) ? applied.map : null;
    },
    operational() {
      return { operationRequested, referenceMissing, activeMap, entry: authorized(applied, attemptedSource) ? applied : null };
    },
    async exchange(client, source, anchors, signal) {
      if (source !== attemptedSource) {
        attemptedSource = source;
        pending = undefined;
      }
      if (pending) { await finish(client, source, signal); return; }
      const reply = await client.installation.readSetupState(source, signal);
      operationRequested = reply.operationRequested === true;
      activeMap = validSetupMap(reply.activeMap) ? reply.activeMap : null;
      const map = reply.map;
      if (!map && typeof reply.legacyGroup === "string" && client.readLayout) {
        const previous = await client.readLayout(reply.legacyGroup).catch(() => null);
        const fresh = await capture.authorizedSnapshot(signal);
        if (previous && fresh && previous.width * fresh.height === previous.height * fresh.width) {
          const legacy = { groupId: previous.groupId, revision: previous.revision, width: fresh.width, height: fresh.height,
            tiles: previous.tiles.map(({ cameraId, name, rect }) => ({ id: cameraId, name, rect, context: "" })) };
          await client.installation.offerLegacyLayout(source,legacy,signal);
        }
      }
      if (!map) {
        const candidate = reply.appliedMap;
        if (!operationRequested || !validSetupMap(candidate) ||
            applied?.map.revision === candidate.revision && authorized(applied, source)) return;
        const fresh = await capture.authorizedSnapshot(signal);
        if (!fresh) return;
        const data = await readSetupReference(client.root, candidate);
        const reference = data && { ...fresh, width: candidate.width, height: candidate.height, data };
        referenceMissing = !reference || !!await validateSetupMapSource(candidate, reference, fresh, null, signal);
        if (!referenceMissing && await capture.confirmSnapshot(fresh, signal)) {
          applied = { map: candidate, source, generation: fresh.generation, epoch: fresh.epoch, reference };
        }
        return;
      }
      if (typeof map.revision !== "string") return;
      let reason = !validSetupMap(map) ? "invalid_geometry" : map.source !== source ? "source_changed" : null;
      const reference = anchors.get(map.previewId);
      const fresh = await capture.authorizedSnapshot(signal);
      if (!fresh) return;
      if (!reason) {
        reason = !reference ? "reference_missing"
          : await validateSetupMapSource(map, reference, fresh, applied?.map ?? null, signal);
      }
      const previous = activeMap;
      if (!reason && previous && previous.revision !== map.revision && previous.tiles.some(({id})=>map.tiles.some((tile)=>tile.id===id))) {
        const old = await readSetupReference(client.root,previous);
        if (!old || !await retainedSetupSourcesMatch(previous,old,map,fresh,signal)) reason="identity_uncertain";
      }
      if (!reason && fresh) {
        try {
          await storeSetupMap(client.root, map);
          await storeSetupReference(client.root, map, reference.data);
        }
        catch { reason = "storage_unavailable"; }
        if (!reason && !await capture.confirmSnapshot(fresh, signal)) return;
      }
      if (reason) await retainPrevious(source, fresh, signal);
      const revision = map.revision;
      pending = reason || !fresh
        ? { rejectedGroup: typeof map.groupId === "string" ? map.groupId : null, ack: { result: "rejected", revision, reason: reason ?? "source_changed" } }
        : { ack: { result: "applied", revision }, map, source, generation: fresh.generation, epoch: fresh.epoch, reference };
      await finish(client, source, signal);
    },
  };
}

import path from "node:path";
import { readdir, readFile } from "node:fs/promises";

async function hasSealedEvidence(root, group, revision) {
  const directory = path.join(root,"monitoring",group,revision);
  const media = path.join(directory,"media");
  const entries = await readdir(path.join(directory,"mosaic-analysis")).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  });
  for (const item of entries) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i.test(item)) continue;
    const id = item.slice(0,-5);
    const marker = await readFile(path.join(media,id,"authorized"),"utf8").catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    if (marker === id) return true;
  }
  return false;
}

/** Drives only the group owned by this capture session. */
export function createMosaicAutonomousMonitor({ capture, mapSync, start, verify, preflight, session }) {
  let evidenceWidth;
  let evidenceHeight;
  let retryAt = 0;
  let failures = 0;
  async function stop() {
    const monitor = session.liveMonitor;
    if (!monitor) return;
    session.liveMonitor = null;
    capture.detach(monitor);
    await monitor.revoke().catch(() => undefined);
    session.operational.appliedRevision = null;
  }
  return async function reconcile(client, signal) {
    const { operationRequested, referenceMissing, activeMap, entry } = mapSync.operational();
    if (!operationRequested) return;
    const current = session.liveMonitor;
    if (current?.status().revoked) await stop();
    if (!entry) {
      session.operational.issue = referenceMissing ? "reference_missing" : "capture_not_ready";
      return;
    }
    if (performance.now() < retryAt) return;
    const { map, reference, source } = entry;
    const expectedRaster = capture.state();
    if (session.liveMonitor && session.operational.appliedRevision === map.revision &&
        (!expectedRaster.evidenceWidth || expectedRaster.evidenceWidth === evidenceWidth &&
          expectedRaster.evidenceHeight === evidenceHeight)) {
      session.operational.issue = null;
      return;
    }
    session.operational.requestedRevision = map.revision;
    let previousMonitor = null;
    let committed = false;
    try {
      const configuration = await client.installation.configuration(signal);
      session.operational.authorization = configuration.fixedPilotApproved ? "allowed" : "unavailable";
      if (!configuration.fixedPilotApproved) { session.operational.issue = "authorization_denied"; return; }
      const fresh = await capture.authorizedSnapshot(signal,true);
      if (!fresh || fresh.generation !== entry.generation || fresh.epoch !== entry.epoch ||
          !await capture.confirmSnapshot(fresh, signal) || !await verify(map, reference, fresh, signal)) {
        session.operational.issue = "source_changed";
        return;
      }
      await preflight?.();
      if (session.liveMonitor && !await session.liveMonitor.quiesce()) return;
      previousMonitor = session.liveMonitor;
      const previous = configuration.groups.find(({ id }) => id === map.groupId)?.revision ?? null;
      if (!session.liveMonitor && previous && previous !== map.revision &&
          await hasSealedEvidence(client.root,map.groupId,previous)) {
        const legacy = !activeMap && await client.readLayout?.(map.groupId);
        const oldMap = activeMap ?? (legacy ? { ...legacy, tiles: legacy.tiles.map(({cameraId,name,rect}) => ({id:cameraId,name,rect})) } : null);
        if (oldMap?.revision !== previous) {
          session.operational.issue = "map_unavailable";
          return;
        }
        const permission = await client.installation.checkOperationalStartup(map.groupId,previous,signal);
        if (permission.issue) return;
        // Resume sending sealed evidence without arming capture on an old map.
        const drain = await start(client,oldMap,fresh.evidence ?? fresh,previous,permission);
        session.liveMonitor = drain;
        await drain.quiesce();
        return;
      }
      if (!await client.installation.bindSetupMap(source, map.revision, signal)) {
        session.operational.issue = "authorization_denied";
        void previousMonitor?.resume().catch(() => undefined);
        return;
      }
      committed = true;
      await stop();
      const permission = await client.installation.checkOperationalStartup(map.groupId,map.revision,signal);
      if (permission.issue) { session.operational.issue = permission.issue; return; }
      const authorized = await capture.authorizedSnapshot(signal,true);
      if (!authorized || authorized.generation !== fresh.generation || authorized.epoch !== fresh.epoch ||
          !await verify(map, reference, authorized, signal)) return;
      const next = await start(client, map, authorized.evidence ?? authorized, previous, permission);
      if (!await capture.confirmSnapshot(authorized, signal) || !capture.attach(authorized.generation, next)) {
        await next.revoke();
        session.operational.issue = "capture_changed";
        return;
      }
      session.liveMonitor = next;
      evidenceWidth = (authorized.evidence ?? authorized).width;
      evidenceHeight = (authorized.evidence ?? authorized).height;
      session.operational.appliedRevision = map.revision;
      session.operational.issue = null;
      retryAt = 0;
      failures = 0;
    } catch (error) {
      if (!committed) void previousMonitor?.resume().catch(() => undefined);
      session.operational.issue = error?.message === "vip_backend_unavailable" ? "configuration_unavailable" : "processing_start_failed";
      retryAt = performance.now() + Math.min(30_000, 1_000 * 2 ** Math.min(++failures, 5));
    }
  };
}

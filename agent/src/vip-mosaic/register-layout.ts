import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { validateMosaicWindows, type MosaicRect } from "./layout.js";
import type { VipMosaicInstallation } from "./installation.js";

export type VipMosaicLayoutDraft = {
  groupId: string;
  revision: string;
  previousRevision: string | null;
  width: number;
  height: number;
  tiles: { cameraId: string; name: string; originalName: string | null; rect: MosaicRect }[];
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function parseDraft(data: unknown): VipMosaicLayoutDraft {
  try {
    const { groupId, revision, previousRevision, width, height, tiles } = data as VipMosaicLayoutDraft;
    if (![groupId, revision, ...(previousRevision === null ? [] : [previousRevision])].every(
      (id) => typeof id === "string" && UUID.test(id)) || !Array.isArray(tiles) || tiles.length < 1 || tiles.length > 64) {
      throw new Error("invalid");
    }
    const clean = tiles.map(({ cameraId, name, originalName, rect }) => {
      if (typeof cameraId !== "string" || !UUID.test(cameraId) || typeof name !== "string" ||
          !name.trim() || name.length > 120 || !(originalName === null || typeof originalName === "string" && originalName.length <= 120)) {
        throw new Error("invalid");
      }
      const { left, top, right, bottom } = rect;
      return { cameraId, name: name.trim(), originalName, rect: { left, top, right, bottom } };
    });
    // The draft records geometry only. A camera ID here has no authority as
    // source proof and must never be used to arm the observation pipeline.
    validateMosaicWindows([{ windowId: groupId, groupId, revision, width, height,
      tiles: clean.map(({ cameraId, rect }) => ({ cameraId, rect, sourceId: cameraId })) }]);
    return { groupId, revision, previousRevision, width, height, tiles: clean };
  } catch {
    throw new Error("invalid_vip_layout");
  }

}

export async function registerVipMosaicLayout(root: string, installation: VipMosaicInstallation, data: unknown) {
  const draft = parseDraft(data);
  const directory = path.join(root, "layouts", draft.groupId);
  const file = path.join(directory, draft.revision + ".json");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const content = JSON.stringify(draft);
  const temporary = path.join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: "wx", flush: true });
    await link(temporary, file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  } finally {
    await rm(temporary, { force: true });
  }
  if (await readFile(file, "utf8") !== content) throw new Error("vip_layout_conflict");

  // Commit on the server only after the local draft exists. On restart the
  // server's current revision determines which local draft is confirmed.
  await installation.registerGroup({ ...draft, cameraIds: draft.tiles.map(({ cameraId }) => cameraId) });
  return { groupId: draft.groupId, revision: draft.revision };
}

export async function readVipMosaicLayout(root: string, installation: VipMosaicInstallation, groupId: string) {
  if (typeof groupId !== "string" || !UUID.test(groupId)) throw new Error("invalid_vip_layout");
  const configuration = await installation.configuration();
  const group = configuration.groups.find(({ id }) => id === groupId);
  const authorized = new Set(configuration.cameras.map(({ id }) => id));
  if (!group || group.cameraIds.some((id) => !authorized.has(id))) throw new Error("vip_request_denied");

  const file = path.join(root, "layouts", group.id, group.revision + ".json");
  try {
    const layout = parseDraft(JSON.parse(await readFile(file, "utf8")));
    if (layout.groupId !== group.id || layout.revision !== group.revision ||
        layout.tiles.length !== group.cameraIds.length ||
        !layout.tiles.every(({ cameraId }, index) => cameraId === group.cameraIds[index])) throw new Error();
    return layout;
  } catch {
    throw new Error("vip_layout_missing");
  }
}

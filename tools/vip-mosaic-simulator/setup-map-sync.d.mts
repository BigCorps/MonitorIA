import type { VipMosaicInstallation } from "../../agent/src/vip-mosaic/installation.js";
import type { VipMosaicSetupMap } from "../../agent/src/vip-mosaic/setup-map-contract.js";
import type { AuthorizedCaptureSnapshot, createMosaicLocalCapture } from "./local-capture.mjs";

export function createMosaicMapSync(
  capture: Pick<ReturnType<typeof createMosaicLocalCapture>, "state" | "authorizedSnapshot" | "confirmSnapshot">
): {
  current(): VipMosaicSetupMap | null;
  exchange(client: { root: string; installation: VipMosaicInstallation }, source: string,
    anchors: ReadonlyMap<string, AuthorizedCaptureSnapshot>, signal: AbortSignal): Promise<void>;
};

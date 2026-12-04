import type { VipMosaicInstallation } from "../../agent/src/vip-mosaic/installation.js";
import type { VipMosaicSetupMap } from "../../agent/src/vip-mosaic/setup-map-contract.js";
import type { AuthorizedCaptureSnapshot, createMosaicLocalCapture } from "./local-capture.mjs";

export function createMosaicMapSync(
  capture: Pick<ReturnType<typeof createMosaicLocalCapture>, "state" | "authorizedSnapshot" | "confirmSnapshot">
): {
  current(): VipMosaicSetupMap | null;
  operational(): { operationRequested: boolean; referenceMissing: boolean; activeMap: VipMosaicSetupMap | null;
    entry: { map: VipMosaicSetupMap; reference: AuthorizedCaptureSnapshot; source: string; generation: number; epoch: number } | null };

  exchange(client: { root: string; installation: VipMosaicInstallation; readLayout?(group: string): Promise<import("../../agent/src/vip-mosaic/register-layout.js").VipMosaicLayoutDraft> }, source: string,
    anchors: ReadonlyMap<string, AuthorizedCaptureSnapshot>, signal: AbortSignal): Promise<void>;
};

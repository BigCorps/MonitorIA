import type { startFixedMosaicDesktop } from "../../agent/src/vip-mosaic/desktop-monitor.js";
import type { VipMosaicInstallation } from "../../agent/src/vip-mosaic/installation.js";
import type { VipMosaicLayoutDraft } from "../../agent/src/vip-mosaic/register-layout.js";
import type { VipMosaicSetupMap } from "../../agent/src/vip-mosaic/setup-map-contract.js";
import type { AuthorizedCaptureSnapshot, createMosaicLocalCapture } from "./local-capture.mjs";
import type { createMosaicMapSync } from "./setup-map-sync.mjs";

type Monitor = Awaited<ReturnType<typeof startFixedMosaicDesktop>>;
type Client = { root: string; installation: VipMosaicInstallation; readLayout?(group: string): Promise<VipMosaicLayoutDraft> };
export function createMosaicAutonomousMonitor(input: {
  capture: Pick<ReturnType<typeof createMosaicLocalCapture>, "state" | "authorizedSnapshot" | "confirmSnapshot"> & {
    attach(generation: number, monitor: Monitor): boolean;
    detach(monitor: Monitor): void;
  };
  preflight?: () => Promise<void>;
  mapSync: ReturnType<typeof createMosaicMapSync>;
  start(client: Client, map: VipMosaicSetupMap, frame: AuthorizedCaptureSnapshot, previous: string | null,
    permission: Awaited<ReturnType<VipMosaicInstallation["checkOperationalStartup"]>>): Promise<Monitor>;
  verify(map: VipMosaicSetupMap, reference: AuthorizedCaptureSnapshot, fresh: AuthorizedCaptureSnapshot, signal: AbortSignal): Promise<boolean>;
  session: { liveMonitor: Monitor | null; operational: {
    authorization: string; issue: string | null; requestedRevision: string | null; appliedRevision: string | null;
  } };
}): (client: Client, signal: AbortSignal) => Promise<void>;

import type { VipMosaicInstallation } from "../../agent/src/vip-mosaic/installation.js";
import type { SetupReport, StartupIssue } from "../../agent/src/vip-mosaic/setup-contract.js";
import type { AuthorizedCaptureSnapshot, createMosaicLocalCapture } from "./local-capture.mjs";

type Metrics = Pick<SetupReport, "requestedRevision" | "appliedRevision" | "segmentsStarted" | "segmentsCompleted" |
  "clipsRendered" | "pendingBatches" | "eventsDelivered" | "lastDeliveryAtMs" | "errors"> & {
  authorization: SetupReport["operationalAuthorization"];
  issue: StartupIssue | null;
  processed: number;
  dropped: number;
};

export function createMosaicSetupRuntime(options: {
  open: () => Promise<{ root: string; installation: VipMosaicInstallation }>;
  capture?: Pick<ReturnType<typeof createMosaicLocalCapture>, "state" | "authorizedSnapshot" | "confirmSnapshot">;
  operational: () => Metrics;
  encode: (frame: AuthorizedCaptureSnapshot) => Promise<Buffer>;
  mapSync?: ReturnType<typeof import("./setup-map-sync.mjs").createMosaicMapSync>;
  intervalMs?: number;
}): {
  wake(): void;
  paired(): void;
  close(): void;
  state(): { paired: boolean; connection: "checking" | "unpaired" | "connected" | "unavailable"; firstImageReceived: boolean };
};

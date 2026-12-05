export const VIP_MOSAIC_SETUP_PATH = "/api/agent/vip-mosaic/setup";

export const startupIssues = [
  "invalid_start_request", "capture_not_ready", "authorization_denied", "configuration_unavailable",
  "map_unavailable", "revision_changed", "group_in_use", "reference_missing", "source_changed",
  "media_unavailable", "processing_start_failed", "capture_changed", "request_failed",
] as const;

export type StartupIssue = typeof startupIssues[number];

export type SetupReport = {
  version: "1.0.0-rc.7" | "1.0.0-rc.8";
  source: string;
  capture: "available" | "waiting" | "unavailable";
  captureIssue: "no_authorized_image" | "capture_interrupted" | "window_unavailable" | "window_minimized" | "session_locked" | "window_closed" | "geometry_changed" | "capture_timeout" | "capture_protocol" | "capture_frame_gap" | null;
  delivery: "idle" | "encoding" | "capture_changed" | "image_too_large" | "sending" | "received" | "not_authorized" | "encoding_failed" | "rejected" | "retrying";
  gpu: "unknown" | "hardware" | "warp";
  lastImageAtMs: number | null;
  lastInterruptionAtMs: number | null;
  recovery: boolean;
  operationalAuthorization: "unknown" | "allowed" | "unavailable";
  startupIssue: StartupIssue | null;
  requestedRevision: string | null;
  appliedRevision: string | null;
  configurationRevision?: string | null;
  framesReceived: number;
  framesProcessed: number;
  framesDropped: number;
  segmentsStarted: number;
  segmentsCompleted: number;
  clipsRendered: number;
  pendingBatches: number;
  eventsDelivered: number;
  lastDeliveryAtMs: number | null;
  errors: number;
  cpuMicroseconds: number;
  residentBytes: number;
  freeDiskBytes: number | null;
};

export type SetupPreview = {
  id: string; source: string; requestId: string | null;
  capturedAtMs: number; jpeg: string; sha256: string;
};

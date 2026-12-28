import { join } from "node:path";
import { installSharedCapture } from "./inference-pilot/shared-capture.js";

const config = process.env.MONITORIA_HYBRID_CAPTURE_CONFIG ??
  (process.platform === "win32" && process.env.ProgramData
    ? join(process.env.ProgramData, "BigCorps-MonitorIA-Inference", "control", "agent-capture.json") : "");
if (config) await installSharedCapture(config);
await import("./index-v109.js");

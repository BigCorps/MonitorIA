import type { InstallationSigner } from "./request-proof.js";

/**
 * Agent 1.0.4 only. On start/re-pair the service must load a sealed private
 * installation key and validate its binding before calling this setter.
 * Null is the default: older Agents do not emit PoP headers.
 */
let active: InstallationSigner | null = null;

export function setInstallationSigner(value: InstallationSigner | null) {
  active = value ? Object.freeze({ ...value }) : null;
}

export function getInstallationSigner(): InstallationSigner | null {
  return active;
}

/** Defined only by the 1.0.4 entrypoint; legacy 1.0.3 stays unchanged. */
export type ReportedRuntimeVersion = "1.0.4" | "1.0.5" | "1.0.6" | "1.0.7" | "1.0.8" | "1.0.9";
let reportedRuntimeVersion: ReportedRuntimeVersion | null = null;
let desktopReleaseVersion: "1.0.6" | "1.0.7" | "1.0.8" | "1.0.9" = "1.0.6";

export function enableV104RuntimeVersion() {
  reportedRuntimeVersion = "1.0.4";
}
export function enableV105RuntimeVersion() {
  reportedRuntimeVersion = "1.0.5";
}
export function enableV106RuntimeVersion() {
  reportedRuntimeVersion = desktopReleaseVersion;
}
export function selectV107DesktopRelease() {
  desktopReleaseVersion = "1.0.7";
}
export function getReportedRuntimeVersion(): ReportedRuntimeVersion | null {
  return reportedRuntimeVersion;
}

export function selectV108DesktopRelease() {
  desktopReleaseVersion = "1.0.8";
}

export function selectV109DesktopRelease() {
  desktopReleaseVersion = "1.0.9";
}

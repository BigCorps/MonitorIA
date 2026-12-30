import { lstat } from "node:fs/promises";
import path from "node:path";

// Only a trusted, isolated launcher may opt in specific camera directories.
// The marker is a hold, never proof of access, coverage or a remote receipt.
export const RECEIPT_HOLD_MARKER = ".receipt-hold-v1";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export async function receiptHoldForEvidenceRoot(cameraRoot: string): Promise<boolean> {
  if (!path.isAbsolute(cameraRoot) || path.basename(path.dirname(cameraRoot)) !== "event-video-evidence") return true;
  const cameraId = path.basename(cameraRoot);
  const configured = (process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS ?? "").split(",");
  if (UUID.test(cameraId) && configured.some(id => UUID.test(id) && id === cameraId)) return true;
  // Preserve even a malformed/symlink marker: ambiguity cannot authorize deletion.
  // ENOENT is the only legacy/no-marker outcome; permission/I/O errors hold.
  try {
    await lstat(path.join(cameraRoot, RECEIPT_HOLD_MARKER));
    return true;
  } catch (error) {
    return !(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
  }
}

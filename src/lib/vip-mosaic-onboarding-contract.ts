import type { MosaicRect } from "../../agent/src/vip-mosaic/layout";

export type MosaicDraftTile = { id: string; rect: MosaicRect; name: string; context: string };
export type MosaicDraft = {
  id: string;
  revision: string;
  imageId: string;
  width: number;
  height: number;
  stage: "naming" | "review";
  tiles: MosaicDraftTile[];
};

export type MosaicOnboardingStatus = {
  codeRequested: boolean;
  cameraLimit: number;
  installation: string | null;
  connected: boolean;
  capture: "available" | "waiting" | "unavailable";
  previewId: string | null;
  imageReceived: boolean;
  previewAllowed: boolean;
  requestPending: boolean;
  draft: MosaicDraft | null;
  cameras: { id: string; name: string }[];
  mapApplied: boolean;
  synchronization?: { revision: string | null; state: "pending" | "applied" | "rejected" | "source_changed" | null;
    previewNeedsConfirmation: boolean;
    reason: string | null; previousAppliedRevision: string | null; confirmedAt: string | null } | null;
  operationalAllowed: boolean;
  monitoring: boolean;
  operation?: {
    requested: boolean; authorized: boolean; lastContact: string | null; lastImage: string | null;
    lastConfirmation: string | null; healthyCameras: number; totalCameras: number; pending: number;
    healthState?: string | null; healthChangedAt?: string | null;
    issue: string | null; captureIssue: string | null; recovering: boolean;
  } | null;
};

export type MosaicDraftChange =
  | { action: "selection"; previousRevision: string | null; imageId: string; confirmedSource?: true; tiles: { id: string; rect: MosaicRect }[] }
  | { action: "activate"; previousRevision: string }
  | { action: "publish"; previousRevision: string }
  | { action: "names"; previousRevision: string; tiles: { id: string; name: string; context: string }[] };

export type MosaicSetupCode = { code?: string; expiresAt?: string; message: string } | null;

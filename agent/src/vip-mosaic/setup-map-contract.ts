import type { MosaicRect } from "./layout.js";

export const VIP_MOSAIC_MAP_PATH = "/api/agent/vip-mosaic/setup-map";
export const mapRejections = ["reference_missing", "source_changed", "invalid_geometry", "identity_uncertain", "storage_unavailable"] as const;
export type MapRejection = typeof mapRejections[number];
export type VipMosaicSetupMap = {
  groupId: string;
  revision: string;
  source: string;
  previewId: string;
  width: number;
  height: number;
  tiles: { id: string; name: string; context: string; rect: MosaicRect }[];
};
export type VipMosaicSetupMapAck =
  | { result: "applied"; revision: string }
  | { result: "rejected"; revision: string; reason: MapRejection };

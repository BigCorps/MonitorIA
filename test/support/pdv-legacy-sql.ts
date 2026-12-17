import { readFileSync } from "node:fs";

// Superseded SQL is used only in isolated test databases. Keep each
// fixture byte-for-byte identical to its historical migration.
const legacySql = {
  "20261027190220_pdv_visual_queue_off.sql": "../../android-agent/tools/fixtures/pdv-temporal-legacy/",
  "20261027194524_pdv_visual_retry_off.sql": "../fixtures/pdv-temporal-legacy/",
  "20261028010751_pdv_visual_storage_off.sql": "../fixtures/pdv-temporal-legacy/",
  "20261028013121_pdv_visual_calibration_off.sql": "../../android-agent/tools/fixtures/pdv-temporal-legacy/",
  "20261028134816_pdv_temporal_sessions_off.sql": "../../android-agent/tools/fixtures/pdv-temporal-legacy/",
  "20261028190243_pdv_temporal_reconciliation_off.sql": "../../android-agent/tools/fixtures/pdv-temporal-legacy/",
} as const;

export function readLegacyPdvSql(name: keyof typeof legacySql): string {
  return readFileSync(new URL(legacySql[name] + name, import.meta.url), "utf8");
}

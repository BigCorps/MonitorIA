import type { PdvOfficialSaleReference } from "./official-api";
import { officialPdvDays, type OfficialPdvSource } from "./official-source";
import { PDV_SALE_CLIP_SOURCE_WINDOW_MS } from "./sale-clip-plan";
import { preparePdvAuditStorageRows, type PdvAuditStorageRows } from "./storage-rows";
import type { SyncWindow } from "./sync-plan";

type SaleRow = PdvAuditStorageRows["sale"];
export type StoredOfficialSale = Pick<SaleRow, "sale_id" | "terminal_id" | "opened_at" | "received_at" |
  "reversed_at" | "has_item_cancellation" | "is_reversed" | "total_amount" | "cancelled_amount"> & { synced_at?: string };

export type ReadStoredOfficialSales = (references: readonly PdvOfficialSaleReference[]) => Promise<readonly StoredOfficialSale[]>;

const key = (terminalId: string, saleId: string) => terminalId + ":" + saleId;
const timestamp = (value: string | null) => value === null ? null : Date.parse(value);
const differs = (summary: PdvOfficialSaleReference, stored: StoredOfficialSale) =>
  timestamp(summary.openedAt) !== timestamp(stored.opened_at) ||
  timestamp(summary.receivedAt) !== timestamp(stored.received_at) ||
  timestamp(summary.reversedAt) !== timestamp(stored.reversed_at) ||
  (summary.hasCancellation !== undefined && summary.hasCancellation !== stored.has_item_cancellation) ||
  (summary.reversed !== undefined && summary.reversed !== stored.is_reversed) ||
  (summary.totalAmount !== undefined && summary.totalAmount !== stored.total_amount) ||
  (summary.cancelledAmount !== undefined && summary.cancelledAmount !== stored.cancelled_amount);

/** Scan every page because the supplier does not sort consistently by receipt time.
 * Only new receipts in the live overlap and changed stored summaries need a detail read. */
export async function prepareOfficialPdvBatch(input: Readonly<{
  organizationId: string;
  verifiedTimeZone: string;
  window: SyncWindow;
  recent: boolean;
  source: OfficialPdvSource;
  readStoredSales?: ReadStoredOfficialSales;
}>) {
  const { source, window } = input;
  const to = Date.parse(window.to);
  const from = input.recent ? to - PDV_SALE_CLIP_SOURCE_WINDOW_MS : Date.parse(window.from);
  const eligibilityFrom = new Date(from).toISOString();
  const providerDays = officialPdvDays({ ...window, from: eligibilityFrom }, input.verifiedTimeZone);
  const metrics = { providerDays, eligibilityFrom, pages: 0, returned: 0, filtered: 0, duplicates: 0, invalid: 0,
    newSales: 0, changed: 0, rechecked: 0, detailsRead: 0, deferred: 0, paginationConsistent: true,
    latestReceivedAt: null as string | null };
  const queued: { ref: PdvOfficialSaleReference; isNew: boolean }[] = [];
  const keys = new Set<string>();
  const scanDeadline = Date.now() + 45_000;
  scan: for (const day of providerDays) {
    let initial: { totalPages: number; totalRecords: number } | undefined;
    let dayRows = 0;
    for (let page: number | null = 1; page !== null;) {
      if (metrics.pages > 0 && Date.now() > scanDeadline) {
        if (!input.recent) throw new Error("pdv_provider_unavailable");
        metrics.paginationConsistent = false;
        break scan;
      }
      const result: Awaited<ReturnType<OfficialPdvSource["listDay"]>> = await source.listDay(day, page);
      initial ??= result;
      dayRows += result.returned;
      metrics.paginationConsistent &&= result.totalPages === initial.totalPages &&
        result.totalRecords === initial.totalRecords && (result.nextPage !== null || dayRows === initial.totalRecords);
      metrics.pages++;
      metrics.returned += result.returned;
      metrics.invalid += result.invalidTimes;
      const authorized = result.references.filter(ref => {
        const received = timestamp(ref.receivedAt);
        if (received !== null && received > to) return false;
        return input.recent || (received !== null && received >= from);
      });
      const stored = new Map((authorized.length && input.readStoredSales
        ? await input.readStoredSales(authorized) : []).map(sale => [key(sale.terminal_id, sale.sale_id), sale]));
      for (const ref of authorized) {
        const identity = key(ref.terminalId, ref.vendaId);
        if (keys.has(identity)) { metrics.duplicates++; continue; }
        keys.add(identity);
        metrics.filtered++;
        const received = timestamp(ref.receivedAt);
        const sale = stored.get(identity);
        if (ref.receivedAt && (!metrics.latestReceivedAt || ref.receivedAt > metrics.latestReceivedAt))
          metrics.latestReceivedAt = ref.receivedAt;
        if (!sale && received !== null && received >= from) {
          metrics.newSales++;
          queued.push({ ref, isNew: true });
        } else if (sale && differs(ref, sale)) {
          metrics.changed++;
          queued.push({ ref, isNew: false });
        } else if (input.recent && sale?.synced_at && received !== null && received >= from) {
          // The summary has no item-level revision. Recheck once after the
          // initial receipt has had time to settle, even if its totals did not change.
          const settledAt = received + 8 * 60_000;
          if (to >= settledAt && Date.parse(sale.synced_at) < settledAt) {
            metrics.rechecked++;
            queued.push({ ref, isNew: false });
          }
        }
      }
      page = result.nextPage;
    }
  }
  if (!metrics.paginationConsistent && (!input.recent || queued.length === 0)) throw new Error("pdv_provider_unavailable");
  queued.sort((a, b) => Number(b.isNew) - Number(a.isNew) ||
    (b.ref.receivedAt ?? "").localeCompare(a.ref.receivedAt ?? ""));
  const storage: PdvAuditStorageRows[] = [];
  const maxDetails = input.recent ? 24 : 100;
  if (!input.recent && queued.length > maxDetails) throw new Error("pdv_batch_sale_limit");
  let itemCount = 0;
  for (const { ref } of queued.slice(0, maxDetails)) {
    let row: PdvAuditStorageRows;
    try {
      const sale = await source.details(ref);
      metrics.detailsRead++;
      const received = timestamp(sale.receivedAt);
      if (received !== null && received > to) continue;
      row = preparePdvAuditStorageRows(input.organizationId, sale);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (!input.recent || !/^(?:pdv_payload_invalid|pdv_time_invalid|pdv_timezone_ambiguous|pdv_storage_[a-z_]+)$/.test(code)) throw error;
      // A malformed receipt must not prevent valid receipts getting their clips.
      metrics.invalid++;
      continue;
    }
    if (itemCount + row.items.length > 3000) {
      if (!input.recent) throw new Error("pdv_batch_too_many_items");
      break;
    }
    itemCount += row.items.length;
    storage.push(row);
  }
  metrics.deferred = Math.max(0, queued.length - metrics.detailsRead);
  return { storage, metrics };
}

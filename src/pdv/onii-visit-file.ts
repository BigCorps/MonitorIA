import {normalizeOniiDailyRows, type OniiDailyScope, type OniiDailySnapshot} from "./onii-daily-snapshot";
import {oniiImportPayload, parseOniiDailyFile, readOniiFileRows} from "./onii-fiscal-import";

export type OniiVisitChannel = "ecommerce" | "tef" | "unknown";
export type OniiVisitFile = Readonly<{
  snapshot: OniiDailySnapshot;
  channels: ReadonlyMap<string, OniiVisitChannel>;
}>;

const label = (value: string) => value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
function channel(value: string): OniiVisitChannel {
  const format = value.trim().toLowerCase();
  return format === "tef" || format === "ecommerce" ? format : "unknown";
}

/**
 * Private review only. The format guides camera selection. It proves neither
 * an app session nor a payment, and it must never enter the fiscal snapshot.
 */
export function parseOniiVisitFile(bytes: Uint8Array, filename: string, scope: OniiDailyScope): OniiVisitFile {
  const rows = readOniiFileRows(bytes, filename, scope.headers);
  const snapshot = normalizeOniiDailyRows(rows, scope);
  const columns = rows[0].map(label);
  const id = columns.indexOf("id transação");
  const format = columns.indexOf("formato transação");
  const formats = new Map<string, OniiVisitChannel>();

  if (id >= 0 && format >= 0 && scope.headers.filter(h => label(h) === "formato transação").length === 1) {
    for (let i = 1; i < rows.length; i++) {
      const sale = rows[i][id];
      const observed = channel(rows[i][format] ?? "");
      const previous = formats.get(sale);
      // Missing or inconsistent lines keep the entire basket unknown in any row order.
      formats.set(sale, previous === undefined || previous === observed ? observed : "unknown");
    }
  }
  const channels = new Map<string, OniiVisitChannel>();
  for (const transaction of snapshot.transactions) {
    channels.set(transaction.identity, formats.get(transaction.sourceSaleId) ?? "unknown");
  }
  return {snapshot, channels};
}

type ImportRow = ReturnType<typeof oniiImportPayload>[number] & {reviewChannel?: OniiVisitChannel};

/** Only the module's server-side oniiVisitReview setting enables the private hint.
 * Decode once. Fiscal identity, receipt and replay semantics stay canonical. */
export function prepareOniiDailyImport(
  bytes: Uint8Array, filename: string, scope: OniiDailyScope, review: unknown,
): {snapshot: OniiDailySnapshot; rows: ImportRow[]} {
  if (!review || typeof review !== "object" || Array.isArray(review) ||
      !("version" in review) || review.version !== 1 ||
      !("enabled" in review) || review.enabled !== true) {
    const snapshot = parseOniiDailyFile(bytes, filename, scope);
    return {snapshot, rows: oniiImportPayload(snapshot)};
  }
  const {snapshot, channels} = parseOniiVisitFile(bytes, filename, scope);
  const rows = oniiImportPayload(snapshot).map(row => ({
    ...row,
    reviewChannel: channels.get(row.fact.identity) ?? "unknown",
  }));
  return {snapshot, rows};
}

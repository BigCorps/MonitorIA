/**
 * TouchPay Public API v1. Read-only qualification, one instance per credential.
 * Provider identifiers are scoped to that account. No shared state, activation,
 * fiscal publication, or inference of payment completion/cancellation from date.
 */
import { Buffer } from "node:buffer";
import { env } from "node:process";

export type TouchPayPoint = Readonly<{
  id: number;
  machineBoxId: number | null;
  machineId: number | null;
  machineCompanyCode: string | null;
  localName: string;
  localCustomerName: string | null;
  state: string | null;
}>;

export type TouchPaySale = Readonly<{
  uuid: string;
  pointOfSaleId: number;
  transactionAt: string;
  paymentMethod: string | null;
  paymentAmountCents: number;
  totalPriceCents: number | null;
  items: ReadonlyArray<{
    productId: number;
    productDescription: string | null;
    quantity: number;
    priceCents: number;
    totalPriceCents: number | null;
  }>;
}>;

export type TouchPayAudit = Readonly<{
  day: string;
  pointOfSaleId: number;
  totalCents: number;
  sales: TouchPaySale[];
  lineCount: number;
  unitCount: number;
}>;

type Failure =
  | "config"
  | "credentials"
  | "unauthorized"
  | "rate_limited"
  | "unavailable"
  | "timeout"
  | "limit"
  | "point"
  | "date"
  | "pagination"
  | "transaction"
  | "duplicate"
  | "amount"
  | "totals"
  | "response";

export class TouchPayError extends Error {
  constructor(readonly code: Failure) {
    super("touchpay_" + code);
    this.name = "TouchPayError";
  }
}

function fail(code: Failure): never {
  throw new TouchPayError(code);
}

const pageSize = 1000;
const maxCalls = 20;
const maxPageBytes = 4 * 1024 * 1024;
const maxTotalBytes = 24 * 1024 * 1024;
const maxLabelLength = 512;
const methods = new Set([
  "Unknown",
  "Debit",
  "Credit",
  "Voucher",
  "RemoteCredit",
  "Cash",
  "AppSale",
  "PicPay",
  "PrivateLabel",
  "Free",
  "ExternalApp",
  "AppCreditCard",
  "Pix",
  "Cashless",
  "AppPix",
  "QrCode",
  "Wallet",
]);

// No URL, host, or path from the browser. The deployment must explicitly pin
// the verified API origin. Do not assume the portal itself serves these routes.
function origin(): string | null {
  const value = env.TOUCHPAY_API_ORIGIN;
  if (
    !value ||
    value.length > 261 ||
    !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*(?:touchpay\.market|amlabs\.com\.br)\/?$/i.test(
      value,
    )
  )
    return null;
  return new URL(value).origin;
}

export function hasTouchPayOrigin(): boolean {
  return origin() !== null;
}

export function parseTouchPayBearer(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 4112 || /[^ -~]/.test(raw)) return null;
  const value = raw.trim().replace(/^Bearer +/i, "");
  return value.length <= 4096 && !/^Bearer$/i.test(value) && /^[A-Za-z0-9._~+/-]+=*$/.test(value)
    ? value
    : null;
}

function record(value: unknown, code: Failure): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
  return value as Record<string, unknown>;
}

function positive(value: unknown, code: Failure): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) fail(code);
  return value;
}

function label(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || value.length > maxLabelLength) fail("response");
  // Exports can carry tabs around product descriptions.
  const text = value.replace(/[\t\r\n]+/g, " ").trim();
  if (/[\p{Cc}\p{Cf}]/u.test(text)) fail("response");
  return text || null;
}

function point(value: unknown): TouchPayPoint {
  const dto = record(value, "point");
  return {
    id: positive(dto.id, "point"),
    machineBoxId: dto.machineBoxId == null ? null : positive(dto.machineBoxId, "point"),
    machineId: dto.machineId == null ? null : positive(dto.machineId, "point"),
    machineCompanyCode: label(dto.machineCompanyCode),
    localName: label(dto.localName) ?? "",
    localCustomerName: label(dto.localCustomerName),
    state: label(dto.state),
  };
}

function cents(value: unknown): number {
  if (typeof value !== "number" || value < 0) fail("amount");
  const scaled = Math.round(value * 100);
  if (!Number.isSafeInteger(scaled) || scaled / 100 !== value) fail("amount");
  return scaled;
}

function add(current: number, delta: number): number {
  const sum = current + delta;
  if (!Number.isSafeInteger(sum)) fail("limit");
  return sum;
}

const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" });
function validDay(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

function dayWindow(day: string) {
  if (typeof day !== "string" || !validDay(day) || day >= calendar.format(Date.now())) fail("date");
  const MinDate = day + "T00:00:00-03:00";
  const MaxDate = day + "T23:59:59.9999999-03:00";
  const start = Date.parse(MinDate),
    end = start + 86400000;
  // Qualify closed Brasília days only. Never silently shift a DST boundary.
  if (
    calendar.format(start) !== day ||
    calendar.format(end - 1) !== day ||
    calendar.format(start - 1) === day ||
    calendar.format(end) === day
  )
    fail("date");
  return { MinDate, MaxDate, start, end };
}

function transactionTime(raw: unknown, window: ReturnType<typeof dayWindow>): string {
  if (
    typeof raw !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,7})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(
      raw,
    ) ||
    !validDay(raw.slice(0, 10))
  )
    fail("date");
  const time = Date.parse(raw);
  if (!Number.isFinite(time) || time < window.start || time >= window.end) fail("date");
  return new Date(time).toISOString();
}

function transaction(value: unknown, id: number, window: ReturnType<typeof dayWindow>): TouchPaySale {
  const dto = record(value, "transaction");
  if (dto.pointOfSaleId !== id) fail("point");
  if (
    typeof dto.uuid !== "string" ||
    !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(dto.uuid)
  )
    fail("transaction");
  if (
    dto.paymentMethod != null &&
    (typeof dto.paymentMethod !== "string" || !methods.has(dto.paymentMethod))
  )
    fail("transaction");
  if (!Array.isArray(dto.items) || dto.items.length === 0) fail("transaction");
  const paymentAmountCents = cents(dto.paymentAmount);
  const totalPriceCents = dto.totalPrice === undefined ? null : cents(dto.totalPrice);
  let paid = 0,
    gross = 0;
  const items = dto.items.map((raw: unknown) => {
    const line = record(raw, "transaction");
    // Swagger: price already covers the whole quantity, including discounts.
    const priceCents = cents(line.price);
    const lineGross = line.totalPrice === undefined ? null : cents(line.totalPrice);
    if (
      (lineGross === null) !== (totalPriceCents === null) ||
      (lineGross !== null && priceCents > lineGross)
    )
      fail("amount");
    paid = add(paid, priceCents);
    if (lineGross !== null) gross = add(gross, lineGross);
    return {
      productId: positive(line.productId, "transaction"),
      productDescription: label(line.productDescription),
      quantity: positive(line.quantity, "transaction"),
      priceCents,
      totalPriceCents: lineGross,
    };
  });
  if (paid !== paymentAmountCents || (totalPriceCents !== null && gross !== totalPriceCents))
    fail("amount");
  return {
    uuid: dto.uuid.toLowerCase(),
    pointOfSaleId: id,
    transactionAt: transactionTime(dto.date, window),
    paymentMethod: dto.paymentMethod ?? null,
    paymentAmountCents,
    totalPriceCents,
    items,
  };
}

// Fail closed on omitted/duplicated pages, counts changing mid-read or an
// out-of-range Page returning items: [] with totalItems > 0.
function page(raw: unknown, index: number, expected?: number) {
  const dto = record(raw, "pagination");
  const count = dto.totalItems;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    (expected !== undefined && expected !== count)
  )
    fail("pagination");
  const pages = Math.ceil(count / pageSize);
  const length = Math.min(pageSize, count - (index - 1) * pageSize);
  if (
    dto.pageIndex !== index ||
    dto.pageSize !== pageSize ||
    !Array.isArray(dto.items) ||
    dto.items.length !== length ||
    (dto.totalPages !== pages && !(count === 0 && dto.totalPages === 1)) ||
    dto.hasPreviousPage !== index > 1 ||
    dto.hasNextPage !== index < pages
  )
    fail("pagination");
  return { items: dto.items as unknown[], count, pages };
}

async function readJson(res: Response, limit: number) {
  if (res.status !== 200 || res.redirected) {
    void res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403) fail("unauthorized");
    if (res.status === 429) fail("rate_limited");
    fail("unavailable");
  }
  if (!res.body || !/^application\/json(?:\s*;|$)/i.test(res.headers.get("content-type") ?? "")) {
    void res.body?.cancel().catch(() => {});
    fail("response");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) fail("limit");
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes));
    return { data: JSON.parse(text) as unknown, bytes };
  } catch {
    fail("response");
  }
}

export function createTouchPayClient(bearer: string, request: typeof fetch = fetch) {
  const host = origin() ?? fail("config");
  const key = parseTouchPayBearer(bearer) ?? fail("credentials");
  const deadline = AbortSignal.timeout(30_000);
  let calls = 0,
    bytes = 0;
  let permitted: Set<number> | undefined;

  async function get(
    path: "pointsOfSale" | "transactions" | "transactions/totals",
    params: Record<string, string>,
  ) {
    if (deadline.aborted) fail("timeout");
    if (++calls > maxCalls || bytes >= maxTotalBytes) fail("limit");
    const url = new URL("/api/public/" + path, host);
    url.search = new URLSearchParams(params).toString();
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(8_000)]);
    try {
      const response = await request(url, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal,
        headers: { Accept: "application/json", Authorization: "Bearer " + key },
      });
      const result = await readJson(response, Math.min(maxPageBytes, maxTotalBytes - bytes));
      bytes += result.bytes;
      if (bytes > maxTotalBytes) fail("limit");
      if (signal.aborted) fail("timeout");
      return result.data;
    } catch (error) {
      if (error instanceof TouchPayError) throw error;
      fail(signal.aborted ? "timeout" : "unavailable");
    }
  }

  async function listPointsOfSale(): Promise<TouchPayPoint[]> {
    permitted = undefined;
    const raw = await get("pointsOfSale", { includeDeleted: "false", archived: "false" });
    if (!Array.isArray(raw)) fail("point");
    const points = raw.map(point);
    const ids = new Set(points.map((p) => p.id));
    if (ids.size !== points.length) fail("point");
    permitted = ids;
    return points;
  }

  async function auditDay(
    pointId: number,
    day: string,
    beforeNextRequest?: () => Promise<boolean>,
  ): Promise<TouchPayAudit> {
    const window = dayWindow(day);
    positive(pointId, "point");
    if (!permitted) await listPointsOfSale();
    if (!permitted?.has(pointId)) fail("point");
    const params = {
      MinDate: window.MinDate,
      MaxDate: window.MaxDate,
      PointOfSaleId: String(pointId),
      PageSize: String(pageSize),
      Page: "1",
    };
    const sales: TouchPaySale[] = [];
    const seen = new Set<string>();
    let totalCents = 0,
      lineCount = 0,
      unitCount = 0;
    let expected: number | undefined;
    for (let index = 1; ; index++) {
      const data = await get("transactions", { ...params, Page: String(index) });
      const batch = page(data, index, expected);
      expected = batch.count;
      if (batch.pages - index + 1 > maxCalls - calls) fail("limit");
      for (const row of batch.items) {
        const sale = transaction(row, pointId, window);
        if (seen.has(sale.uuid)) fail("duplicate");
        seen.add(sale.uuid);
        sales.push(sale);
        totalCents = add(totalCents, sale.paymentAmountCents);
        lineCount = add(lineCount, sale.items.length);
        for (const item of sale.items) unitCount = add(unitCount, item.quantity);
      }
      // Visiting a new page (including the single totals request) must still
      // belong to the same live grant. Never retry a revoked credential.
      if (beforeNextRequest) {
        let authorized = false;
        try {
          authorized = await beforeNextRequest();
        } catch {
          fail("unauthorized");
        }
        if (authorized !== true) fail("unauthorized");
      }
      if (index >= batch.pages) break;
    }
    // Exactly one aggregate for the requested PDV, or a confirmed empty day.
    const totals = page(await get("transactions/totals", params), 1);
    if (totals.count > 1 || (sales.length && !totals.count)) fail("totals");
    if (totals.count === 1) {
      const report = record(totals.items[0], "totals");
      if (report.pointOfSaleId !== pointId || cents(report.totalPaymentAmount) !== totalCents)
        fail("totals");
    }
    return { day, pointOfSaleId: pointId, totalCents, sales, lineCount, unitCount };
  }

  return { listPointsOfSale, auditDay };
}

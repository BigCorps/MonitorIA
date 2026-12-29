import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  createTouchPayClient,
  hasTouchPayOrigin,
  parseTouchPayBearer,
  TouchPayError,
} from "../src/pdv/touchpay-client";

const original = process.env.TOUCHPAY_API_ORIGIN;
const origin = "https://fixture.touchpay.market";
beforeEach(() => {
  process.env.TOUCHPAY_API_ORIGIN = origin;
});
afterEach(() => {
  if (original === undefined) delete process.env.TOUCHPAY_API_ORIGIN;
  else process.env.TOUCHPAY_API_ORIGIN = original;
});

const key = "SYNTHETIC_ONLY_KEY";
const day = "2025-04-28";
const point = {
  id: 1,
  machineBoxId: 42,
  machineId: 1,
  localName: " Loja A ",
  machineCompanyCode: " 001 ",
  localCustomerName: "Unidade",
  state: "BA",
  tags: ["UNNECESSARY"],
};
const line = { productId: 1, productDescription: "\tItem 1\t", quantity: 3, price: 2.29, totalPrice: 3 };
const sale = {
  uuid: "af000000-0000-4000-8000-000000000001",
  date: day + "T08:30:12-03:00",
  pointOfSaleId: 1,
  paymentMethod: "Pix",
  paymentAmount: 2.29,
  totalPrice: 3,
  items: [line],
  userInfo: { document: "PRIVATE" },
  cardHolder: "PRIVATE",
  processorCode: "PRIVATE",
};
const aggregate = { pointOfSaleId: 1, totalPaymentAmount: 2.29 };
function page(items: unknown[], index = 1, total = items.length) {
  return {
    items,
    pageSize: 1000,
    pageIndex: index,
    totalItems: total,
    totalPages: Math.ceil(total / 1000),
    hasPreviousPage: index > 1,
    hasNextPage: index * 1000 < total,
  };
}
function fixture(...responses: unknown[]) {
  const calls: { url: URL; options?: RequestInit }[] = [];
  const request: typeof fetch = async (url, options) => {
    calls.push({ url: new URL(String(url)), options });
    const entry = responses.shift();
    if (entry instanceof Error) throw entry;
    return entry instanceof Response ? entry : Response.json(entry);
  };
  return { calls, api: createTouchPayClient("  bearer " + key + " ", request) };
}
const rejected = (code: TouchPayError["code"]) => (cause: unknown) =>
  cause instanceof TouchPayError && cause.code === code && cause.message === "touchpay_" + code;

test("only an operator-pinned HTTPS origin can receive a valid Bearer", () => {
  for (const candidate of [
    "",
    "http://touchpay.market",
    "https://localhost",
    "https://127.0.0.1",
    "https://bad-touchpay.market",
    "https://touchpay.market.invalid",
    "https://touchpay.market:443",
    "https://a..touchpay.market",
    "https://bad@amlabs.com.br",
    "https://amlabs.com.br/foo",
    "https://touchpay.market?host=bad",
    "https://touchpay.market#fragment",
    "https://a.amlabs.com.br\n",
  ]) {
    process.env.TOUCHPAY_API_ORIGIN = candidate;
    assert.equal(hasTouchPayOrigin(), false);
    assert.throws(() => fixture(), rejected("config"));
  }
  for (const candidate of [origin, "https://amlabs.com.br", "https://www.api-1.amlabs.com.br/"]) {
    process.env.TOUCHPAY_API_ORIGIN = candidate;
    assert.ok(hasTouchPayOrigin());
  }
  assert.equal(parseTouchPayBearer(key), key);
  assert.equal(parseTouchPayBearer(" BEARER ab.1~+/== "), "ab.1~+/==");
  for (const value of [
    null,
    "",
    " Bearer ",
    "Bearer Bearer X",
    "abc def",
    "A\r\nB",
    "a\t",
    "a".repeat(4097),
  ]) {
    assert.equal(parseTouchPayBearer(value), null);
    assert.throws(() => createTouchPayClient(String(value ?? "")), rejected("credentials"));
  }
});

test("GETs are scoped, cacheless and minimized. Discounts and multi-unit lines reconcile once", async () => {
  const { api, calls } = fixture([point], page([sale]), page([aggregate]));
  const points = await api.listPointsOfSale();
  const audit = await api.auditDay(1, day);
  assert.deepEqual(points, [
    {
      id: 1,
      machineBoxId: 42,
      machineId: 1,
      localName: "Loja A",
      machineCompanyCode: "001",
      localCustomerName: "Unidade",
      state: "BA",
    },
  ]);
  assert.deepEqual(audit, {
    day,
    pointOfSaleId: 1,
    totalCents: 229,
    lineCount: 1,
    unitCount: 3,
    sales: [
      {
        uuid: sale.uuid,
        pointOfSaleId: 1,
        paymentMethod: "Pix",
        paymentAmountCents: 229,
        totalPriceCents: 300,
        transactionAt: day + "T11:30:12.000Z",
        items: [
          {
            productId: 1,
            productDescription: "Item 1",
            quantity: 3,
            priceCents: 229,
            totalPriceCents: 300,
          },
        ],
      },
    ],
  });
  assert.deepEqual(
    calls.map((c) => c.url.pathname),
    ["/api/public/pointsOfSale", "/api/public/transactions", "/api/public/transactions/totals"],
  );
  for (const { url, options } of calls) {
    assert.equal(url.origin, origin);
    assert.equal(url.href.includes(key), false);
    assert.equal(options?.method, "GET");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.cache, "no-store");
    assert.equal(options?.credentials, "omit");
    assert.ok(options?.signal instanceof AbortSignal);
    assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer " + key);
    assert.deepEqual(
      Object.fromEntries(url.searchParams),
      url.pathname.endsWith("pointsOfSale")
        ? { includeDeleted: "false", archived: "false" }
        : {
            PointOfSaleId: "1",
            MinDate: day + "T00:00:00-03:00",
            MaxDate: day + "T23:59:59.9999999-03:00",
            Page: "1",
            PageSize: "1000",
          },
    );
  }
});

test("PDVs are revalidated for each credential. Identical IDs do not share authorization or sales", async () => {
  const first = fixture([point], page([sale]), page([aggregate]));
  const second = fixture([{ ...point, machineBoxId: 88 }], page([]), page([]));
  assert.equal((await first.api.listPointsOfSale())[0].machineBoxId, 42);
  assert.equal((await second.api.listPointsOfSale())[0].machineBoxId, 88);
  assert.equal((await first.api.auditDay(1, day)).sales.length, 1);
  assert.equal((await second.api.auditDay(1, day)).sales.length, 0);
  const other = fixture([{ id: 2 }]);
  await assert.rejects(other.api.auditDay(1, day), rejected("point"));
  assert.equal(other.calls.length, 1);
  for (const response of [[point, point], [{ ...point, id: 0 }], [{ ...point, machineBoxId: "42" }], {}]) {
    await assert.rejects(fixture(response).api.listPointsOfSale(), rejected("point"));
  }
  await assert.rejects(
    fixture([point], page([{ ...sale, pointOfSaleId: 2 }])).api.auditDay(1, day),
    rejected("point"),
  );
});

test("only complete Brasília days and zoned transaction times within the chosen day count", async () => {
  for (const date of ["", "2026-02-29", "2099-01-01", day + "&PointOfSaleId=2"]) {
    const { api, calls } = fixture();
    await assert.rejects(api.auditDay(1, date), rejected("date"));
    assert.equal(calls.length, 0);
  }
  for (const date of [
    "",
    day + "T23:59:59",
    day + "T24:00:00-03:00",
    day + "T02:59:59.999Z",
    day + "T12:00:00+19:30",
    "2025-04-29T03:00:00Z",
    "2025-02-30T12:00:00Z",
  ]) {
    await assert.rejects(
      fixture([point], page([{ ...sale, date }])).api.auditDay(1, day),
      rejected("date"),
    );
  }
  for (const date of [day + "T03:00:00Z", "2025-04-29T02:59:59.9999999Z"]) {
    const { api } = fixture([point], page([{ ...sale, date }]), page([aggregate]));
    assert.equal((await api.auditDay(1, day)).sales.length, 1);
  }
});

test("missing products, invalid IDs, amounts, quantities, totals and unknown shapes never pass", async () => {
  for (const patch of [
    { items: [] },
    { items: null },
    { uuid: "00000000-0000-0000-0000-000000000000" },
    { paymentMethod: "PRIVATE" },
    { items: [{ ...line, productId: 0 }] },
    { items: [{ ...line, quantity: 0.5 }] },
  ]) {
    await assert.rejects(
      fixture([point], page([{ ...sale, ...patch }])).api.auditDay(1, day),
      rejected("transaction"),
    );
  }
  for (const patch of [
    { paymentAmount: "2.29" },
    { paymentAmount: 2.291 },
    { paymentAmount: 2.3 },
    { paymentAmount: -2.29 },
    { totalPrice: 3.01 },
    { items: [{ ...line, price: 0 }] },
    { items: [{ ...line, totalPrice: 2 }] },
  ]) {
    await assert.rejects(
      fixture([point], page([{ ...sale, ...patch }])).api.auditDay(1, day),
      rejected("amount"),
    );
  }
  for (const totals of [
    [],
    [aggregate, aggregate],
    [{ ...aggregate, pointOfSaleId: 2 }],
    [{ ...aggregate, totalPaymentAmount: 3 }],
  ]) {
    await assert.rejects(
      fixture([point], page([sale]), page(totals)).api.auditDay(1, day),
      rejected("totals"),
    );
  }
});

test("a confirmed empty day differs from a wrong Page, partial response or missing aggregate", async () => {
  const empty = { ...page([]), totalPages: 1 };
  const { api } = fixture([point], empty, page([{ ...aggregate, totalPaymentAmount: 0 }]));
  assert.deepEqual(await api.auditDay(1, day), {
    day,
    pointOfSaleId: 1,
    sales: [],
    lineCount: 0,
    unitCount: 0,
    totalCents: 0,
  });
  for (const malformed of [
    page([], 1000, 44),
    page([], 1, 44),
    { ...empty, items: null },
    { ...empty, hasNextPage: true },
    { ...empty, hasPreviousPage: true },
    { ...empty, pageSize: 1 },
    { ...empty, totalPages: 2 },
    { ...empty, pageIndex: 0 },
  ]) {
    await assert.rejects(fixture([point], malformed).api.auditDay(1, day), rejected("pagination"));
  }
  await assert.rejects(fixture([point], empty, page([aggregate])).api.auditDay(1, day), rejected("totals"));
});

test("pages advance from one, reject duplicates across pages, detect inconsistent totals and cap calls", async () => {
  const items = Array.from({ length: 1000 }, (_, index) => ({
    ...sale,
    uuid: "bf000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
  }));
  const first = page(items, 1, 1001);
  const next = page([sale], 2, 1001);
  const ok = fixture([point], first, next, page([{ ...aggregate, totalPaymentAmount: 2292.29 }]));
  const result = await ok.api.auditDay(1, day);
  assert.equal(result.sales.length, 1001);
  assert.equal(result.unitCount, 3003);
  assert.equal(result.totalCents, 229229);
  assert.deepEqual(
    ok.calls.slice(1).map((c) => c.url.searchParams.get("Page")),
    ["1", "2", "1"],
  );
  const replay = page([{ ...sale, uuid: items[0].uuid.toUpperCase() }], 2, 1001);
  await assert.rejects(fixture([point], first, replay).api.auditDay(1, day), rejected("duplicate"));
  await assert.rejects(
    fixture([point], first, page([sale, sale], 2, 1002)).api.auditDay(1, day),
    rejected("pagination"),
  );
  const excessive = fixture([point], page(items, 1, 100000));
  await assert.rejects(excessive.api.auditDay(1, day), rejected("limit"));
  assert.equal(excessive.calls.length, 2);
});

test("errors never expose the Bearer, provider body or raw exception, and there is no automatic retry", async () => {
  for (const [status, code] of [
    [401, "unauthorized"],
    [403, "unauthorized"],
    [429, "rate_limited"],
    [302, "unavailable"],
    [503, "unavailable"],
  ] as const) {
    const { api, calls } = fixture(new Response(key, { status }));
    await assert.rejects(api.listPointsOfSale(), rejected(code));
    assert.equal(calls.length, 1);
  }
  await assert.rejects(
    fixture(new Error("provider echoed " + key)).api.listPointsOfSale(),
    rejected("unavailable"),
  );
  const json = { headers: { "content-type": "application/json" } };
  await assert.rejects(fixture(new Response(key, json)).api.listPointsOfSale(), rejected("response"));
  await assert.rejects(fixture(new Response("<html>")).api.listPointsOfSale(), rejected("response"));
  await assert.rejects(
    fixture(new Response(" ".repeat(4 * 1024 * 1024 + 1), json)).api.listPointsOfSale(),
    rejected("limit"),
  );
});

test("an expired audit budget prevents all outgoing traffic", async (t) => {
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  const { api, calls } = fixture();
  await assert.rejects(api.listPointsOfSale(), rejected("timeout"));
  assert.equal(calls.length, 0);
});

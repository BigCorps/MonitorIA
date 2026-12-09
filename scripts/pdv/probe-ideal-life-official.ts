import { createAdminClient } from "../../src/lib/supabase/admin";
import { decryptPdvCredentials, getOfficialPdvCredentials } from "../../src/pdv-legal/credentials";
import { requestPdvClientCredentials, readPdvSaleDetail } from "../../src/pdv-legal/official-api";
import { buildPdvLegalReadUrl } from "../../src/pdv-legal/read-client";
import { getAuthorizedPdvBranches } from "../../src/pdv-legal/authorized-terminals";
import { makePdvGlobalReadBudget } from "../../src/pdv-legal/supabase-rpc-adapter";
import { setTimeout as delay } from "node:timers/promises";

const org = "551ce365-83ed-40b4-9b28-574e0adb228f";
const branch = "37766";
const known = "1612096931";
const knownTerminal = "8CFE728B0857";
const fields = ["dtAbertura", "dtRecebimento", "dtMovimento", "dtEstorno", "dtVenda"];
const safeDate = (value: unknown) =>
  typeof value === "string" && /^20\d\d-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/.test(value) ? value : null;
const report = (result: object) => console.info("pdv_official_probe", JSON.stringify(result));

async function run() {
  const env = process.env;
  if (env.VERCEL_ENV !== "production" || env.PDV_LEGAL_PILOT_ORGANIZATION_ID !== org ||
      env.PDV_LEGAL_PILOT_BRANCH_CODE !== branch ||
      env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED !== "true" ||
      env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED !== "true" ||
      Date.now() > Date.parse("2026-12-09T19:00:00Z")) return;
  const terms = getAuthorizedPdvBranches(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON, org).find(b => b.code === branch)?.terminalIds;
  if (!terms?.includes(knownTerminal) || !env.PDV_LEGAL_CREDENTIALS_KEY_B64)
    throw new Error("pdv_probe_environment_incomplete");
  const admin = createAdminClient();
  const result = await admin.from("pdv_legal_connections").select("credential_ciphertext,status")
    .eq("organization_id", org).maybeSingle();
  if (result.error || result.data?.status !== "paused" || !result.data.credential_ciphertext)
    throw new Error("pdv_probe_connection_unavailable");
  const credentials = getOfficialPdvCredentials(
    decryptPdvCredentials(org, result.data.credential_ciphertext, env.PDV_LEGAL_CREDENTIALS_KEY_B64), branch);
  if (!credentials) throw new Error("pdv_probe_official_not_configured");

  const reserve = makePdvGlobalReadBudget(async (name, args) => admin.rpc(name, args), org);
  let calls = 0, lastCall = 0, lastStatus: number | null = null, rateLimited = false;
  const request: typeof fetch = async (url, init) => {
    if (calls >= 24 || rateLimited) throw new Error("pdv_rate_limited");
    const target = new URL(String(url));
    if (target.origin !== "https://api.pdvlegal.com.br") throw new Error("pdv_origin_not_allowed");
    await delay(Math.max(0, 1100 - (Date.now() - lastCall)));
    for (let attempt = 0; ; attempt++) {
      try { await reserve(); break; }
      catch (error) {
        if (!(error instanceof Error) || error.message !== "pdv_rate_limited" || attempt >= 3) throw error;
        await delay(1100);
      }
    }
    calls++;
    lastCall = Date.now();
    lastStatus = null;
    const reply = await fetch(target, { ...init, signal: AbortSignal.timeout(9000), redirect: "error" });
    lastStatus = reply.status;
    rateLimited = reply.status === 429;
    return reply;
  };
  const grant = await requestPdvClientCredentials(credentials, request);
  report({ authStatus: lastStatus, expiresIn: grant.expiresIn });
  const headers = { Authorization: `Bearer ${grant.accessToken}`, clientid: branch, Accept: "application/json" };
  const day = "2026-12-09";

  async function probe(label: string, from: string, to: string, size = 25, cap = 3) {
    const rows: Record<string, unknown>[] = [];
    const pages: {status:number; current:unknown; count:number}[] = [];
    let totalRecords: number | null = null, totalPages: number | null = null, stable = true;
    for (let page = 1; page <= cap && !rateLimited; page++) {
      const url = buildPdvLegalReadUrl("/v1/venda", {
        DataInicial: from, DataFinal: to, Filiais: branch, Pagina: String(page), MaxRegistros: String(size),
      });
      const reply = await request(url, { headers, cache: "no-store" });
      if (!reply.ok) { pages.push({ status: reply.status, current: null, count: 0 }); break; }
      const data = await reply.json();
      const pageRows = Array.isArray(data?.data) ? data.data : [];
      const count = Number.isInteger(data?.total_records) ? data.total_records : null;
      const pagination = Number.isInteger(data?.total_pages) ? data.total_pages : null;
      const current = Number.isInteger(data?.current_page) ? data.current_page : null;
      pages.push({ status: reply.status, current, count: pageRows.length });
      if (!Array.isArray(data?.data) || current !== page || count === null || pagination === null ||
          data.total_on_this_page !== pageRows.length ||
          (page > 1 && (count !== totalRecords || pagination !== totalPages))) stable = false;
      if (page === 1) { totalRecords = count; totalPages = pagination; }
      rows.push(...pageRows.filter((row: unknown) => !!row && typeof row === "object" && !Array.isArray(row)));
      if (pagination === null || page >= pagination || current !== page) break;
    }
    const allowed = rows.filter(row => String(row.lojaId) === branch && typeof row.terminalId === "string" &&
      terms!.includes(row.terminalId.toUpperCase()));
    const ids = new Set(allowed.map(row => `${String(row.terminalId).toUpperCase()}:${row.vendaId}`));
    const target = allowed.find(row => String(row.vendaId) === known && String(row.terminalId).toUpperCase() === knownTerminal);
    const dates = Object.fromEntries(fields.flatMap(field => {
      const ordered = allowed.map(row => safeDate(row[field])).filter((value): value is string => !!value);
      if (!ordered.length) return [];
      const sorted = [...ordered].sort();
      return [[field, { min: sorted[0], max: sorted.at(-1),
        count: sorted.length, withinLocalInput: ordered.filter(value => value.slice(0,19) >= from.slice(0,19) && value.slice(0,19) <= to.slice(0,19)).length,
        ascending: ordered.every((value, index) => index === 0 || value >= ordered[index-1]),
        descending: ordered.every((value, index) => index === 0 || value <= ordered[index-1]) }]];
    }));
    report({ label, totalRecords, totalPages, pages, stable, authorized: allowed.length, duplicateKeys: allowed.length - ids.size,
      normalizedTerminalMatches: allowed.filter(row => row.terminalId !== String(row.terminalId).toUpperCase()).length,
      summaryFieldsPresent: target ? ["valorTotal","valorCancelamento","isCancelado","isEstornado","dtAlteracao","quantidadeItens","formaPgtos"].filter(f => Object.hasOwn(target, f)) : undefined,
      knownSale: !!target, knownDates: target ? Object.fromEntries(fields.map(f => [f, safeDate(target[f])])) : undefined, dates });
  }

  await probe("A", day + "T12:15:00-03:00", day + "T12:21:00-03:00");
  await probe("B", day + "T12:15:00", day + "T12:21:00");
  await probe("C", day + "T15:15:00Z", day + "T15:21:00Z");
  await probe("D", day + "T00:00:00", day + "T23:59:59");
  await probe("E", day, day);
  await probe("short-offset", day + "T15:05:00-03:00", day + "T15:12:00-03:00", 25, 1);
  await probe("short-naive", day + "T15:05:00", day + "T15:12:00", 25, 1);
  await probe("after-last-naive", day + "T15:12:00", day + "T15:13:00", 25, 1);
  await probe("past-final-naive", day + "T12:15:00", day + "T12:15:01", 25, 1);
  await probe("day-page-size-100", day, day, 100, 2);
  await probe("D-page-size-5", day + "T00:00:00", day + "T23:59:59", 5, 5);
  if (!rateLimited && calls < 24) {
    const detail = await readPdvSaleDetail({ accessToken: grant.accessToken, clientId: branch },
      { vendaId: known, terminalId: knownTerminal, branchId: branch }, branch, request);
    report({ detailStatus: lastStatus, knownSale: true, openedAt: safeDate(detail.openedAt), receivedAt: safeDate(detail.receivedAt),
      itemCount: detail.items.length, cancelled: detail.hasCancellation, reversed: detail.reversed, calls });
  }
}

void run().catch(error => {
  const code = error instanceof Error && /^pdv_[a-z_]+$/.test(error.message) ? error.message : "unclassified";
  report({ failed: code });
});

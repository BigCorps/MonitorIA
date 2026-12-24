/** Eligibility for internal review after binding and normalizing provider data.
 * No access to images, storage, AI clients or checkout actions.
 */
import type { ComparisonPlan } from "../lib/visit-comparison";
import type { OniiTransaction, OniiDailySnapshot } from "./onii-daily-snapshot";
import { oniiDayWindow, oniiLocalDay, validOniiDay } from "./onii-daily-archive";

export const fields = Object.freeze([
  "saleId", "transactionAt", "saleOpenedAt", "receiptAt", "paymentCompletedAt",
  "paymentStatus", "itemLines", "netQuantity", "itemCancellation", "reversal",
  "doorOpenedAt", "doorClosedAt", "accessGrantedAt", "visitSession",
  "customerReference", "customerNameAvailable",
] as const);
export type Field = typeof fields[number];
export type Availability = "confirmed" | "missing" | "unverified" | "conflict";
export type Matrix = Readonly<Partial<Record<Field, Availability>>>;
export type Scope = Readonly<{
  organization: string; site: string; bindingRevision: string;
  /** Authority-issued terminal set and visit + source + revision reference (no PII). */
  terminalScope: string; assessmentKey: string;
}>;
export type Outcome = "paid" | "cancelled" | "declined" | "pending" | "expired" | "reversed" | "unknown";
type AvailabilityReport = Readonly<{
  scope: Scope;
  /** Profile selected by provider/version and authorized site bindings. */
  declared: Matrix;
  /** Presence and semantic validity in this record, or this window for no match. */
  observed: Matrix;
}>;
export type FieldReport = AvailabilityReport & (
  | Readonly<{kind:"transaction"; outcome:Outcome; itemCancellationObserved:boolean|null}>
  | Readonly<{kind:"window"; candidateCount:number; allRevisionsSettled:boolean}>
);

export function sameScope(expected: Scope, actual: Scope): boolean {
  const keys = ["organization", "site", "bindingRevision", "terminalScope", "assessmentKey"] as const;
  return keys.every(k => typeof expected?.[k] === "string" &&
    expected[k].trim().length > 0 && expected[k] === actual?.[k]);
}

/** Fresh allowlisted object only. Unknown columns cannot activate a feature. */
export function resolveFields(expected: Scope, report: AvailabilityReport): Readonly<Record<Field, Availability>> {
  if (!sameScope(expected, report.scope)) throw new Error("visit_scope_mismatch");
  const resolved = {} as Record<Field, Availability>;
  for (const k of fields) {
    const declared = report.declared?.[k], observed = report.observed?.[k];
    if (declared === "conflict" || observed === "conflict") resolved[k] = "conflict";
    else if (declared === "missing" && observed === "confirmed") resolved[k] = "unverified";
    else if (declared === "missing" || observed === "missing") resolved[k] = "missing";
    else if (declared === "confirmed" && observed === "confirmed") resolved[k] = "confirmed";
    else resolved[k] = "unverified";
  }
  return Object.freeze(resolved);
}

export type VisitContext = Readonly<{
  scope: Scope;
  /** Complete only after all relevant sources, channels and late revisions are covered. */
  fiscalCoverage: "complete" | "partial" | "waiting" | "unavailable";
  relevantVideoComplete: boolean;
  clocksConsistent: boolean;
  /** Set by the common matcher after deduplication and checking competing visits. */
  link: "none" | "time_only" | "ambiguous" | "isolated_visit" | "shared_session";
  /** A second compatible purchase may explain an earlier failed attempt. */
  alternativesResolved: boolean;
  goodsAtExitObserved: boolean;
  quantitiesComparable: boolean;
  independentCountsReady: boolean;
}>;

/** Return eligible reviews only. The existing fiscal engine owns the actual comparison. */
export function visitCapabilities(expected: Scope, report: FieldReport, ctx: VisitContext) {
  if (!sameScope(expected, ctx.scope)) throw new Error("visit_scope_mismatch");
  const data = resolveFields(expected, report);
  const ok = (key: Field) => data[key] === "confirmed";
  const warnings: string[] = [];
  const complete = ctx.fiscalCoverage === "complete";
  const visual = ctx.relevantVideoComplete === true && ctx.clocksConsistent === true;
  const anchor = ok("transactionAt") || ok("receiptAt") || ok("paymentCompletedAt");
  const outcome = report.kind === "transaction" ? report.outcome : null;
  const noMatch = ctx.link === "none" && report.kind === "window" &&
    report.candidateCount === 0 && report.allRevisionsSettled === true;
  const sharedSession = report.kind === "transaction" && ctx.link === "shared_session" && ok("visitSession");
  const unique = ctx.link === "isolated_visit" || sharedSession;
  const conflict = fields.some(k => k !== "customerNameAvailable" && data[k] === "conflict");
  const canReview = complete && visual && !conflict && ctx.alternativesResolved === true &&
    ok("saleId") && ok("paymentStatus") && anchor;
  const linked = canReview && unique && report.kind === "transaction";
  const paid = linked && outcome === "paid";
  const compareUnits = paid && ok("netQuantity") && ctx.quantitiesComparable === true &&
    ctx.independentCountsReady === true;
  if (ctx.fiscalCoverage === "unavailable")
    warnings.push("Sem vendas disponíveis neste período, a análise utiliza apenas as imagens.");
  else if (!complete) warnings.push("As vendas do período ainda não estão completas. A conferência de pagamento ficou pendente.");
  if (!visual) warnings.push("Há lacunas nas imagens ou nos horários. A visita exige conferência manual.");
  if (conflict) warnings.push("As fontes apresentam dados conflitantes. A comparação automática foi suspensa.");
  if (!ok("paymentStatus") || !ok("saleId") || !anchor)
    warnings.push("Faltam dados de venda para conferir o pagamento desta visita.");
  if (anchor && !ok("paymentCompletedAt"))
    warnings.push("O horário disponível pode ser diferente do momento do pagamento.");
  if (!ok("itemCancellation"))
    warnings.push("O relatório não permite conferir cancelamentos individuais de produtos.");
  if (!sharedSession && !noMatch && ctx.fiscalCoverage !== "unavailable")
    warnings.push("Sem uma sessão comum entre acesso e compra, pode haver mais alertas incorretos em visitas simultâneas.");
  if ((!unique && !noMatch) || (report.kind === "window" && !noMatch) || ctx.alternativesResolved !== true)
    warnings.push("A compra não pôde ser vinculada com segurança a esta visita.");
  if (outcome === "paid" && !compareUnits)
    warnings.push("A quantidade paga e a quantidade observada não puderam ser comparadas.");
  if (outcome === "unknown" || outcome === "pending")
    warnings.push("O pagamento ainda não tem uma situação definitiva.");
  return {
    version: 1 as const, data, warnings,
    doorTimeline: !conflict && ctx.clocksConsistent === true && ok("doorOpenedAt") && ok("doorClosedAt"),
    accessSessionContext: sharedSession && visual && !conflict,
    reviewExitWithoutSale: canReview && noMatch && ctx.goodsAtExitObserved === true,
    reviewInterruptedPurchase: linked && ctx.goodsAtExitObserved === true &&
      (outcome === "declined" || outcome === "cancelled" || outcome === "expired" ||
        (outcome === "reversed" && ok("reversal"))),
    compareUnits,
    reviewItemCancellation: paid && ok("itemLines") && ok("itemCancellation") &&
      report.kind === "transaction" && report.itemCancellationObserved === true &&
      ctx.goodsAtExitObserved === true,
    individualAttribution: "unconfirmed" as const,
  };
}

export function oniiVisitOutcome(status: string): Outcome {
  return status === "Sucesso" ? "paid" :
    status === "Cancelada" ? "cancelled" : status === "Recusada" ? "declined" :
    status === "Pendente" ? "pending" : status === "expired" ? "expired" : "unknown";
}

function transactionFields(scope: Scope, t: OniiTransaction): FieldReport {
  const outcome = oniiVisitOutcome(t.status);
  const declared: Matrix = {
    saleId:"confirmed", transactionAt:"confirmed", paymentStatus:"confirmed",
    itemLines:"confirmed", netQuantity:"confirmed", itemCancellation:"missing",
    paymentCompletedAt:"missing", customerNameAvailable:"missing",
  };
  const observed: Matrix = {
    saleId: t.sourceSaleId?.trim() ? "confirmed" : "missing",
    transactionAt: /(?:Z|[+-]\d\d:\d\d)$/.test(t.sourceTransactionAt) &&
      Number.isFinite(Date.parse(t.sourceTransactionAt)) ? "confirmed" : "unverified",
    paymentStatus: outcome === "unknown" ? "unverified" : "confirmed",
    itemLines: Array.isArray(t.items) && t.items.length > 0 ? "confirmed" : "missing",
    netQuantity: outcome === "paid" && typeof t.paidQuantityMilli === "string" &&
      /^\d+$/.test(t.paidQuantityMilli) ? "confirmed" : "missing",
    itemCancellation:"missing", paymentCompletedAt:"missing", customerNameAvailable:"missing",
  };
  return {scope, kind:"transaction", outcome, declared, observed, itemCancellationObserved:null};
}

/** Inputs come from the authorized fiscal module and the canonical normalizer,
 * never from raw upload headers. Keep the window separate from each transaction.
 * In particular, an empty upload cannot prove a day with no payments.
 */
export function oniiVisitFields(plan: ComparisonPlan, localDate: string, source: {
  scope: Scope; snapshot: OniiDailySnapshot;
}): readonly FieldReport[] {
  if (plan.mode !== "compare" || plan.source.provider !== "onii" ||
      plan.source.timeZone !== "America/Sao_Paulo") throw new Error("visit_source_mismatch");
  const expected = plan.source;
  const s = source.snapshot;
  if (!sameScope(plan.scope, source.scope) || s.version !== 1 ||
      s.timestampKind !== "transaction_reported_gmt_minus_3" ||
      !validOniiDay(localDate) || s.localDate !== localDate ||
      s.organizationId !== plan.scope.organization ||
      !expected.moduleId.trim() || s.moduleId !== expected.moduleId ||
      !expected.branchCode.trim() || s.branchCode !== expected.branchCode ||
      !expected.terminalId.trim() || s.terminalId !== expected.terminalId) {
    throw new Error("visit_source_mismatch");
  }
  if (!s.transactions.length) throw new Error("visit_empty_snapshot");
  const {fromMs, toMs} = plan.window;
  const day = oniiDayWindow(localDate);
  if (Date.parse(day.start) >= toMs || Date.parse(day.end) <= fromMs) throw new Error("visit_day_mismatch");
  if (Date.parse(day.end) > plan.checkedAtMs) throw new Error("visit_day_pending");
  const ids = new Set<string>();
  const matches: FieldReport[] = [];
  for (const t of s.transactions) {
    const at = Date.parse(t.sourceTransactionAt);
    if (!Number.isFinite(at) || oniiLocalDay(at) !== s.localDate ||
        !t.identity || ids.has(t.identity)) throw new Error("visit_invalid_transaction");
    ids.add(t.identity);
    if (at >= fromMs && at < toMs) matches.push(transactionFields(plan.scope, t));
  }
  // No matches is not by itself proof of fiscal coverage, particularly across midnight.
  return matches;
}

"""Syndata pilot adapter. Pure mapping; no network or writes to Firebird.

All values are native driver values, not formatted IBExpert CSV strings.
The caller must supply one consistent read-only snapshot, an approved terminal
inventory and any previously accepted receipt for the same store/order.
Unknown states are held, not silently classified as loss or payment.
"""
from datetime import datetime, date, time
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo
from outbox import normalize
from fiscal_details import build_details, normalize_details

PAID = {"VDA HOMOLOG", "VENDA SEPD"}
CANCELLED = {"HOMOLOG CANCEL"}

def text(value):
    return "" if value is None else str(value).strip().upper()

def amount(value):
    if value is None or isinstance(value, (float, bool)):
        raise ValueError("missing or inexact decimal")
    d = Decimal(value)
    if not d.is_finite() or d < 0:
        raise ValueError("invalid decimal")
    return d

def stamp(day, clock):
    if day is None and clock is None:
        return None
    if not isinstance(day, date) or not isinstance(clock, time) or clock.tzinfo is not None:
        raise ValueError("incomplete local timestamp")
    return datetime.combine(day, clock, tzinfo=ZoneInfo("America/Sao_Paulo")).isoformat()

def identifier(value):
    if value is None or isinstance(value, bool) or not str(value).strip():
        raise ValueError("missing identifier")
    return str(value).strip()

def outcome(state, reason, sale=None):
    return {"state": state, "reason": reason, "sale": sale}

def map_order(order, items, payments, movements, terminals, allowed_terminals, previous=None):
    """terminals maps a session to a collection of currently registered terminal IDs.
    Only a store-scoped, operator-approved session inventory may be passed.
    previous must be the immutable prior receipt for this exact source key.
    """
    try:
        return _map(order, items, payments, movements, terminals, allowed_terminals, previous)
    except (ValueError, InvalidOperation, KeyError, TypeError, OverflowError):
        return outcome("review", "invalid_or_unrepresentable_data")

def _map(o, items, payments, movements, terminals, allowed, previous):
    branch, sale_id = identifier(o["LOJA"]), identifier(o["CODIGO"])
    state = text(o["SITUACAO"])
    if previous is not None:
        if (previous.get("source"), previous.get("branchCode"), previous.get("saleId")) != ("syndata", branch, sale_id):
            return outcome("review", "prior_identity_conflict")
        if previous.get("terminalId") not in allowed:
            return outcome("review", "prior_terminal_not_authorized")
    cancel_at = stamp(o.get("DATA_CANCEL"), o.get("HORA_CANCEL"))
    if state in CANCELLED or cancel_at or text(o.get("CUPOM_CANCELADO")) not in ("", "0"):
        if state not in CANCELLED or cancel_at is None:
            return outcome("review", "unconfirmed_cancellation")
        if previous is None:
            # Cancelled orders in the sample lose their MOVCAIXA association.
            return outcome("review", "cancelled_without_prior_terminal")
        # Whole-order reversal is not evidence that individual items were cancelled.
        reversed_sale=normalize({**previous, "isReversed": True, "reversedAt": cancel_at})
        # Preserve the original paid receipt; fill missing details only from
        # the same order when they reconcile with the original totals.
        if "fiscalDetails" not in reversed_sale:
            detail=build_details(items,payments,reversed_sale,stamp)
            if detail:
                try: reversed_sale["fiscalDetails"]=normalize_details(detail,reversed_sale)
                except ValueError: pass
        return outcome("ready", "whole_order_reversed",reversed_sale)
    if previous is not None and previous.get("isReversed"):
        return outcome("review", "reopened_reversal")
    if state == "PRECO" and not payments and not movements and previous is None:
        return outcome("ignored", "unpaid_quote")
    if state not in PAID:
        return outcome("review", "unknown_or_unpaid_status")
    opened = stamp(o.get("DATA"), o.get("HORA"))
    received = stamp(o.get("DATA_VENDA"), o.get("HORA_VENDA"))
    if opened is None or received is None or datetime.fromisoformat(opened) > datetime.fromisoformat(received):
        return outcome("review", "sale_time_uncertain")
    total, change = amount(o["VALOR_FINAL"]), amount(o["TROCO"])
    if not payments or any(text(p["IND_PGTO_REALIZADO"]) != "S" for p in payments):
        return outcome("review", "payment_not_confirmed")
    if sum((amount(p["VALOR"]) for p in payments), Decimal(0)) - change != total:
        return outcome("review", "payment_mismatch")
    if not movements:
        return outcome("review", "missing_cash_movement")
    candidates = set()
    for m in movements:
        if text(m["TIPO_LANCAMENTO"]) != "E" or text(m.get("EXCLUIDO")) not in ("", "N"):
            return outcome("review", "unvalidated_cash_movement")
        ids = terminals.get(identifier(m["SESSAO"]), ())
        if len(ids) != 1:
            return outcome("review", "ambiguous_session")
        candidates.add(identifier(next(iter(ids))))
    if len(candidates) != 1 or not candidates <= allowed:
        return outcome("review", "terminal_not_unique_or_authorized")
    terminal = next(iter(candidates))
    if previous and previous["terminalId"] != terminal:
        return outcome("review", "terminal_changed")
    if sum((amount(m["VALOR"]) for m in movements), Decimal(0)) != total:
        return outcome("review", "cash_mismatch")
    if not items:
        return outcome("review", "missing_items")
    gross = Decimal(0)
    for i in items:
        gross += amount(i["QUANTIDADE"])
        # Verified on Syndata: an uncancelled item may have a NULL date
        # and the native Firebird TIME 00:00:00 as a default, not a cancellation.
        # Do not interpret an actual cancellation or contradictory flags as normal.
        cancel_clock = i.get("HORA_CANC")
        if (text(i.get("CANCELADO")) != "N" or i.get("DATA_CANC") is not None
                or (cancel_clock is not None and cancel_clock != time(0))):
            return outcome("review", "partial_cancellation_unvalidated")
    sale = normalize(dict(branchCode=branch, terminalId=terminal, saleId=sale_id,
        openedAt=opened, receivedAt=received, reversedAt=None, hasPaymentRecord=True,
        isReversed=False, hasItemCancellation=False, registeredUnits=gross,
        cancelledUnits=Decimal(0), totalAmount=total))
    detail=build_details(items,payments,sale,stamp)
    # Preserve previously accepted optional details when a subsequent scan
    # has the same base quantities and payment total but missing detail fields.
    if previous and all(previous.get(k)==sale[k] for k in ("registeredUnits","cancelledUnits","totalAmount")):
        old=previous.get("fiscalDetails")
        if old:
            detail={**old,**(detail or {})}
    if detail:
        try: sale["fiscalDetails"]=normalize_details(detail,sale)
        except ValueError: pass
    return outcome("ready", "reconciled_sale", sale)

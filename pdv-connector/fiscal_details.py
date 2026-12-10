"""Versioned, optional fiscal details; independent of the visual pipeline.
Never serialize free-text customer fields or payment transaction identifiers."""
from decimal import Decimal, InvalidOperation
import json
import unicodedata

def _text(value, limit):
    if value is None or isinstance(value, bool):
        raise ValueError("detail_text")
    value = str(value).strip()
    if not value or len(value)>limit or any(ord(c)<32 for c in value):
        raise ValueError("detail_text")
    return value

def _money(value, places):
    if value is None or isinstance(value,(float,bool)):
        raise ValueError("detail_decimal")
    d=Decimal(value)
    if not d.is_finite() or not 0<=d<Decimal("100000000000"):
        raise ValueError("detail_decimal")
    q=d.quantize(Decimal(1).scaleb(-places))
    if q!=d: raise ValueError("detail_precision")
    return format(q,"f")

def _method(label):
    s=" ".join(unicodedata.normalize("NFKD",label or "").encode("ascii","ignore").decode().upper().split())
    if s in ("PIX","PIX TEF"): return "pix"
    if s in ("DEBITO","DEBITO TEF","CARTAO DE DEBITO"): return "debit"
    if s in ("CREDITO","CREDITO TEF","CARTAO DE CREDITO"): return "credit"
    if s=="DINHEIRO": return "cash"
    return "other" if s else "unknown"

def _unique(rows):
    return len({r["lineId"] for r in rows})==len(rows)

def build_details(items,payments,base,stamp):
    details={"version":1}
    # Keep each capability independent. A missing optional field must not
    # interrupt the proven receipt path or falsely represent a zero.
    try:
        if not 1<=len(items)<=100: raise ValueError("detail_limit")
        lines=[]
        for i in items:
            q=_money(i["QUANTIDADE"],3)
            if str(i["CANCELADO"]).strip().upper()!="N": raise ValueError("unhomologated_cancellation")
            lines.append(dict(lineId=_text(i["ITEM"],80),productCode=_text(i["CODIGO"],80),
                name=_text(i["DESCRICAO"],200),unit=_text(i["UNIDADE"],20),quantity=q,
                cancelledQuantity="0.000",unitPrice=_money(i["VL_UNITARIO"],4),
                totalAmount=_money(i["VALOR_FINAL_ITEM"],2),discount=_money(i["VALOR_DESCONTO"],2),
                recordedAt=stamp(i.get("DATA_LACTO"),i.get("HORA_LACTO")),cancelledAt=None))
        if not _unique(lines) or sum(Decimal(i["quantity"]) for i in lines)!=Decimal(base["registeredUnits"]) or Decimal(base["cancelledUnits"])!=0:
            raise ValueError("detail_quantity")
        details["items"]=lines
    except (KeyError,TypeError,ValueError,InvalidOperation,OverflowError):
        pass
    try:
        if not 1<=len(payments)<=20: raise ValueError("detail_limit")
        lines=[]
        for p in payments:
            name=_text(p["PAYMENT_DESCRIPTION"],200) if p.get("PAYMENT_DESCRIPTION") else None
            lines.append(dict(lineId=_text(p["ORDEM"],80),code=_text(p["COD_FORMA_PG"],80),
                label=name,method=_method(name),amount=_money(p["VALOR"],2),
                change=_money(p["TROCO_RATEADO"],2),discount=_money(p["DESCONTO_RATEADO"],2)))
        if not _unique(lines) or any(Decimal(i["change"])>Decimal(i["amount"]) for i in lines) or sum(Decimal(i["amount"])-Decimal(i["change"]) for i in lines)!=Decimal(base["totalAmount"]):
            raise ValueError("detail_payment_total")
        details["payments"]=lines
    except (KeyError,TypeError,ValueError,InvalidOperation,OverflowError):
        pass
    return details if len(details)>1 else None

def normalize_details(value,base):
    # Strict allowlist at the persistent outbox boundary. Old receipts remain
    # byte-for-byte canonical when details are absent.
    if not isinstance(value,dict) or value.get("version")!=1 or set(value)-{"version","items","payments"}:
        raise ValueError("detail_contract")
    result={"version":1}
    for key,fields,cap in (
        ("items",{"lineId","productCode","name","unit","quantity","cancelledQuantity","unitPrice","totalAmount","discount","recordedAt","cancelledAt"},100),
        ("payments",{"lineId","code","label","method","amount","change","discount"},20)):
        if key not in value: continue
        rows=value[key]
        if not isinstance(rows,list) or not 1<=len(rows)<=cap or any(not isinstance(r,dict) or set(r)!=fields for r in rows) or not _unique(rows):
            raise ValueError("detail_contract")
        result[key]=rows
    if len(result)==1: raise ValueError("detail_contract")
    # Bound encoded request even when product descriptions contain Unicode.
    if len(json.dumps(result,separators=(",",":")).encode())>110000:
        raise ValueError("detail_limit")
    return result

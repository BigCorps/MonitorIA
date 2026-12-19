"""Parameterized read-only queries; production caller owns a read-only transaction.
No unrestricted SQL from the dashboard. No raw personal/payment identifier fields.
These queries are candidate Firebird 3 SQL, not yet executed on the customer's DB.
"""
from datetime import date

# Fixed size, composite keyset, store-scoped date window. No SELECT *.
ORDERS = """
SELECT FIRST 100 p.CODIGO, p.LOJA, p.DATA, p.HORA,
    p.DATA_VENDA, p.HORA_VENDA, p.SITUACAO, p.CUPOM_CANCELADO,
    p.DATA_CANCEL, p.HORA_CANCEL, p.VALOR_FINAL, p.TROCO
FROM PEDIDOS p
WHERE p.LOJA = ? AND p.DATA_VENDA >= ? AND p.DATA_VENDA <= ?
    AND (p.DATA_VENDA > ? OR (p.DATA_VENDA = ? AND p.CODIGO > ?))
ORDER BY p.DATA_VENDA, p.CODIGO
"""
REVERSED = """
SELECT FIRST 100 p.CODIGO, p.LOJA, p.DATA, p.HORA,
    p.DATA_VENDA, p.HORA_VENDA, p.SITUACAO, p.CUPOM_CANCELADO,
    p.DATA_CANCEL, p.HORA_CANCEL, p.VALOR_FINAL, p.TROCO
FROM PEDIDOS p
WHERE p.LOJA = ? AND p.DATA_CANCEL >= ? AND p.DATA_CANCEL <= ?
    AND (p.DATA_CANCEL > ? OR (p.DATA_CANCEL = ? AND p.CODIGO > ?))
ORDER BY p.DATA_CANCEL, p.CODIGO
"""
ITEMS = """
SELECT ITEM, CODIGO, QUANTIDADE, CANCELADO, DATA_CANC, HORA_CANC,
    DESCRICAO, UNIDADE, VL_UNITARIO, VALOR_FINAL_ITEM, VALOR_DESCONTO,
    DATA_LACTO, HORA_LACTO
FROM PEDITEM WHERE NUMERO_PEDIDO = ? ORDER BY ITEM
"""
PAYMENTS = """
SELECT G.ORDEM, G.VALOR, G.IND_PGTO_REALIZADO, G.PAGTO_AUTORIZADO,
    G.COD_FORMA_PG, G.TROCO_RATEADO, G.DESCONTO_RATEADO,
    C.DESCRICAO AS PAYMENT_DESCRIPTION
FROM PEDPAGTO G LEFT JOIN CONDPAGTO C ON C.CODIGO = G.COD_FORMA_PG
WHERE G.NUM_PEDIDO = ? ORDER BY G.ORDEM
"""
MOVEMENTS = """
SELECT NR_LANCAMENTO, SESSAO, TIPO_LANCAMENTO, VALOR, EXCLUIDO
FROM MOVCAIXA WHERE LOJA = ? AND PEDIDO_VENDA = ?
ORDER BY NR_LANCAMENTO
"""
TERMINALS = "SELECT CODIGO, SESSAO_CAIXA FROM CONFIG_TERMINAL ORDER BY CODIGO"

def rows(cursor, query, params=(), maximum=10000):
    cursor.execute(query, params)
    names = [c[0].upper() for c in cursor.description]
    result = cursor.fetchmany(maximum+1)
    if len(result) > maximum:
        raise ValueError("diagnostic_read_limit")
    return [dict(zip(names, row)) for row in result]

def page(cursor, store, start, end, after_day, after_id, *, cancellations=False):
    if not all(type(x) is date for x in (start, end, after_day)):
        raise ValueError("date required")
    if not start <= after_day <= end or (end-start).days > 31:
        raise ValueError("invalid bounded window")
    if type(store) is not int or store <= 0 or type(after_id) is not int or after_id < 0:
        raise ValueError("invalid source key")
    return rows(cursor, REVERSED if cancellations else ORDERS,
                (store, start, end, after_day, after_day, after_id), maximum=100)

def _decode_item_description(value):
    if isinstance(value, bytes):
        try:
            return value.decode("utf-8")
        except UnicodeDecodeError:
            return value.decode("cp1252")
    return value


def _item_rows(cursor, order_id):
    try:
        return rows(cursor, ITEMS, (order_id,))
    except UnicodeDecodeError:
        query = ITEMS.replace("DESCRICAO, UNIDADE",
            "CAST(DESCRICAO AS VARCHAR(4096) CHARACTER SET OCTETS) AS DESCRICAO, UNIDADE")
        result = rows(cursor, query, (order_id,))
        for item in result:
            item["DESCRICAO"] = _decode_item_description(item["DESCRICAO"])
        return result


def _payment_rows(cursor, order_id):
    try:
        return rows(cursor, PAYMENTS, (order_id,))
    except UnicodeDecodeError:
        query = PAYMENTS.replace("C.DESCRICAO AS PAYMENT_DESCRIPTION",
            "CAST(C.DESCRICAO AS VARCHAR(4096) CHARACTER SET OCTETS) AS PAYMENT_DESCRIPTION")
        result = rows(cursor, query, (order_id,))
        for payment in result:
            payment["PAYMENT_DESCRIPTION"] = _decode_item_description(
                payment["PAYMENT_DESCRIPTION"])
        return result


def order_by_id(cursor, store, order_id):
    if type(store) is not int or store <= 0:
        raise ValueError("invalid_store")
    if type(order_id) is not int or order_id <= 0:
        raise ValueError("invalid_order")
    query = ORDERS.split("FROM PEDIDOS p", 1)[0]
    query += "FROM PEDIDOS p WHERE p.LOJA = ? AND p.CODIGO = ?"
    result = rows(cursor, query, (store, order_id), maximum=1)
    return result[0] if result else None


def details(cursor, store, order_id):
    # IDs originate from a store-scoped order page, never from remote SQL.
    if type(store) is not int or store <= 0 or type(order_id) is not int or order_id <= 0:
        raise ValueError("invalid source key")
    return (_item_rows(cursor, order_id), _payment_rows(cursor, order_id),
            rows(cursor, MOVEMENTS, (store, order_id)))

def terminal_inventory(cursor):
    inventory = {}
    for row in rows(cursor, TERMINALS, maximum=100):
        if row["SESSAO_CAIXA"] is not None and row["CODIGO"] is not None:
            inventory.setdefault(str(row["SESSAO_CAIXA"]), set()).add(str(row["CODIGO"]))
    return inventory


def scoped_terminal_inventory(inventory, allowed_terminals, session_terminal_map=None):
    """Reconcile an operator-approved shift map against a live snapshot.
    No alias may override a registered terminal or an ambiguous session.
    A mapped physical terminal must currently own exactly one approved session.
    Never infer mappings for other sessions from the current registration.
    """
    if session_terminal_map is None:
        return inventory
    from control import parse_session_terminal_map
    allowed=set(allowed_terminals)
    mapping=parse_session_terminal_map(session_terminal_map,allowed)
    for session,terminal in mapping.items():
        if session in inventory and set(inventory[session])!={terminal}:
            raise ValueError("session_terminal_conflict")
    for terminal in allowed:
        current=[session for session,ids in inventory.items() if terminal in ids]
        if len(current)!=1 or mapping.get(current[0])!=terminal or set(inventory[current[0]])!={terminal}:
            raise ValueError("session_terminal_conflict")
    return {session:{terminal} for session,terminal in mapping.items()}

# Caller must use a stable per-window checkpoint, periodic overlap and a separate
# cancellation scan. Re-evaluate already known orders for partial changes.
# DATA_CANCEL plan/index and late changes without date remain unverified.
# Do not run this loop in production until plans, permissions, partial cancellation,
# store/session stability, and a durable unresolved-record queue are homologated.

/* Syndata / Firebird 3.0. Diagnostic only.
   Run once with a dedicated read-only transaction.
   No customer, employee, card, address or free-text fields.
   Date window and row limit are for inspection, not a production cursor. */
SELECT FIRST 30
    p.CODIGO, p.LOJA, p.CAIXA,
    p.DATA, p.HORA, p.DATA_VENDA, p.HORA_VENDA,
    p.DATA_FECHAM, p.HORA_FECHAM,
    p.SITUACAO, p.STATUS, p.PEDIDO_PDV_STATUS,
    p.CUPOM_CANCELADO, p.DATA_CANCEL, p.HORA_CANCEL,
    p.VALOR_FINAL, p.VL_LIQUIDO,
    p.NUMERO_ECF, p.NUMERO_CUPOM,
    (SELECT COUNT(*) FROM PEDITEM i
        WHERE i.NUMERO_PEDIDO = p.CODIGO) AS LINHAS_ITENS,
    (SELECT SUM(i.QUANTIDADE) FROM PEDITEM i
        WHERE i.NUMERO_PEDIDO = p.CODIGO) AS QUANTIDADE_BRUTA,
    (SELECT COUNT(*) FROM PEDPAGTO g
        WHERE g.NUM_PEDIDO = p.CODIGO) AS LINHAS_PAGAMENTO,
    (SELECT SUM(g.VALOR) FROM PEDPAGTO g
        WHERE g.NUM_PEDIDO = p.CODIGO) AS VALOR_PAGAMENTOS
FROM PEDIDOS p
WHERE p.DATA_VENDA >= CURRENT_DATE - 2
ORDER BY p.DATA_VENDA DESC, p.HORA_VENDA DESC, p.CODIGO DESC;

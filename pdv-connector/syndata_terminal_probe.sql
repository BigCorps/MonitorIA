/* Diagnostic only: current terminal registrations versus recent order-linked entries.
   Counts are distinct orders per store/session, not proof of payment or physical terminal.
   Run once in a read-only transaction; no credentials or personal data selected. */
WITH movimentos AS (
    SELECT m.LOJA, m.SESSAO,
        COUNT(DISTINCT m.PEDIDO_VENDA) AS PEDIDOS,
        MIN(m.DATA_HORA) AS PRIMEIRO_MOVIMENTO,
        MAX(m.DATA_HORA) AS ULTIMO_MOVIMENTO
    FROM MOVCAIXA m
    WHERE m.DATA_HORA >= CURRENT_DATE - 7
        AND m.PEDIDO_VENDA > 0
        AND m.TIPO_LANCAMENTO = 'E'
    GROUP BY m.LOJA, m.SESSAO
)
SELECT t.CODIGO AS TERMINAL,
    t.SESSAO_CAIXA AS SESSAO_CONFIG,
    m.LOJA,
    m.SESSAO AS SESSAO_MOVIMENTO,
    COALESCE(m.PEDIDOS, 0) AS PEDIDOS,
    m.PRIMEIRO_MOVIMENTO,
    m.ULTIMO_MOVIMENTO
FROM CONFIG_TERMINAL t
FULL OUTER JOIN movimentos m ON m.SESSAO = t.SESSAO_CAIXA
ORDER BY t.CODIGO, m.LOJA, m.SESSAO;

# Backend do piloto convencional da Dreams Foods

A ponte aproveita o recibo da PR #269 e usa a fila de ingestão, o checkpoint e o finalizador canônico atuais. O endpoint interno autentica um token por Agent e câmera e revalida organização, local, vínculo e entitlement. A lease e o recibo são idempotentes. A projeção fica restrita aos modos `shadow`, `canary`, `live` e `drain`.

Aplique a migration primeiro em banco descartável. Em produção, execute somente após confirmação do piloto, do plano de migração e da janela de lock. Mantenha o backend opt-in desligado até conferir a migration e o escopo das duas entradas. Em sombra, a publicação legada continua exclusiva. Em canário, um UUID de ativação reserva no máximo uma ingestão por câmera ao finalizador local. O modo live só deve ser selecionado depois de verificar o canário. As fontes, a ordem da ativação e o rollback estão no [runbook da estação](https://github.com/BigCorps/MonitorIA-Inference/blob/work/dreams-ordinary-events-operational/docs/operacional/ACONTECIMENTOS-DREAMS-FOODS.md).

## Consulta de capacidade

Execute como operador autorizado no banco, com parâmetro `$1` para o UUID da organização e `$2` para o início da janela observada. Use o modo separadamente quando comparar sombra e produção.

```sql
SELECT camera_id, ordinary_mode, count(*) AS receipts,
  count(*) FILTER (WHERE ordinary_result IS NULL) AS pending,
  count(*) FILTER (WHERE ordinary_result->>'reason'='deadline') AS expired,
  count(*) FILTER (WHERE ordinary_result->>'resolution'='local') AS deterministic,
  count(*) FILTER (WHERE ordinary_result->>'resolution'='background') AS static_background,
  count(*) FILTER (WHERE ordinary_result->>'resolution'='qwen') AS qwen_supported,
  count(*) FILTER (WHERE ordinary_result->>'resolution'='inconclusive'
                      OR ordinary_result->>'status'='inconclusive') AS inconclusive,
  sum((ordinary_result #>> '{metrics,qwenCalls}')::int) AS qwen_calls,
  sum((ordinary_result #>> '{metrics,cpuSeconds}')::numeric) AS station_cpu_s,
  sum((ordinary_result #>> '{metrics,childCpuSeconds}')::numeric) AS child_cpu_s,
  max((ordinary_result #>> '{metrics,processRssBytes}')::bigint) AS station_peak_rss_bytes,
  sum((ordinary_result #>> '{metrics,coverage,sampledMs}')::int) AS sampled_ms,
  sum((ordinary_result #>> '{metrics,durationMs}')::int) AS event_ms,
  percentile_cont(.95) WITHIN GROUP (ORDER BY (ordinary_result #>> '{metrics,processingMs}')::numeric) AS processing_p95_ms,
  percentile_cont(.95) WITHIN GROUP (ORDER BY (ordinary_result #>> '{metrics,queueMs}')::numeric) AS queue_p95_ms
FROM public.event_ingestions
WHERE organization_id=$1 AND evidence_ready_at>=$2 AND ordinary_mode IS NOT NULL
GROUP BY camera_id, ordinary_mode;
```

A razão entre tempo amostrado e duração indica o alcance temporal do conjunto de imagens. Preserve lacunas explícitas e não use essa razão como acurácia. Contabilize a CPU fiscal e o uso total do Qwen separadamente, sem alterar a ordem das análises V4.

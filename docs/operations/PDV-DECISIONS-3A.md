# Fase 3A · Decisions fiscal

**Estado inicial desligado.** O contrato segue o SDK oficial OpenAI JS 7.80.0, `src/resources/decisions.ts`, sem atualizar a dependência do projeto. Antes do piloto, conferir [Decisions](https://developers.openai.com/api/docs/guides/decisions) e [política de dados](https://developers.openai.com/api/docs/guides/your-data). A rede de implementação recusou esses guias com HTTP 403. A disponibilidade na conta e o tratamento das imagens continuam pendentes.

## Autorização e limites

1. Exigir CI do SHA, coordenador de publicação e aprovação para migration, publicação e piloto. A migration `20261221194000_pdv_decisions_v1.sql` não cadastra escopos. Não há cron, replay ou alteração dos limites Luna. Uma tentativa Decisions pode se somar às chamadas Luna de fallback. Aprovar esse gasto incremental antes de habilitar.
2. Confirmar no projeto da credencial de servidor existente `OPENAI_API_KEY` o acesso a `POST /v1/decisions` com `gpt-6-luna`, quotas, preços, suporte a imagens, retenção, residência, processamento de imagens e condições de ZDR aplicáveis. Validar primeiro com imagens sintéticas. Sem confirmação documental, manter os dois indicadores de verificação falsos. Não registrar chaves, identificadores ou imagens em tickets públicos.
3. Sob autorização, provisionar em ambiente privado uma linha de `private.pdv_decision_pilots` por organização, câmera, módulo (nulo no V4), filial e terminal. Usar apenas os fluxos autorizados na tabela abaixo. Definir `starts_at` em UTC no início efetivo, `ends_at` até 24 h depois, `max_calls` aprovado (1 a 1000 por escopo, compartilhado entre fluxos). Configurar `rates` e a autorização global descritas abaixo. Não reiniciar contadores nem estender a janela.
4. Habilitar `account_verified`, `privacy_verified`, `enabled` e a flag privada de servidor `PDV_DECISIONS_ENABLED=true` somente com as aprovações correspondentes. Começar em `compare`. Esse modo preserva as chamadas originais. Promover para `route` só após validação humana de cobertura, precisão, falsos positivos e custo total. Sem autorização fiscal vigente ou com licença suspensa o piloto não opera. O escopo privado nunca concede permissão de captura ou de revisão.
5. Para interromper imediatamente, desmarcar `enabled` na linha privada. Para reversão global, desmarcar em todos os escopos e retirar a flag pelo processo normal de publicação. A reserva é revalidada depois da chamada. Uma requisição enviada pode ser faturada. Não refazer reservas nem apagar resultados. Desligar em caso de autorização incerta, falsa compatibilidade, degradação da fila, aumento de custo, falha de medição ou vazamento.

## Tarifas e limite incremental

A tabela base de [Decisions](https://developers.openai.com/api/docs/guides/decisions) em USD por milhão de tokens usa `{"input":0.10,"cached":0.01,"write":0.125,"output":0}` para cache padrão de 30 minutos. A saída é gratuita. A leitura de cache custa 0,1 vez a entrada e a escrita custa 1,25 vez. Subtrair ambas da entrada comum antes de calcular os três componentes. Para 100 tokens de entrada com 10 lidos e 5 escritos em cache, o custo estimado é US$ 0,000009225, independentemente da saída. Acima de 272 mil tokens de entrada, aplicar 2× à entrada inteira, inclusive cache. Confirmar [preços e multiplicadores](https://developers.openai.com/api/docs/pricing) do projeto antes de habilitar e incorporar ajustes regionais aplicáveis em `rates`, sem duplicar o fator de contexto longo.

A autorização incremental exige uma única linha privada em `private.pdv_decision_budget`, compartilhada por todos os escopos e fluxos, inclusive `compare`. Sem linha ou fora de sua janela UTC de até 24 h, não há nova tentativa. O início da venda precisa estar dentro das duas janelas. Provisionar apenas após aprovação dos valores.

- `max_calls` limita tentativas. Cada reserva consome uma unidade do limite global e do limite do escopo.
- `max_usd` limita o valor total reservado para Decisions. `attempt_usd` é a provisão conservadora aprovada por tentativa. O RPC exige no mínimo o custo de 2 milhões de tokens à maior tarifa configurada com fator 2×, ou US$ 0,50 na tabela base. Essa margem é uma escolha operacional. Confirmar que cobre o máximo faturável pelo projeto, incluindo multiplicadores, antes de habilitar.
- A reserva trava a linha global e soma `attempt_usd` a `reserved_usd` na mesma transação da deduplicação. O saldo não é liberado por falha, timeout ou economia estimada. O máximo restante é o menor entre as tentativas restantes dos dois limites e a parte inteira de `(max_usd - reserved_usd) / attempt_usd`.
- Conferir `used` e `reserved_usd` separadamente do consumo medido e da fatura. Esse controle local de provisões não impõe um teto ao faturamento da conta OpenAI. Os fallbacks Luna continuam sujeitos aos limites originais.

## Ordem de execução

| Fluxo | Pré-condição e destino |
| --- | --- |
| v4 | Qwen concluído sem acordo e licença de revisão em execução. Decisions antes da Luna independente. |
| multipart | Manifesto completo, revisão consolidada após Qwen. Uma decisão por venda, sem somar partes. |
| overdue | Aproveita Qwen válido quando existe. Na ausência dele, mantém a análise temporal primária e avalia Decisions apenas se a contextual já seria necessária. |
| multipart_overdue | Mantém a análise primária da recuperação sem Qwen. Decisions pode dispensar apenas a contextual. |
| counter | Legado de passagem contínua, venda de um trecho, temporal já gravada e revisão independente autorizada. Preserva o contrato de snapshots e a publicação do contador. |
| joint | Legado multipart, após a primeira análise obrigatória sem acordo, antes da segunda. Mantém a terceira condicional. |
| context | Somente comparação se a venda ainda não consumiu Decisions. Preserva JSON contextual, citações e finalidade diagnóstica. |

A temporal legada gera o JSON primário obrigatório. V2/V3 de qualificação, testes de contador, operações convencionais e fluxos sem revisão paga autorizada ficam fora. Novos clientes precisam passar pelos gates existentes do motor e receber escopo próprio. A integração não migra fornecedores.

O adaptador envia somente imagens privadas já preparadas pelo fluxo, em ordem, sem campos fiscais, nomes, IDs ou resultados anteriores. Até 32 imagens e 4,5 milhões de caracteres de dados, resposta até 64 KiB, prazo HTTP de 3,5 s e zero retries. A reserva é única por venda e clipe mesmo sob falha ambígua. O piloto não abre trabalho histórico nem recebe janelas de início estimado.

A dispensa exige pagamento sem cancelamento ou estorno, unidades comparáveis, vídeo suficiente, pelo menos quatro amostras, bordas no primeiro e último sexto, meio representado e intervalos até um terço da duração ou 40 s, o menor dos dois. Exige dois quadros por parte em multipart. São critérios experimentais de amostragem para contagem simultânea. Não certificam rastreamento contínuo. Cada resposta deve atingir 0,98 e as contagens por quadro devem concordar entre si e com o total visual. O validador do contador exige imagens distintas separadas por pelo menos 500 ms. Só então há comparação com o recibo. Oclusão, objeto pessoal, ambiguidade, recusa, resposta inválida ou divergência preservam a revisão normal. A revisão fiscal continua sujeita à identidade do recibo e à validação original da evidência.

## Leitura das 24 horas

Consultar a janela semiaberta do piloto em UTC. Executar em ambiente privado com permissão de leitura. A consulta abaixo não retorna identificadores.

```sql
select r.flow, r.metrics->>'mode' as modo, r.metrics->>'reason' as resultado,
 count(*) as reservas, count(r.metrics) as tentativas_registradas,
 count(*) filter (where r.metrics is null) as reservas_sem_desfecho,
 sum((r.metrics#>>'{usage,input_tokens}')::bigint) as entrada,
 sum((r.metrics#>>'{usage,output_tokens}')::bigint) as saida,
 sum((r.metrics->>'estimatedCostUsd')::numeric) as custo_estimado_conhecido,
 count(*) filter (where r.metrics->>'estimatedCostUsd' is null) as custo_desconhecido,
 percentile_cont(0.95) within group (order by (r.metrics->>'latencyMs')::numeric) as p95_ms,
 count(*) filter (where r.comparison->>'fallback'='true') as retornos_ao_fluxo,
 sum((r.comparison->>'lunaAvoided')::int) as chamadas_luna_evitadas,
 count(*) filter (where r.comparison->>'agrees'='true') as acordos_independentes,
 count(r.comparison->>'agrees') as pares_independentes,
 count(*) filter (where r.comparison->>'contextAgrees'='true') as acordos_contextuais,
 count(r.comparison->>'contextAgrees') as pares_contextuais
from public.pdv_decision_runs r join private.pdv_decision_pilots p on p.id=r.pilot_id
where r.reserved_at>=p.starts_at and r.reserved_at<p.ends_at
group by 1,2,3;
```

Uma dispensa conta somente a próxima chamada certa após persistência de resultado fiscal compatível com a mesma contagem. No contador legado, exigir também `published_at`. No multipart legado, confirmar o resultado publicado para a mesma permissão e revisão. Falha de gravação, mudança de recibo, resultado inconclusivo e modo `compare` não geram economia. Não atribuir economia a uma contextual hipotética. Reservas sem desfecho e comparações ausentes ficam desconhecidas. Conciliar com faturamento do projeto e uso Luna já registrado. Comparar custo total por venda, p95 de ponta a ponta e cobertura com janela equivalente por fluxo, volume e duração. Revisar amostra autorizada com anotação humana independente. Concordância fiscal isolada não mede precisão. Nenhuma economia real foi medida nesta implementação.

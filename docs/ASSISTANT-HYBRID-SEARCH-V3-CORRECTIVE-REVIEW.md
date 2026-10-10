# Pesquisa IA 3.0 — revisão corretiva dos Gates 2/3

Validação posterior contra o catálogo atual: [reconciliação do histórico, PostgreSQL 17 e bloqueadores do piloto](ASSISTANT-HYBRID-SEARCH-V3-SCHEMA-RECONCILIATION.md). Substitui a pendência anterior de reconstrução do schema de aplicação; não resolve o histórico divergente nem reproduz toda a plataforma Supabase.

Base aprovada: `6584e0094faf29a06315b799b5e4acb59655310a`, PR #4, branch `feature/assistant-hybrid-search-v3`. Validação em 10/10/2026, sem produção, deploy, backfill ou ativação. Flags e controles permanecem OFF. Este relatório complementa os resultados WASM anteriores.

## Correção e contrato

O trigger AFTER agora observa todo INSERT/UPDATE e compara o hash efetivo, organização, expiração e exclusão com comparação null-safe. Assim captura alterações de `headline` produzidas pelo BEFORE canônico `events_refresh_headline` em UPDATE somente de `tags`/`analyzed_payload`. Alteração irrelevante mantém o vetor; alteração efetiva invalida e agenda somente com controle ON; restauração de exclusão reagenda. A regressão instala os dois triggers reais, reproduziu a falha anterior e verifica rejeição de lease antigo.

A consulta compartilha uma CTE materializada estreita após RLS/todos os filtros, sem carregar payload e tags no spool. Materializa a fusão de até 200 candidatos. `embeddingCoverage` passa a significar presença 0/1 de fonte elegível; EXISTS evita contar todos os vetores e o probe não calcula cosseno. Não representa cobertura percentual nem total de acontecimentos. `plan_cache_mode=force_custom_plan` fica restrito à função: parâmetros e ausência de vetor são planejados por chamada, incluindo esse custo nas medições. Não altera configuração global, permissões, RRF, threshold ou filtros.

Continuam duas RPCs quando há vetor disponível e intenção projetável: o probe permite evitar a chamada paga com tabela vazia e manter resultado lexical quando o provedor falha. Unificá-las sem outro sinal confiável exigiria pagar pela projeção antes de saber se há cobertura. Não houve introdução de HNSW/ANN.

## PostgreSQL nativo isolado

Reprodução (Python 3, Docker local e Node 22; nenhum DSN remoto):

```sh
python3 -m venv work/native-venv
work/native-venv/bin/pip install 'psycopg[binary]==3.2.10'
work/native-venv/bin/python scripts/validate-assistant-hybrid-v3-native.py
```

Imagem oficial pgvector pinada por digest no script: PostgreSQL **17.10**, pgvector **0.8.2**, contêiner `--network none`, socket Unix local, sem porta publicada. Auth/Storage são dependências sintéticas; schema, funções, tipos e RLS do produto vêm das migrations reais. Não reproduz serviços Supabase completos nem a versão exata do servidor de produção.

**119 migrations históricas** foram reproduzidas sem edição. Replay parou em `20260820223000_dashboard_operation_patterns_production.sql`: SQLSTATE `42601`, `syntax error at or near "window"`, trecho `nullif(window->>'weekday','')::integer`. Nenhuma migration antiga foi reparada ou pulada. Portanto o schema completo **não foi validado**; é necessário resolver a reprodução histórica em ambiente autorizado antes de ativar.

O teste nativo verifica tipos canônicos/FKs, 36 perguntas de ouro, RLS/AAL1/AAL2/MCP/organizações, tabelas vazias, permissões dos definers, triggers reais, exclusão/restauração, expiração pelo relógio antes da limpeza, dois workers com leases exclusivos/reserva compartilhada, disputa entre atualização e conclusão com CAS antigo recusado, tentativas esgotadas e controle OFF. As 36 perguntas usam argumentos estruturados de ouro e vetores sintéticos, não validam a compreensão completa de linguagem natural nem relevância do modelo real.

A migration é transacional: falha injetada reverte os objetos aditivos. A aplicação disputa **AccessExclusiveLock em events** com leitor aberto; exige orçamento de locks/janela operacional. Teste usa schema vazio, não estima duração do DDL em tabela de produção. Nenhum backfill de embeddings foi invocado.

## Medições e EXPLAIN

4.009 vetores ativos da organização (4.008 elegíveis no período), floats densos determinísticos de 768 dimensões, ANALYZE, cinco warm-ups e **40 amostras** por modo/pares de RPC. Mesma imagem/schema parcial/recorte AAL2 nos dois estados. A coluna base usa o SQL do commit aprovado, e a corrigida usa o SQL desta revisão. Não inclui rede HTTP, OpenAI ou processamento da resposta.

| Operação | Base p50 / p95 | Corrigida p50 / p95 |
| --- | ---: | ---: |
| Probe lexical | 1.584,6 / 1.758,9 ms | 744,6 / 817,4 ms |
| Híbrida com vetor | 1.548,1 / 1.703,3 ms | 1.494,4 / 1.620,2 ms |
| Duas RPCs consecutivas | 3.171,0 / 3.491,2 ms | 2.248,7 / 2.452,0 ms |

O ganho maior está no probe; a melhoria híbrida é modesta e não demonstra ganho estatístico generalizável. As duas chamadas continuam tendo custo importante. A híbrida p95 aproxima-se do limite cliente 2s e excede 1,5s: o SET interno não cancela o statement externo. Teste de carga e timeout efetivo do pool/API são bloqueios de ativação.

[EXPLAIN nativo registrado](benchmarks/assistant-hybrid-v3-native-explain.txt): execução interna base probe/híbrida 1.506,0/1.525,8 ms; corrigida 787,2/1.612,0 ms. Probe corrigido produz **zero linhas no CTE vectors**. A CTE scoped custa ~774 ms; no modo híbrido, etapa vectors ~825 ms, incluindo verificações/RLS/lookup. Buffers sem spill temporário nesta amostra. Não confundir tempos inclusivos do plano com custo puro do cosseno. RLS/filtros são relevantes; não há evidência para resolver esse custo simplesmente criando HNSW.

O script salva os planos completos em JSON e report.json no diretório de saída. `--skip-baseline` mede somente a correção; `--skip-benchmark` repete checks de schema/lifecycle sem alegar novas medições. A fixture ajusta o veredito estruturado de fechamento após o trigger histórico de visual-state; não tenta inferir fechamento do texto. Bind Python float é convertido explicitamente para o parâmetro SQL numeric.

## Provedor, custos e timeout

O usuário optou por prosseguir sem disponibilizar o acesso OpenAI neste ambiente. **Experimento real não executado; custo real desta revisão US$ 0.** Não há resultado real de relevância, falso positivo, distância 0,35 ou latência do provedor. Os resultados sintéticos não autorizam ativação.

`scripts/eval-assistant-embedding-v3-real.ts` está pronto para execução separada, com chave de servidor já configurada e rede autorizada, antes de ativar:

```sh
node --import tsx scripts/eval-assistant-embedding-v3-real.ts
```

Usa somente 16 cenas/20 perguntas sintéticas fixas, sem DB/imagens/dados de clientes. Modelo small/768, até 64 inputs distintos mais 20 amostras de latência, batches de 16, zero retries, teto conservador inferior a US$ 0,01 pela tarifa hipotética US$ 0,02/milhão de tokens. Compara texto sintético bruto e vocabulário projetado, thresholds 0,20–0,50, top-5, precisão/recall/FP e intenções não projetáveis. Métricas projetadas incluem denominador avaliado/cobertura: excluir intenções não mapeadas não pode ser apresentado como ganho global de recall. O baseline bruto existe exclusivamente no experimento, não no produto.

O timeout de consulta permanece **1 segundo**, zero retries, no máximo três projeções distintas/cache por requisição. Sem latência real do provedor não há base para ampliá-lo. O script mede p50/p95 e excedências de 1/1,5/2 segundos com timeout diagnóstico de 5 segundos; eventual ajuste deve manter um orçamento agregado e o fallback lexical. O limite global de 60 segundos e limite cliente de 2 segundos por RPC permanecem intactos. O `statement_timeout` configurado na função não garante cancelamento do statement externo; medir timeout do pool/API em ambiente autorizado.

Custo hipotético continua ~US$ 0,0000012 por projeção de 60 tokens, até ~US$ 0,0000036 para três projeções, além do planejador/resposta e infraestrutura. Não representa cobrança observada.

## Requisitos antes da ativação

Validação final em Node **22.23.3**: `npm run check`, **540 testes aprovados/zero falhas** e `npm run build` web aprovados. Build usou placeholders públicos idênticos ao workflow web, somente no comando, sem alterar variáveis/configuração remotas. `git diff --check` e compilação sintática do script Python aprovados. Revisão independente read-only: 27 testes direcionados aprovados, sem blockers para commit/PR OFF; nenhuma escrita concorrente.

Migration continua pendente e só foi executada em banco descartável local. Agent 1.0.3, workflows, package.json/package-lock.json, main e staging intactos nesta correção. Sem deploy manual, migração remota, execução de backfill, configuração de produção ou alteração de flags.

- Reproduzir schema completo e versão/plataforma Supabase autorizada, sem reescrever migrations antigas.
- Medir carga, concorrência, pool/API e seleções/filtros variados; benchmark abaixo é uma pergunta/recorte sintético, sem HTTP/provedor, em um único host.
- Executar experimento sintético real e depois avaliação representativa autorizada; calibrar distância/vocabulário sem converter semântica em detecção visual.
- Rever p95 ponta a ponta, orçamento de processamento e timeout com dados reais antes de mudar os limites.
- Autorizações separadas para aplicação da migration pendente, scheduling, configuração de controles e eventual backfill/piloto. Aprovação da PR não autoriza essas ações.

Pronto para revisão de código com flags OFF; não pronto para ativação de produção.

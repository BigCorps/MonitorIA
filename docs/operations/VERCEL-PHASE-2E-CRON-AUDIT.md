# Fase 2E — auditoria de crons e funções (18/12/2026)

## Resultado e escopo

As quatro atividades técnicas da fase 2E foram executadas: retirada de cron temporário encerrado; otimização de consultas e rollups; redução de consultas fiscais redundantes; inventário e primeira medição. Os gates de duração/CPU/memória/trabalho útil por rota, custos efetivamente faturados e acompanhamento da retenção continuam abertos. Não confundir conclusão do inventário com prova de economia financeira ou autorização para suprimir crons.

- Removido apenas o cron experimental de limpeza de câmeras de teste Potengi, encerrado: [906c819](https://github.com/BigCorps/MonitorIA/commit/906c819205fd5699c6580f916b723be1405cae1c). De 25 para 24 crons, de 513.870 para 510.990 disparos teóricos/30 dias (-2.880); não são contagens de invocações faturadas.
- Otimização das consultas de alertas operacionais, preservando regras e escopo: [8b97f6a](https://github.com/BigCorps/MonitorIA/commit/8b97f6aa3194e5278449872db4cd9f5000b57f3c).
- Evitar gravações redundantes de rollups de IA e saúde sem mudar valores, permissões, retenção ou frequência: [e6ae21e](https://github.com/BigCorps/MonitorIA/commit/e6ae21e1cd27168720a3ef7c11d7485cb177495f).
- RPC fiscal adicional combina conferência de filial/revisão autorizada e reserva do orçamento compartilhado de leitura PDV Legal por organização: migration `20261218171149_pdv_scoped_read_slot.sql`, [b16b4dc](https://github.com/BigCorps/MonitorIA/commit/b16b4dc6537c641ab91e460c4103fa0b60fdce8e). Contrato legado e cap de produção inalterados; acesso somente service_role, invoker com search_path vazio; falha fechada em escopo/revisão inválidos, retry existente. 41.787 consultas separadas de revisão observadas em pg_stat_statements (15/12 18:39 UTC–18/12 17:08 UTC): aproximadamente 424 mil consultas **ao banco**/30 dias no ritmo observado, não invocações Vercel nem economia faturada. Projeção sujeita a volume/retries e proporção efetivamente atendida pelo caminho novo. Testes específicos (39) e typecheck passaram; deploy do SHA ficou READY. O primeiro CI integral desse SHA falhou no teste Postgres/PGlite de orçamento, cujo fixture comparava timestamps JavaScript com valor inicial PostgreSQL -infinity e dependia de janela curta de relógio. O ajuste do fixture preserva o intervalo de 1.100 ms, compara timestamps SQL textuais e controla a janela para testar o bloqueio sem corrida de relógio do runner. Nenhuma mudança da RPC, da migration aplicada ou da configuração produtiva é necessária para esse ajuste. Requalificação integral pelo CI continua necessária.

## Inventário (24 rotas)

Snapshot de vercel.json da main b16b4dc; horários UTC. Os disparos são potenciais por 30 dias corridos, sem inferir retentativas/executados ou garantia de horário exato. Contagens de logs de produção consultadas entre 18/12 05:00–17:00 UTC (02:00–14:00 Brasília), agregação até 25 grupos: são linhas de log, não invocações únicas. “N/D” significa não disponível no recorte, e não zero trabalho. O intervalo programado indica cadência, não SLA ponta a ponta.

| Rota (/api/cron/ salvo indicação) | Cron UTC | Potencial/30d | Logs | Responsabilidade / decisão |
|---|---|---:|---:|---|
| event-recovery | `* * * * *` | 43.200 | 1 | Recuperar ingestões/leases; manter recuperação |
| billing | `*/5 * * * *` | 8.640 | N/D | Reconciliação financeira, cobranças; manter |
| trials | `*/5 * * * *` | 8.640 | 144 | Encerrar testes, preservar retenção; tratar estado obsoleto |
| camera-health | `2-59/5 * * * *` | 8.640 | N/D | Saúde e alertas de câmera; manter cadência |
| processes | `3-59/5 * * * *` | 8.640 | N/D | Filas/refresh de processos; medir RPC e preservar SLA |
| staff-profiles | `4-59/5 * * * *` | 8.640 | N/D | Atualizar perfis operacionais; medir RPC, sem duplicar contexto |
| operations | `1-59/5 * * * *` | 8.640 | 9 | Alertas e jornadas; consultas otimizadas |
| routines | `7-59/15 * * * *` | 2.880 | 48 | Avaliação de rotinas; manter |
| ai-usage | `*/15 * * * *` | 2.880 | N/D | Agregações de IA e limites; evitar regravações idênticas |
| assistant-credits | `17 * * * *` | 720 | N/D | Manutenção comercial de créditos; manter |
| retention | `20 */3 * * *` | 240 | 8 | Expiração contratual; investigar timeouts, nunca reduzir prazo |
| media-retention | `*/15 * * * *` | 2.880 | N/D | Limpeza de mídia órfã/não paga; escopo diferente de retention |
| avisos | `* * * * *` | 43.200 | 720 | Entrega/retry de Avisos; avaliar ciclo útil sem atrasos |
| protect | `* * * * *` | 43.200 | N/D | Alertas, Pix e relatórios Protect; não presumir duplicação com Avisos |
| pdv-monitoring | `* * * * *` | 43.200 | 721 | PDV legado, clipes, evidência/análise; manter |
| pdv-additional-official | `* * * * *` | 43.200 | 2.642 | Filiais fiscais adicionais; orçamento compartilhado, revisão exata |
| pdv-local-evidence | `* * * * *` | 43.200 | 181 | Recuperação de evidências locais; preservar |
| pdv-sale-gallery | `* * * * *` | 43.200 | N/D | Reconstrução de galeria por venda; preservar |
| customer-service | `0 13-21 * * *` | 270 | N/D | Atendimento em janela comercial; manter |
| cloud-assisted-email | `*/5 * * * *` | 8.640 | N/D | Aviso de conexão assistida; manter |
| daily-reports | `* * * * *` | 43.200 | N/D | Fila de relatórios; preservar horário contratado |
| /api/internal/marketing/deliver | `*/5 * * * *` | 8.640 | 144 | Entrega de marketing; manter isolamento |
| pdv-legacy-contextual | `* * * * *` | 43.200 | 1 | Avaliação fiscal complementar independente; preservar |
| pdv-luna-overdue | `* * * * *` | 43.200 | N/D | Recuperar análises Luna vencidas; preservar |

Nenhuma frequência dos 24 crons foi alterada durante as otimizações. Não consolidar dois trabalhos apenas porque ambos são agendados a cada minuto; demonstrar paridade, recuperação e ausência de piora de fila/latência primeiro.

## Evidência medida e limites

- 100 registros recentes de `avisos_pilot_worker_cycle`, identificadores de requisição distintos: zero processados nesse marcador. Pré-checagens e outras atividades da rota podem ser úteis; não classificar automaticamente o cron inteiro como ocioso.
- 100 registros amostrados de `pdv_official_sync`: 75 de filiais adicionais, sendo 67 com persisted=0 e 8 positivos (11 vendas persistidas). 26 requisições distintas na amostra adicional; 6 com ao menos um registro positivo. Os 25 registros restantes do PDV legado (25 requisições) apresentaram persisted=0 nessa etapa. Outros trabalhadores, evidências e reconciliação não foram medidos por esse marcador. Não extrapolar automaticamente para 30 dias.
- 135 refreshes operacionais concluídos nas 12h (média 6,02 s; p95 9,82 s); 44 sem abertura/resolução/jornada registrada. 9 falhos (média 8,09 s). Comparação exploratória imediatamente antes/depois da mudança de alertas (16:50:27 UTC): 11 concluídos, média 7,66 s e 1 falha na hora anterior; 6 concluídos, média 2,43 s e nenhuma falha no trecho seguinte. Cerca de 68% menor nesse trecho curto, ainda sem volume controlado ou prova de redução de CPU/fatura.
- pg_stat_statements cumulativo desde 15/12 18:39 UTC: alertas operacionais 831 chamadas, média 3.083,10 ms; alertas inteligentes 831, 1.061,47 ms; rollups IA 283, 2.079,41 ms; processos 848, 586,50 ms; perfis 847, 566,07 ms; jornadas 831, 473,83 ms; rollup saúde 141, 2.061,45 ms; rollup processamento 142, 383,92 ms; saúde PDV 4.239, 4,08 ms. Inclui código anterior e posterior; não atribuir a ganho isolado nem contabilizar como tempo de função Vercel.
- Leitura de saúde às 17:18 UTC: nenhuma ingestão pendente ou falha terminal nas últimas 12h; cinco checkpoints fiscais habilitados saudáveis nos últimos 10 minutos. É uma fotografia, não garantia de ausência de perdas.
- O endpoint de métricas/observabilidade da Vercel retornou 404 ("Observability Data not found"). Não foi possível medir duração/p95/CPU/memória/custo por cada cron pelo provedor. Logs não substituem a fatura. Não criar mais um cron, polls de telemetria ou uma linha de log por item apenas para preencher a tabela. Reusar métricas existentes, contagens de trabalho efetivo por ciclo e amostragem estritamente necessária; registrar indisponível quando não houver sinal suficiente.

## Incidentes separados e tratamento

- `trials`: 144 erros de transição VIP inválida no recorte. O teste interno antigo "Teste VIP Mosaico — MonitorIA VIP", vencido em 07/12, em installing, sem câmeras, assinatura ativa ou arquivos pendentes, bloqueava o processamento transacional. Com autorização expressa do proprietário, projeto cancelado pelo fluxo oficial de transição com auditoria; sem apagar histórico nem alterar clientes ativos. O cron normal marcou o teste purged às 17:20:57 UTC (14:20:57 Brasília). Preservar todos os testes em andamento e contratos vigentes. Não disparar purge extraordinário.
- `pdv-additional-official`: 51 logs de limite de taxa no recorte; não é possível distinguir bloqueio do provedor versus cap interno apenas por esse agrupamento. Preservar cap, retries e proteção contra duplicação; acompanhar saúde.
- `operations`: 9 erros de timeout SQL no recorte histórico; observar continuidade após as otimizações. Não assumir eliminação definitiva com seis execuções.
- `retention`: quatro timeouts de purge de metadados e quatro de health de retenção; 529 ativos com metadados elegíveis à expiração na leitura de 17:18 UTC. Essa contagem não comprova presença física no Storage nem autoriza exclusão direta. Investigar plano de consultas, locks, backlog e pipeline de expiração, mantendo prazos e isolamento; registrar a resolução antes de fechar o gate E.

## Continuidade e critério de fechamento

Acompanhar comparações em período e volume semelhantes (incluindo atraso p95, fila e perda/duplicação de evidências), completar atribuição por função com telemetria do provedor e conciliar custo total no item G. Item F: dashboard (queries, bytes, carregamento sob demanda, cache privado/invalidação). Item G: indicadores medidos versus estimados, evitando duplicação de despesas. Os gates residuais de A–D seguem registrados no plano oficial. OpenAI Decisions apenas depois das atualizações do MCP encaminhadas pelo proprietário e das prioridades de custos; Frigate depois da API. Não ativar o MCP privado nesta etapa.

A política permanente está em [AGENTS.md, seção 9.1](../../AGENTS.md). Acompanhar a execução no [registro #359](https://github.com/BigCorps/MonitorIA/issues/359).


## Conferência residual — índice de cascata (18/12/2026)

- O cron de trials encontrou um trial expirado devido para expurgo desde 12/12. Os logs da hora anterior à intervenção mostraram 12 timeouts de expurgo, inclusive o ciclo de 20:25 UTC. Nenhum purge extraordinário foi executado.
- Diagnóstico somente SELECT: `clip_generation_requests.event_id` é FK ON DELETE CASCADE para `events.id`, sem índice de referência. Tabela ~53 MB, ~39 mil linhas; execução fria 296,094 ms (39.083 linhas descartadas), quente 33,876 ms (6.809 buffers hit, 39.084 linhas descartadas). Outras referências grandes de events já têm índice líder.
- Migration produtiva `20261218202610_index_clip_requests_event_for_retention.sql` (versão gerada pelo histórico gerenciado Supabase): adiciona somente B-tree não-único `clip_requests_event_idx` com limites de lock 1s/statement 8s; nenhum dado, ACL, trigger, retenção ou agenda alterados. Índice válido/ready, 1216 kB. Mesma consulta pós-migração: Index Only Scan, 0,155 ms, 4 buffers e 1 heap fetch. ~218x nesta comparação exploratória; não é tempo do purge completo, nem economia monetária.
- Regressão PGlite descartável: 40 mil linhas sintéticas, equivalência do resultado, uso do índice, cascade apenas para evento expirado do tenant-alvo, preservação do evento de outro tenant, rollback e remoção do índice. Teste em `test/retention-clip-event-index-postgres.test.ts`. Advisories antes/depois sem novo grupo ou aumento de contagem de avisos nesta amostra.
- Rollback somente se necessário e autorizado: `DROP INDEX public.clip_requests_event_idx` por nova migration, com limite de lock e janela operacional; não editar a migration histórica. A reversão remove somente o índice, volta ao plano anterior e não recupera/desfaz qualquer expiração normal. Acesso físico ao Storage não foi inferido a partir dos metadados.
- Critério do gate: aguardar execução regular de trials; verificar convergência do backlog, continuidade dos checkpoints/PDV e observação de novos erros, sem executar purge manual. A frequência dos 24 crons permanece igual. Medição por rota segue dependente da disponibilidade da telemetria do provedor.

### Segundo diagnóstico e lotes (20:30 UTC)

- Primeiro cron após índice ainda retornou timeout, com contexto PostgreSQL `UPDATE ONLY site_operating_sessions ... closing_event_id` dentro de `DELETE FROM events`, na função `purge_monitoria_trial_data`. O índice do vínculo closing_event_id já existe; a busca isolada foi 0,120 ms. Restavam 667 eventos do trial expirado e 0 assets ainda não marcados nesse trial; não atribuir o timeout restante ao índice já existente nem ampliar timeout global.
- Migration gerenciada `20261218203833_bounded_trial_purge_and_retention_health.sql`: RPC invoker com search_path vazio, ACL somente service_role (anon/authenticated negados) e guarda canônica; bloqueia trial, valida status/expiração e storage, detach original e até 100 eventos por transação, audit append-only por lote. Mantém status expired enquanto houver lote e chama finalizador legado apenas em transação separada sem eventos. Não altera o calendário, dados em migration, regras de retenção, purge de créditos ou financeiro. O contador da auditoria legacy corresponde à transação final, eventos anteriores estão nas novas entradas `trial.purge_event_batch`.
- Rota trials usa máximo 3 lotes por trial/ciclo e janela de início de 30s, resultado `metadata_pending` até confirmação explícita; retry pelo próprio cron regular. Não é timeout rígido de RPC e uma falha da finalização ainda é retentável. Sem acionamento manual.
- Health global: plano original usa ~61 mil consultas laterais. Primeira consulta experimental de join direto atingiu o limite 8s e foi descartada. Pré-agregação por event_id (uma passagem por storage_assets) executou em 3.219,707 ms em amostra de produção; RPC final chamada apenas para leitura como service_role retornou 0 mismatches, comparação de contagens por eventos em amostra de 1.000 retornou 0 diferenças. O cálculo mantém contrato do view camera_retention_usage, sem mudar sua implementação/caminho de dashboard; a consulta separada é otimizada deliberadamente para o cron global. O retorno inválido/falha permanece null, nunca zero fabricado. Não afirmar paridade em toda base ou economia financeira medida.
- Testes isolados: índice/40k linhas; lote com corpo real do detach/finalizador e fixtures de dois tenants + trial com storage pendente (negação de anon/authenticated, guarda de role, limite, isolamento, rollback, créditos Avisos preservados, resumo de sessão, auditoria, idempotência e equivalência health); controle de orçamento, estados, contagem e resultado inválido no helper. 4/4 testes locais e TypeScript focal aprovados. Advisory warning antes/depois sem novas categorias/contagens; os avisos preexistentes de segurança/performance são assunto separado. As funções aditivas foram aplicadas antes do código para compatibilidade de deploy; não invocar o novo purge diretamente. Ao reverter, reverter o commit web primeiro e deixar as RPCs aditivas até não haver versão ativa que as use. Validar natural convergência e publicação no SHA exato.

### Finalizador limitado (21:17 UTC)

- Três ciclos reais após publicação do SHA `92139cf`: 300 + 300 + 67 eventos, 7 lotes/667 eventos confirmados em `audit_logs`; zero eventos restantes. A transação subsequente do finalizador ainda atingiu timeout no cascade `analysis_verification_reservations.analysis_job_id` ao excluir 667 analysis_jobs; índice existente e válido. 867 usage rows restantes; 0 assets do trial, 0 assets vinculados a jobs de escopo diferente e 0 eventos vinculados restantes.
- Migration gerenciada `20261218211759_bounded_trial_purge_finalizer_batches.sql` mantém assinatura e ACL invoker exclusiva service_role, a guarda, a validação de expiração e storage, limite máximo 100 e status pendente até confirmação do finalizador. Estende lotes às tabelas `analysis_jobs`, `storage_assets` e `usage_events`; rejeita dependência de jobs fora do escopo ou storage ainda não marcado. Audita contagens em ações `trial.purge_job_batch`, `trial.purge_asset_batch`, `trial.purge_usage_batch`. Não altera os créditos Avisos, prazos, cobrança, agendamento ou código web; jobs/usage/asset rows são os mesmos registros que o finalizador já expurgava. Aplicação da definição não executa o purge. Teste PGlite do detach/finalizador reais, isolamento, rollback, rejeição de asset fora do escopo, cascades, lotes, histórico Avisos e status final; TypeScript focado aprovado. Anon/authenticated negados; service_role permitido. Aguardar cron natural e health de retenção. Não concluir antes de fila zero e audit `trial.purged`.

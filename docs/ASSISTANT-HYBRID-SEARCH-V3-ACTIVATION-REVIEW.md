> Checkpoint operacional atual: [rollout de produção](ASSISTANT-HYBRID-SEARCH-V3-PRODUCTION-ROLLOUT.md). Inclui preflight real, bundle serializado e smoke HTTPS local; produção continua aguardando recuperação comprovada, runtime e autorização específica.

> Estado atual da issue #5: [validação v2 e smoke real](ASSISTANT-HYBRID-SEARCH-V3-V2-FOLLOWUP.md). Calibração v2 real e smoke local real concluídos; hashes/procedimento atuais nesse relatório. Resultados e pendências descritos abaixo são o registro histórico da rodada anterior, não o status atual nem autorização de produção.

> Atualização da issue #5: o procedimento atual inclui uma terceira migration e histórico 153 → 156. Consulte [inclusão automática e ativação](ASSISTANT-HYBRID-SEARCH-V3-AUTOMATIC-ENROLLMENT.md). As medições abaixo anteriores à inclusão automática não incluem sua RPC adicional.

# Pesquisa IA 3.0 — implementação e revisão operacional

Continuação da PR #4, branch `feature/assistant-hybrid-search-v3`, base
`0a224c882a9e12e7cdd9b3eeaa7d849df323581a`. Esta entrega não executa qualquer
migration, backfill, agendamento, configuração ou ativação em produção. Flags
continuam OFF. Aprovação de código/merge não substitui autorização operacional.

## Recursos implementados

- Gates 1–3 reaproveitados: FTS português + pgvector 768/RRF, hash/versionamento,
  fila idempotente, leases, exclusão/expiração e orçamento durável. Sem HNSW.
- Fallback da **segunda** RPC em timeout reconhecido: reutiliza somente a resposta
  lexical já validada e revalida acesso/MFA no banco. Erro de autorização, dados
  inválidos, cancelamento explícito ou falha na primeira RPC abortam a pesquisa.
  Deadline global de 55 s na requisição; 2 s/RPC híbrida; embedding de consulta
  continua 1 s, sem retries e no máximo três textos distintos por requisição.
- Perguntas compostas de pessoas/entregas/acontecimentos importantes com textos
  e períodos por operação, uma única resposta HTTP. Sinônimos lexicais pequenos
  e determinísticos; sem chamadas de IA para expandir termos. Negação e frases
  exatas preservadas. Refinamentos de câmera, período e assunto reaproveitam o
  contexto estruturado; trocar crianças por adultos não conserva a classe antiga.
- Contagem exata de **aparições registradas** no `event_people`, com filtros de
  câmera/local/período/zona/tipo/fechamento. Não significa pessoas únicas nem
  pessoas que a câmera não registrou. A nova RPC exige rollout autorizado;
  enquanto OFF, indisponibilidade não vira zero. Top-k nunca vira total exato.
- Filtros desconhecidos/incompatíveis falham fechados. Não remover um filtro de
  zona/classe para entregar uma resposta mais ampla. Datas válidas e períodos
  por operação são conferidos antes da execução.
- Evidências híbridas hidratadas com sessão/RLS e retenção, vinculadas ao evento
  real. Proveniência por mensagem: palavras, significado ou ambos. O selo de
  correspondência não confirma detecção visual; idade estruturada é classificação
  visual **provável**. Confiança exibida é a do registro, não distância semântica.
- UI existente preservada, sem nova tela/chatbot. Selos discretos, texto legível
  nos cards, mensagens de indisponibilidade/cobertura e filtros incompatíveis.
- Telemetria agregada de categorias, resultados vazios, cobertura, fallback,
  duração e custo; sem novo armazenamento do texto da pergunta nos indicadores.
  Conversas seguem seu armazenamento privado canônico. O SQL de saúde não
  retorna perguntas, identificadores pessoais ou imagens.
- Worker com lote máximo 16, deadline 50 s e orçamento DB compartilhado. Nova
  allowlist de organizações vale também para fila/backfill/finalização. Desligar
  o controle enquanto a finalização espera o evento impede publicar o vetor.
- Agendamento web preparado em `assistant-embeddings-worker.yml`: cinco minutos,
  somente main e variável de aprovação explícita. Nenhuma variável criada e
  nenhum workflow disparado manualmente. Não compila o Agent.

## Validação reproduzível

Use Node 22 para `npm run check`, `npm test` e build web. Os resultados finais
de check/test/build e dos checks remotos estão registrados na PR, no SHA entregue.
551 testes passaram. Harness do componente real EvidenceCard em Chromium passou
em 390, 768 e 1.280 px, sem overflow horizontal, com selos por origem e classificação
provável. Usa somente fixtures; não é teste end-to-end autenticado nem de imagens
reais. Revisão independente aprovou as correções críticas para commit/PR.

Ambiente nativo offline: PostgreSQL 17.10 + pgvector 0.8.2. Catálogo público/
privado reconstruído a partir da inspeção anterior, **sem linhas de clientes**:
153 relações, 2.422 colunas, 1.302 constraints, 660 índices, 276 políticas,
102 gatilhos e 333 funções; nenhuma divergência nesses objetos antes das novas
migrations. Papéis/default ACLs/sequências também equivalentes. Histórico real
153, fingerprint `bd5a8c218e2171af91dcfe36f1744a4f`; não reaplicar cegamente
os arquivos locais divergentes. Ver relatório de reconciliação anterior.

```sh
work/native-venv/bin/python scripts/reconcile-assistant-hybrid-v3-schema.py \
  --input work --output work/isolated-review \
  --activation-guards --benchmark --load-test --http-test
```

Exportações de catálogo são intermediários locais; não versionar dados brutos.
Containers têm rede `none`, apenas sockets Unix e são removidos ao terminar.
Fixtures incluem 36 perguntas, isolamento entre organizações, RLS/MFA/MCP,
gatilhos BEFORE/AFTER reais, alterações indiretas de headline, leases concorrentes,
hash/CAS obsoleto, exclusão, retenção, orçamento e rollback. O bundle das três
migrations + registros de histórico é atômico; erro injetado no final reverte
tudo. O DDL requer `AccessExclusiveLock` em events; duração no schema vazio
**não estima** tempo de alteração em produção.

PostgREST 13.0.7 real, HTTP por socket Unix: JWT inválido/expirado, anon, AAL1,
organização externa e revogação de membro negados; JWT AAL2 válido mantém RLS,
contagem estruturada e exclusão de registros expirados/deletados. Quatro
contextos JWT/MFA/tenant comprovam equivalência das quatro políticas SELECT
otimizadas com as canônicas. Políticas restritivas MFA não foram removidas.

**Limites do ambiente:** produção PG 17.6 versus teste 17.10, ICU 153.121 versus
153.120. Auth/Storage auxiliares têm schema sintético; emissão/renovação de
sessão, cookies Standard/VIP, cadastro MFA e serviço de assinatura Storage não
foram exercitados por este teste HTTP. Precisam de smoke test no ambiente
autorizado com contas/imagens sintéticas; não usar clientes como corpus de QA.
Não criar projeto pago para isso.

## Desempenho e qualidade

Resultados e EXPLAIN completos e sem constantes sensíveis:
[JSON](benchmarks/assistant-hybrid-v3-completion-results.json) e
[EXPLAIN](benchmarks/assistant-hybrid-v3-completion-explain.txt).

| 4.009 vetores sintéticos, 768 dimensões | p50 | p95 |
| --- | ---: | ---: |
| Probe lexical + coverage, 40 amostras | 15,7 ms | 40,7 ms |
| RPC híbrida, 40 amostras | 45,6 ms | 58,2 ms |
| Par de RPCs | 61,5 ms | 67,9 ms |
| Carga 1 concorrente, 32 pares | 74,6 ms | 84,3 ms |
| Carga 2 concorrentes, 32 pares | 74,7 ms | 91,2 ms |
| Carga 4 concorrentes, 32 pares | 166,4 ms | 198,8 ms |
| Carga 8 concorrentes, 32 pares | 335,9 ms | 473,0 ms |

Nenhum erro nos 128 pares. Cancelamento SQL por lock: 40,6 ms; cancelamento
explícito 57014 deixa conexão reutilizável. O custo dominante observado antes
era verificar associação/RLS por linha: substituir apenas quatro SELECTs por
array de organizações autorizadas materializado uma vez reduziu o par de RPCs
de aproximadamente p95 2.616 ms na medição anterior para 68 ms neste ensaio.
Continua havendo duas RPCs; evita-se geração de vetor quando coverage é zero.
Não adicionar ANN/HNSW com estes números. Amostra pequena, uma máquina, sem
rede/pool/OpenAI: não é capacidade nem SLA de produção.

### Experimento real pendente de acesso ao runtime

O proprietário escolheu reutilizar a chave já configurada no MonitorIA.
`OPENAI_API_KEY` não está acessível neste executor. Não buscar/expor segredo,
não criar chave substituta e não inventar precisão/recall do modelo real.
**Nenhuma chamada paga foi feita. Threshold 0,35 ainda não está calibrado.**

O experimento já implementado usa exclusivamente 16 cenas/20 perguntas fixas
sintéticas, compara texto bruto e projeção controlada, calcula precisão/recall/
falsos positivos em thresholds incluindo 0,35 e mede 20 chamadas de latência:

```sh
node --import tsx scripts/eval-assistant-embedding-v3-real.ts
```

Executar no runtime seguro que recebe a chave existente, com saída em `work/`;
teto conservador de entradas menor que US$ 0,01, sem conexão com banco e sem
dados de clientes. Mesmo resultados positivos não validam relevância em produção.
O vocabulário controlado limita a cobertura; objetos não representados ainda
podem ser encontrados lexicalmente, mas não prometer recall semântico universal.
Negação/exatidão não devem ser relaxadas para ganhar recall. Calibrar 0,35 e
timeout 1 s com essa medição, nunca com vetores artificiais locais.

## Busca visual complementar: decisão de viabilidade

É viável analisar seletivamente imagens privadas já armazenadas, sem modificar
o Agent 1.0.3. Não é necessária para ativar a recuperação híbrida de registros.
Não foi adicionada reanálise automática nem chamada Vision nesta entrega.
Antes de implementar/autorizar essa capacidade: opt-in explícito por organização,
justificativa de cobertura insuficiente, candidato com autorização e retenção
revalidadas antes do fetch, limite inicial de três imagens por pergunta e teto
financeiro durável compartilhado. Timeout/falha não confirma nem nega detecção.
Preservar origem da segunda análise, confiança e limitações; provável idade não
é identidade. Não usar reconhecimento facial, identificação civil ou biometria.
Imagens expiradas não podem ser recuperadas. Reanálise geral não é permitida.
Mudança de captura/runtime nativo, se necessária, pertence ao backlog 1.0.4.

## Revisão operacional necessária antes de ativar

1. Aprovar código/merge separadamente. Conferir todos os checks, incluindo
   GitGuardian; o check anterior sinalizava tuple de classificação booleana
   sintética, sem credencial. Não ignorar/contornar proteção: proprietário deve
   confirmar a resolução do incidente na integração se continuar pendente.
2. Executar o experimento sintético real e smoke SSR/Auth/MFA/evidências com
   credenciais de teste autorizadas. Registrar SHA, limites e resultado.
3. Reinspecionar histórico/catalog/owners/ACLs de produção **somente leitura**.
   Interromper em drift. Preparar o SQL para revisão, sem conectar/aplicar:
   `python scripts/prepare-assistant-search-v3-activation.py`. Conferir hashes,
   papel de aplicação `postgres` e permissões, backup/PITR e janela de manutenção.
   Não usar `db push` para reconciliar as migrations antigas.
4. Após autorização operacional explícita, aplicar em uma transação o bundle:
   `20261010190245_assistant_hybrid_search_v3.sql` e
   `20261010210302_assistant_search_v3_activation_guards.sql` e
   `20261010220258_assistant_search_v3_automatic_enrollment.sql`, incluindo registro
   das três no histórico. Guard: 153 migrations/fingerprint, PG17/vector0.8.2;
   `lock_timeout=2s`, `statement_timeout=120s`. Timeout aborta a transação;
   não aumentar limites nem repetir em loop sem revisão. Controles nascem OFF,
   allowlist vazia. Conferir 156 registros e hashes após commit.
5. Configurar, com nova autorização, `OPENAI_API_KEY` existente no worker,
   `MONITORIA_ASSISTANT_EMBEDDINGS_V3_ENABLED=true` e segredo cron >=16 caracteres.
   Em private.assistant_embedding_control_v3, autorizar somente organizações
   aprovadas em organization_ids, enabled=true, orçamento inicial 100.000
   tokens/dia. Query permanece OFF durante formação de cobertura.
6. Configurar secret GitHub `MONITORIA_ASSISTANT_CRON_SECRET` igual ao CRON_SECRET
   da aplicação e variável `MONITORIA_ASSISTANT_WORKER_APPROVED=true` somente
   após revisão. Workflow agenda main a cada cinco minutos, um lote por execução.
   Nenhuma alteração em vercel.json é necessária. Confirmar logs agregados,
   reserva diária, leases e novos acontecimentos. Tokens incertos não são
   reembolsados para evitar ultrapassar orçamento em retries concorrentes.
7. Backfill somente na retenção e para uma organização aprovada: preparar
   `node --import tsx scripts/assistant-backfill-v3.ts --organization UUID
   --from ISO_UTC --to ISO_UTC --max-events 100`. Default dry-run, nenhuma RPC.
   Após autorização específica, habilitar backfill_enabled e acrescentar
   `--execute --approved-project xwejfayeackbrilipgrj`. No máximo 100 por RPC,
   5.000 por execução/30 s, sem chamadas OpenAI pelo script; worker respeita
   orçamento. Não usar backfill como teste. Desligar backfill_enabled ao terminar.
8. Após cobertura e critérios aprovados, configurar
   `MONITORIA_ASSISTANT_HYBRID_V3_ENABLED=true` e
   `MONITORIA_ASSISTANT_HYBRID_V3_ORGANIZATIONS=UUIDs_autorizados`.
   Confirmar AAL2, isolamento, filtros, selos, retenção/URLs assinadas,
   respostas vazias/incompletas e contagens. Monitorar p50/p95, timeouts/fallback,
   custos e falsos positivos com avaliação consentida; não armazenar cenas extras.
9. SQL de acompanhamento: `scripts/assistant-search-v3-health.sql`, apenas leitura.
   CPU/IO/conexões/compute do Supabase e invocations/latência/billing da Vercel
   precisam também dos painéis da plataforma; o custo estimado de IA não inclui
   infraestrutura. Alarmes/limites pertencem à aprovação operacional.

### Custos e critérios de parada

Preço de referência: US$ 0,02/milhão de tokens, revalidar antes de ativar.
100.000 tokens/dia reservados limitam embeddings do worker a US$ 0,002/dia;
limite máximo configurável 1 milhão = US$ 0,02/dia. A reserva é conservadora,
portanto throughput pode ser inferior ao teto nominal. 4.000 eventos × 100
tokens ≈ US$ 0,008, processados em vários dias se necessário. Query de 30 tokens
≈ US$ 0,0000006; no máximo três representações distintas por requisição.
Planejamento/resposta IA seguem política/cotas canônicas e são contabilizados
separadamente. Custos Supabase/Vercel e eventual Vision não incluídos.

Parar o piloto diante de qualquer vazamento/MFA ignorado, evidência incorreta,
contador inexato, custo fora do limite ou aumento de timeouts. p95 RPC isolada
deve permanecer abaixo do limite de 2 s com margem; medir latência HTTP e OpenAI
antes de assumir SLA. Zero resultados não prova ausência sem cobertura.

### Rollback imediato

Desabilitar flag híbrida para retornar à pesquisa anterior; desabilitar worker
na aplicação e aprovação do scheduler. Em transação autorizada, definir
enabled=false, backfill_enabled=false, organization_ids='{}' no controle DB.
Finalizações já esperando o evento revalidam esse controle antes de publicar.
Não apagar/reembolsar reservas ou modificar migrations antigas. Não remover
colunas/tabelas em emergência. As quatro políticas SELECT podem ser restauradas
ao predicado canônico `private.is_org_member(organization_id)` sem tocar nas
restritivas MFA; equivalência de visibilidade foi testada. Qualquer rollback
operacional também exige autorização específica. Agent/main/staging não foram
alterados por esta rodada.

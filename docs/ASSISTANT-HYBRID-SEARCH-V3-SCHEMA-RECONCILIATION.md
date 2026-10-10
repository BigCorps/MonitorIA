# Pesquisa IA 3.0 — reconciliação e bloqueios do piloto

Implementação validada: `e9d5e89c409c5a91615ed10b6b5461bc6e0a20a9`, PR #4. Inspeção somente leitura do projeto MonitorIA em 10/10/2026. Main `eab74ed0e36103dbbe7f810e35f85b7fbc4cf4ec` e staging `437a3637790dcde78dc9263c0ee45b9a622de8ac` preservadas. Nenhuma chamada paga, dados de clientes, migration remota, backfill, configuração, deploy manual ou ativação.

## Histórico registrado versus arquivos

Confirmados **153 registros remotos**, contra **171 arquivos locais com prefixo 20** (170 timestamps de 14 dígitos e um arquivo legado `20260801_device_compatibility.sql`). Rollbacks/notas não entram no replay. Associação conservadora: **112 versões iguais**, **26 nomes iguais com versões distintas**, **15 registros sem correspondência direta**, e **33 arquivos locais sem associação direta**, incluindo a migration pendente. Esses grupos não significam automaticamente SQL não aplicado/aplicado.

**Nove registros sem statements armazenados:** visual_state_engine_v1, short_memory_continuity_v1, operational_sessions_v1, multiscene_routing_vehicle_memory_v1, mcp_public_v1, routine_intelligence_v1, operational_process_intelligence_v1, staff_operational_profiles_v1 e camera_health_drift_v1. Não foi inventado SQL remoto nem reparado o histórico.

Das 129 associações com SQL armazenado, seis têm representação UTF-8 idêntica ao arquivo local. Hashes remotos referem-se aos statements concatenados por newline, não aos bytes de um arquivo original remoto inexistente. Um diagnóstico adicional com parser PostgreSQL 17 (`pglast==7.2`, instalado apenas no venv temporário) encontrou 84 árvores SQL externas iguais após remover localizações. Não normalizou os arquivos nem prova identidade histórica/semântica dos demais corpos de funções. SQL diferente pode representar split, convergência, comentários, formatação ou alteração efetiva; não foi classificado automaticamente como seguro.

Exemplos de divergência:

- `profile_editor_headlines_roles_chapters`/`search_headlines_and_profile_roles` remotos correspondem por nomes de objetos aos arquivos locais profile_editor_headlines_roles/search_headlines, com nomes/timestamps diferentes.
- A convergência local `20260825230000_operational_inference_health_final.sql` sobrepõe objetos de múltiplos registros remotos separados (health, opening bounds, final guards e summary semantics). Sobreposição não autoriza substituir o histórico.
- Outros registros remotos (discovery_runs, site_anchored_pairing, plan_intelligence_features_v1, por exemplo) não têm arquivo local diretamente correspondente.
- MFA/Auth, partes do dashboard, revisões e outros arquivos locais também não possuem registro diretamente associado, embora seus objetos possam existir no schema atual.

`20260820223000_dashboard_operation_patterns_production.sql` **não está registrado**. Suas **oito funções existem no catálogo atual**. A definição atual de `assistant_staff_operational_profile_summary_v1` usa `schedule_window`, enquanto o arquivo local contém o alias inválido `window` no trecho que bloqueou o replay. Isso comprova diferença entre arquivo e definição atual; **não comprova como/quando o SQL foi aplicado**. Nenhum desses arquivos foi alterado ou pulado para alegar replay completo.

O histórico permaneceu com fingerprint `bd5a8c218e2171af91dcfe36f1744a4f` durante as leituras. Snapshot principal foi obtido em uma consulta de catálogo, em `2026-10-10T20:26:10.862261Z`; exports de funções foram conferidos pelos hashes contra esse catálogo. Dependências de plataforma/papéis/settings foram consultadas separadamente, portanto não representam um dump atômico de toda a plataforma.

O relatório JSON contém as 153 associações, hashes e candidatos por sobreposição de objetos, com lacunas explícitas. Não executei o script histórico `reconcile-migration-history.ps1 -Apply`, migration repair, renomeações ou remoções.

## Reconstrução compatível

Reconstruído o **estado atual de public/private a partir do catálogo**, não um replay supostamente completo. Histórico armazenado somente como metadata no banco descartável; seus statements não foram executados. Nenhuma linha de tabela de produção foi exportada. Seeds são fixos e sintéticos.

Imagem pgvector oficial pinada pelo mesmo digest do validador anterior; PostgreSQL **17.10**, pgvector **0.8.2**, Docker sem rede e sem porta publicada, acesso por socket Unix. A identidade de bootstrap é separada para permitir reproduzir o owner `postgres` **sem SUPERUSER e com BYPASSRLS**, como no Supabase.

Comparação antes da migration — **zero diferenças**:

| Categoria | Objetos comparados |
| --- | ---: |
| Schemas/owners/ACLs | 2 |
| Default ACLs | 6; nenhuma global observada |
| Relações, incluindo RLS/force RLS/owners/ACLs/views | 153: 139 tabelas, 4 views, 10 sequências |
| Colunas/tipos/defaults/identity/generated/ACLs | 2.422 |
| Constraints/FKs/validação | 1.302 |
| Índices | 660 |
| Sequências/bounds exatos/OWNED BY | 10 |
| Enums e ordem dos valores | 13 |
| Políticas/roles/permissive/USING/WITH CHECK | 276 |
| Triggers/definições/estado | 102 |
| Funções/definições/owners/definer/search_path/config/ACLs | 333 |

Também reproduzidos e verificados **oito papéis e 14 memberships** relevantes, com ADMIN/INHERIT/SET. O comparador impede executar os testes da migration se houver qualquer diferença. Default ACLs globais são consultadas, mesmo que não haja registro global neste snapshot; isso importa para as permissões dos novos objetos.

Diferenças de ambiente restantes:

- Supabase PostgreSQL **17.6**, contêiner **17.10**: mesma major, patch/build distintos.
- Mesmo provider **ICU**, locale **en-US**, encoding **UTF8**, LC_COLLATE/LC_CTYPE **en_US.UTF-8** e default FTS **pg_catalog.english**. Versão de collation **153.121 remota / 153.120 local**; testes não garantem equivalência de todas as ordenações Unicode.
- Tabelas de dependência Auth/Storage sintéticas. `auth.uid/jwt/role` e os três hooks de aplicação sobre Auth vêm das definições observadas, mas emissão/renovação de JWT, MFA do serviço, Storage assinado e PostgREST/pool não são reproduzidos.
- Não são clonados Vault, serviços Supabase, ACLs de todas as extensões ou concessões da plataforma fora do escopo de aplicação. O papel de plataforma referenciado pode existir localmente sem todas as concessões externas. A igualdade das 11 categorias não deve ser chamada de equivalência de toda a plataforma.
- Dados/configurações em tabelas não foram copiados. Os testes criam memberships, preferências MFA, câmeras e acontecimentos sintéticos próprios.

## Validação da migration pendente

`20261010190245_assistant_hybrid_search_v3.sql` permanece byte a byte no estado aprovado e **não aplicada remotamente**. Somente banco local descartável recebeu seu SQL.

Passaram: tipos/FKs; 36 perguntas de ouro com filtros; anon/outsider/AAL1 bloqueados e membro AAL2 permitido; client_id sem grant recusado; JWT authenticated com grant sintético permitido; ausência de vetores preservando lexical; controles enabled/backfill OFF; novas tabelas privadas sem privilégio anon/authenticated apesar das default ACLs; quatro RPCs novas invoker; BEFORE/AFTER reais e hash derivado; tags/payload/undelete; exclusão física, expiração por relógio antes da limpeza e limpeza posterior; escrita cross-tenant recusada; dois workers/leases únicos/reserva exata; updater versus finish bloqueando e CAS antigo rejeitado; tentativas esgotadas/worker OFF; zero deadlocks observados.

O teste com `client_id` não representa a integração OAuth completa do MCP. O MCP atual usa seu papel próprio e RPC legada; não houve mudança dessa rota nem ampliação de grants para ele.

**AccessExclusiveLock em events** confirmado ao disputar leitor aberto. Aplicação é transacional: erro injetado reverte colunas e objetos aditivos. A disputa foi medida em schema sem dados de cliente; não estima custo do rewrite em produção. A leitura/DDL concorrente pode exigir janela e lock budget; a aprovação futura deve contemplar isso. `SET statement_timeout` interno continua sem garantir cancelamento do statement externo.

Validação independente do comparador/fail-closed: 24 verificações read-only aprovadas. Regressões reproduzíveis do comparador: cinco testes unittest com subcasos de falta, adição e alteração em todas as 11 categorias, além de owner/RLS/ACLs/search_path e limites de bigint. Scripts recusam modo Python `-O` para evitar desabilitar as asserções nativas.

## Medição nominal no schema reconciliado

4.009 vetores sintéticos ativos do tenant, 768 dimensões, um cliente, cinco warm-ups e 40 amostras por caminho. Sem OpenAI/HTTP/ANN; não é carga concorrente nem estimativa de produção.

| Caminho | p50 | p95 | EXPLAIN execution |
| --- | ---: | ---: | ---: |
| Probe lexical/presença | 817,5 ms | 895,2 ms | 776,8 ms |
| Híbrida com vetor | 1.675,0 ms | 1.786,9 ms | 1.772,6 ms |
| Duas RPCs sequenciais | 2.495,0 ms | 2.615,6 ms | — |

A híbrida está abaixo do timeout de cliente de 2s neste cenário, mas **não atende à margem recomendada de p95 ≤1,5s**. Pool, rede e concorrência podem consumir a folga restante; desempenho continua bloqueador de piloto. A soma das duas RPCs não equivale ao deadline individual nem inclui embedding/planner/resposta. Não há evidência de latência do provedor para alterar o timeout de 1s. HNSW não foi adicionado.

Artefatos: [reconciliação, hashes e resultados](benchmarks/assistant-hybrid-v3-reconciled-schema.json), [EXPLAIN resumido, sem constantes vetoriais](benchmarks/assistant-hybrid-v3-reconciled-explain.txt). SHA-256 da migration inalterada: `85440bc3775cff17f723303a09e519faaef9e7d0326fc8c0cec49f621c936c62`. O teste de disputa reader/DDL observou aproximadamente 172 ms de bloqueio induzido; não mede o rewrite produtivo.

## Reprodução e artefatos

Os exports brutos ficam somente em `work/`, ignorado localmente; não foram vendorizados como migrations ou dados do produto. O SQL `scripts/assistant-hybrid-v3-catalog.sql` consulta somente catálogo e histórico. Para repetir, exportar metadata via acesso de leitura autorizado, nos arquivos listados no cabeçalho do script; não usar dump de dados, repair, pull com alteração do histórico ou DSN remoto no validador.

```sh
work/native-venv/bin/python scripts/test-assistant-hybrid-v3-reconciliation.py
work/native-venv/bin/python scripts/reconcile-assistant-hybrid-v3-schema.py
# Opcional: medição nominal fixa; não é teste de carga
work/native-venv/bin/python scripts/reconcile-assistant-hybrid-v3-schema.py --benchmark
```

Requer Python 3, `psycopg[binary]==3.2.10` no venv temporário e Docker local. Sem dependência nova em package.json/package-lock.json. Cada execução remove seu contêiner. O JSON de reconciliação e os planos resumidos permitem revisão sem publicar os exports brutos.

## Estratégia de carga e calibração

1. **Carga SQL offline**, com schema reconciliado e seeds sintéticos: 0/4k/20k/100k vetores, dois tenants, dados ativos/expirados/deletados, janelas estreitas e largas, todos os filtros/idades/zonas. Testar probe/híbrida/duas RPCs e distribuição de cobertura 0/10/100%. Separar resultados por seletividade e tenant; não enviar projeções à OpenAI.
2. Concorrência gradual **1, 2, 4, 8**, durações fixas com teto de requisições, warm-up e amostras suficientes por cenário. Configurar timeout **externo por conexão**, cancellation e lock_timeout no banco descartável. Registrar p50/p95/p99, QPS, erros/timeout/fallback, CPU/memória, buffers/spill, locks/deadlocks, retries e EXPLAIN. Em outra fase controlada, variar workers 1/2/4 e UPDATE/exclusão/expiração concorrentes. Não executar DDL concorrente com tráfego de produção.
3. Critérios de engenharia recomendados: zero vazamento/alargamento de filtro ou falso total; zero deadlock em execução normal; cancellation comprovado; p95 por RPC com margem frente ao cliente 2s (alvo 1,5s), p99 dentro do deadline, sem transformar erro em vazio. Interromper degraus quando o limite de timeout/recursos se deteriorar; não esconder falhas excluindo amostras. Validar também limite agregado/global 60s para compostas e cache. Avaliar HNSW somente se o EXPLAIN atribuir gargalo ao scan vetorial e uma comparação medir ganho preservando recall/filtros.
4. **Integração HTTP/SSR em ambiente autorizado separado**, com contas/organizações/evidências sintéticas e políticas equivalentes: JWT/AAL1/AAL2/MFA efetivo, sessão, acesso e hidratação/URLs assinadas, PostgREST/pool, request cancel e indisponibilidade do provedor. Não usar produção ou clientes como sandbox; nenhuma criação de projeto/branch paga ou deploy está autorizada nesta tarefa.
5. **Embeddings reais só após autorização separada**: primeiro o smoke sintético fixo já preparado (`scripts/eval-assistant-embedding-v3-real.ts`, 16 cenas/20 perguntas, teto estimado < US$0,01), depois corpus de calibração com pelo menos 36 perguntas/60 cenas, negativos difíceis e conjunto hold-out. Separar parsing/filtros de recuperação, manter rótulos manuais de relevância e evidência esperada. Incluir compostas, crianças/adultos/texto infantil, objetos, entregas, negação, locais/períodos, follow-up e ausência de cobertura.
6. Modelo **text-embedding-3-small/768** e mesma projeção/versionamento do produto; avaliar limiares 0,20–0,50 (incluindo 0,35), FTS isolado e RRF. Medir precision/recall@k, recuperação relevante de vazio, falsos positivos em negativos e violações de filtro; publicar também perguntas não projetáveis/cobertura/denominadores. Usar hold-out para escolha final, não somente os exemplos que calibraram o limiar. Semântica não é prova visual de criança/objeto/identidade.
7. Medir p50/p95/p99 do provedor em amostra/horário/região declarados, contabilizar falhas e usage; zero retries por padrão e orçamento máximo antes da chamada. Só rever o timeout de 1s com essas medidas e orçamento agregado explícito. Tarifa deve ser revalidada; a estimativa anterior de US$0,02/milhão resulta em ~US$0,0000012 por projeção de 60 tokens, sem planejador/resposta/infraestrutura. Não houve cobrança nesta tarefa.

## Bloqueadores efetivos para um piloto controlado

O erro do replay indiscriminado **deixou de bloquear a validação da migration nova contra o schema atual de aplicação**. O histórico continua divergente; não foi convertido em um histórico supostamente limpo.

- **Aplicação isolada e autorizada:** preparar execução somente do SQL pendente revisado, pelo seu checksum, com guardas de estado/locks e registro de versão apropriado. **Não usar db push indiscriminado** nesta pasta divergente. Plano de baseline/repair histórico exige decisão separada; não é necessário reescrever arquivos antigos para testar o piloto.
- **Carga/cancellation e integração Supabase:** validar margem de p95/p99 sob concorrência, limites efetivos de pool/API, rollback operacional e fluxo real de MFA/evidências em ambiente autorizado. O teste nominal/SQL local não fecha esses pontos.
- **Relevância/custo reais:** autorização para experimento sintético pago, resultados do modelo, cobertura do vocabulário e calibração/hold-out do threshold. Dados de clientes continuam proibidos sem autorização específica; métricas sintéticas não aprovam rollout.
- **Plano de indexação/piloto:** autorização separada para scheduling/worker, controles e allowlist de uma organização de teste, orçamento e monitoramento. Preferir acontecimentos novos; qualquer backfill precisa autorização própria. Definir responsável e critérios de interrupção: erro, filtro indevido, custo ou latência fora do orçamento; desligar flags/worker preserva o motor legado.

Pronto para revisão dos resultados com recursos OFF; **não pronto para ativação**. Agent 1.0.3, produto, migration pendente, main e staging preservados.

# Continuidade entre zonas — gate conservador do backend

Esta mudança não reconhece pessoas, não identifica objetos entre caixas e não associa compras por aparência, proximidade, nome de track ou coincidência temporal. Não modifica Agents, biometria, carteira, RLS/MFA, migrations históricas, credenciais ou gates de produção. Acrescenta somente uma migration pendente; nenhuma instalação remota foi executada. Nenhuma imagem real ou chamada paga foi utilizada.

## Contrato implementado

`cross-zone-continuity.ts` valida janelas privadas já carregadas/autorizadas pelo servidor. Organização, câmera, filial e perfil devem coincidir; zonas, terminais e sessões devem ser distintos. Referências de quadros/digests e provas temporais existentes são verificadas pelo consumidor canônico `verifiedTemporalClock`. Não são criadas nem aprovadas provas neste fluxo.

O resultado sempre mantém `identityEstablished:false`, `mergeTracks:false` e `unitsComparable:false`. Janelas calibradas disjuntas podem apenas excluir adjacência temporal; janelas sobrepostas/próximas exigem revisão e não comprovam transferência. Relógio declarado pelo cliente, aparência semelhante, mesmo identificador local de track, perda de cobertura e ausência de prova não estabelecem continuidade. Fixtures LIFE/IDEAL são integralmente sintéticas; não são homologação visual.

## Integração restritiva

O runtime de rechecagem usa exclusivamente o novo contexto SQL v2, que carrega bindings e peers entre zonas por organização/câmera/filial, dentro da retenção, com limites explícitos (4 bindings e8 peers). Reautoriza os peers, resolve o perfil/zona ativo e consulta as provas existentes. Falha, schema ausente, resposta inválida ou limite excedido não se transforma em busca vazia bem-sucedida. Não há nova inferência por quadro ou consulta de IA.

A migration nova `20261031015437_pdv_cross_zone_atomic_context_off.sql` acrescenta RPCs v2 service-only, SECURITY INVOKER e search_path fixo. O fingerprint inclui o contexto anterior, bindings, perfis, geometrias service/ignore e peers entre zonas. O commit trava gate, câmera, perfis, zonas, bindings, sessões, provas e calibrações em ordem estável e recalcula o contexto. Locks nos pais e filhos cercam INSERTs com FKs e alterações concorrentes; mudança de fingerprint recusa o commit. O timeout de espera por lock é2s. O arquivo antigo permanece intacto. A RPC v1 é adaptada nesta migration nova para manter uma zona e recusar múltiplos bindings ou peers de outra zona, impedindo bypass por versões legadas.

**Atomicidade não cria identidade visual.** Mesmo no contexto v2, câmera com múltiplos bindings continua `inconclusive/ambiguous`, com chave de venda, quantidades e diferença nulas. A própria RPC v2 recusa resultados quantitativos nesse caso. Snapshot não atômico, migration/RPC inexistente ou resposta incoerente não liberam associação. Dashboard usa a mesma restrição ao recomputar registros antigos. Os testes demonstram a estrutura e as corridas sintéticas, não que dois objetos/pessoas foram identificados corretamente.

O protocolo mantém a revalidação otimista das vendas e acrescenta invalidação transacional da projeção atual para INSERT/UPDATE/DELETE em `sale_records` e `sale_items`. Triggers AFTER STATEMENT usam transition tables e bloqueiam incondicionalmente as sessões afetadas em ordem org/session; um segundo comando SPI, com snapshot atualizado após a espera, limpa projeção/digest e agenda recheck. O histórico revisionado permanece intacto. Escritor anterior ao CAS muda o fingerprint; escritor posterior espera e invalida antes de confirmar. Não se reivindica isolamento serializável global da ingestão fiscal, nem cobertura de operações administrativas TRUNCATE/desabilitar triggers, que exigem plano operacional explícito. Homologar locks de instalação/operação, grants de SELECT/UPDATE usados pelos locks, paridade de FKs/papéis/extensões e janela de indisponibilidade numa réplica fiel antes de qualquer instalação. O fixture PG17.6 é compatível e sintético, não clone integral da produção. Nenhuma flag é habilitada pela migration.

## Zonas ignoradas

`resolveTemporalZone` exige zona do tipo `service`, perfil ativo e consulta completa das zonas `ignore` desse perfil, limitada a100. Polígonos inválidos, erro/ausência desconhecida, limite excedido, tenant/perfil incoerente ou qualquer interseção, contenção ou toque com o serviço bloqueiam o slot. A configuração usa esse resolver e não publica uma lista parcial; processamento, reutilização de visual e evidências privadas também o revalidam nos caminhos existentes.

Esta PR **não implementa subtração de máscaras de exclusão** no Agent/backend. Se um ignore sobrepõe serviço, o contrato atual é negar captura/processamento desse serviço. Para permitir tal composição, será necessário versionar exclusões no contrato, no digest e nas máscaras em ambos os lados, com homologação própria. Inspeção pontual de geometrias disjuntas não dispensa revalidação depois de edições. Uma capacidade já emitida pode continuar a captura local até atualização/expiração; esta PR não implementa revogação instantânea no dispositivo. O backend revalida antes do processamento, mas não se deve afirmar que uma edição do ignore já interrompeu o decoder local. Exigir contrato versionado de exclusões e homologação de revogação antes de permitir sobreposição.

## Validação e condições restantes

Testes funcionais sintéticos cobrem LIFE/IDEAL adjacentes e separados, clocks não verificados, tenant/câmera/filial/perfil indevidos, sessões/terminais duplicados, revogação, OFF, falha de leitura, bloqueio de quantidades em câmera multizona e recomputação segura. Testes de exclusões cobrem disjunção, interseção, contenção, borda comum, geometria inválida, erro de consulta, overflow e configuração sem cobertura parcial.

Sem prova de identidade física e homologação real de recursos/cobertura/unidades, esta entrega é um **bloqueio de segurança e contrato testado**, não um motor de continuidade certificado. Merge ou Preview desta PR não autoriza migration, captura, backfill, produção ou liberação de conciliação entre caixas.

Validação local desta rodada:59 testes temporais/integração/segurança aprovados (inclui os27 testes focados); nenhuma chamada paga ou alteração de produção. A execução é sintética e não comprova identidade visual, paridade integral do schema real ou homologação física. A suíte nativa verifica o protocolo de snapshot e os locks no ambiente isolado; não extrapolar tempos para produção.

PG17.6 nativo isolado:14 testes aprovados, incluindo aplicação integral/repetida da nova migration, grants/tenant, equivalência v1/v2 de uma zona, concorrência mista sem deadlock, CAS de binding/ignore/peer, bloqueio de INSERTs por FKs/UPDATEs, idempotência, rollback e recusa de quantidades multizona. Imagem fixada `postgres@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94`; executar `python3 scripts/test-pdv-cross-zone-postgres.py`. Tempo local da suíte:27,78s; não é medida de latência/capacidade de produção.

Sobrecarga: o escritor fiscal legado usa LOOP/INSERT por item (limite3000); portanto AFTER STATEMENT ainda dispara por item nesse caminho. Benchmark nativo sintético de3000 INSERTs individuais e300 sessões retidas com2 quadros:3,385s incluindo docker/psql. Não é p50/p95 nem capacidade de produção, e não cobre JSONs máximos/concorrência/infraestrutura hospedada. Antes de instalar, medir retenção/volume reais em réplica fiel e janela de locks; não presumir custo zero, ausência universal de deadlocks ou que o timeout da API comporta o pior caso. Nenhuma inferência, envio, crédito ou dado real foi usado.

Rollback operacional: manter gates OFF e não chamar RPCs v2 antes da instalação autorizada; após instalação, desligar somente os consumidores/gates mantém schema/histórico preservados. Não remover triggers de invalidação durante escrita fiscal ativa sem uma janela específica e revalidação dos resultados. Rollback de DDL/restauração/locks deve ser ensaiado numa réplica fiel e autorizado separadamente; esta PR não aplica nem aprova a migration em produção.

## Dependências reais identificadas em produção — 30/10/2026 (inspeção sem alterações)

O Supabase `xwejfayeackbrilipgrj`, PostgreSQL 17.6, contém a fila `pdv_temporal_sessions` e as reservas de upload, mas **não** contém as antigas tabelas/funções da fila de análise visual, nem as provas de calibração, nem as projeções de reconciliação. A PR #119 **não pode ser aplicada sozinha**.

A ordem de dependência para um **clone fiel e isolado** (com permissões, políticas, extensões, FKs, Storage, functions e triggers equivalentes, sem copiar dados sensíveis) é:

1. `20261027190220_pdv_visual_queue_off.sql` — cria `pdv_visual_pilot_gates` e `pdv_visual_jobs`.
2. `20261027194524_pdv_visual_retry_off.sql` — acrescenta reprocessamento/leases da fila visual.
3. `20261028010751_pdv_visual_storage_off.sql` — cria especificações e resultados visuais.
4. `20261028013121_pdv_visual_calibration_off.sql` — cria calibrações e provas de timings para arquivos.
5. `20261028134816_pdv_temporal_sessions_off.sql` — **já instalada em produção com outra versão** (`20261030182204`). Não reaplicar em produção. No clone, garantir apenas sua presença antes do item 6.
6. `20261028190243_pdv_temporal_reconciliation_off.sql` — cria prova temporal, histórico e colunas de reconciliação, RPCs v1.
7. `20261031015437_pdv_cross_zone_atomic_context_off.sql` — acrescenta protocolo v2, invalidação fiscal e locks.

As migrações 1–4 e 6 **não constavam aplicadas** no banco em 30/10, embora os arquivos existam no GitHub. Revisar os controles OFF e as dependências de cada arquivo antes de qualquer replay. A migration da PR #119 agora aborta transacionalmente antes de alterar o esquema e identifica nominalmente objetos ausentes; isso não substitui o teste fiel.

O inventário **somente leitura** para conferir a base está em `scripts/pdv/sql/readonly-cross-zone-prerequisites.sql`. Não utilizar `CREATE TABLE IF NOT EXISTS` para esconder drift: preferir reconciliar o histórico real de migrations, as constraints e as políticas. Concluir aplicação, reversão de snapshot e provas de autorização/RLS em clone e atualizar o relatório da PR antes de solicitar autorização de produção. Nenhuma dessas migrations ativa por si só o piloto ou prova quantidade de produtos.

### Bloqueios administrativos independentes do código

- GitHub Actions `Validate Web App` na HEAD `433fe549`: zero milissegundos faturáveis, `runner_id=0`, nenhuma etapa; falha de infraestrutura/conta antes do runner. Inspecionar limites e políticas Actions da organização, não afirmar que houve falha de build.
- Vercel Preview das PRs #115/#118/#119 está `BLOCKED`: o autor `miriamithiel` precisa estar associado à equipe Vercel do projeto; não contornar o controle com deploy manual de outro usuário.
- A PR #118 inibe novos avisos `object_removed` sem prova: há pelo menos uma regra ativa desse tipo na produção. Exige decisão explícita de rollout e mensagem ao cliente antes do merge, para não desativar um recurso silenciosamente.


## Rodada de 31/10/2026 — clone fiel, continuidade de objetos e correção da suíte nativa

- **Cadeia validada em clone fiel** (imagem Supabase 17.6.1.147, paridade exata de catálogo com a produção
  nas 13 tabelas do fecho): 16 testes — guarda, transação única com rollback/recuperação, ACL/RLS/FKs,
  isolamento com JWT real, escritor fiscal real (cancelamentos total/parcial, fracionários, reprocessamento),
  concorrência sem deadlock nem projeção desatualizada, crash recovery, rollback testado e impressão digital
  pós-instalação. Procedimento de produção: `CROSS-ZONE-MIGRATION-CHAIN-VALIDATION.md`.
- **Defeito corrigido:** `scripts/test-pdv-cross-zone-postgres.py` falhava no `setUpClass` desde o guarda de
  pré-requisitos (`892157b`), pois o stub não aplicava a fila visual/specs. Agora aplica a cadeia completa; 14/14.
- **Continuidade de objetos:** avaliador determinístico `src/pdv-legal/object-continuity.ts` com critérios
  explícitos e 16 testes; caso real LIFE/IDEAL avaliado localmente e mantido `inconclusive` com justificativa
  técnica (`OBJECT-CONTINUITY-EVIDENCE.md`). O gate entre zonas não foi afrouxado.

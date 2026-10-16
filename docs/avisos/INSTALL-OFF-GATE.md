# Avisos — instalação OFF: gate executável e checklist (16/10/2026)

> **Estado:** preparação apenas. Nenhuma migration aplicada, nenhum ajuste de Supabase, nenhum token, envio ou consumo de crédito. Este documento não autoriza mudanças de produção.

## Ambiente e evidências observadas (somente leitura)

- MonitorIA: Supabase `xwejfayeackbrilipgrj`, região `us-west-2`, PostgreSQL **17.6**, `ACTIVE_HEALTHY`.
- minhAi: Supabase `qyonozbroekuqlotqcbm`, região `sa-east-1`, PostgreSQL **17.6**, `ACTIVE_HEALTHY`.
- `main` MonitorIA: `197b147c6e7f1a6468b6819db10161462d6db876` (PR #33 integrada).
- `main` minhAi: `d40d6f6f431afbf8f0a555d126406aa526c81b8a` (PR #64 integrada).
- Código Vercel em produção nos dois projetos, **dispatch/inscrição/cobrança OFF**. A ausência das tabelas de Avisos é apresentada como configuração pendente na UI.
- MonitorIA: **159** versões em histórico remoto; na comparação com arquivos locais, **41** versões remotas não possuem arquivo de timestamp correspondente. minhAi: **124** versões remotas; **114** sem arquivo de timestamp correspondente. Os valores descrevem *histórico versus arquivos*, não demonstram sozinhos que o schema esteja inválido.
- Os seis helpers financeiros da Pesquisa IA coincidem com os MD5 originais esperados; é necessário repetir o teste imediatamente antes da instalação.
- `public.aviso_rules`, `public.aviso_dispatches`, `private.aviso_runtime` e `public.monitoria_gateway_replay_receipts` estão ausentes em produção (esperado). As tabelas de câmeras, organizações, ocorrências, sessões e créditos estão presentes.
- No instante consultado não havia espera de lock nem sessão idle-in-transaction; isso **não** elimina a necessidade de janela e timeouts na instalação.
- Não há clone de produção **integral e restaurado** validado. Os testes anteriores usaram subset sanitizado de schema e testes de SQL reais isolados, não uma recuperação completa do projeto Supabase.
- No minhAi, Supabase Branching apresenta uma branch antiga `main` em `MIGRATIONS_FAILED`; o check Supabase Preview pré e pós-merge apresenta histórico de versões remotas inexistentes nos arquivos locais.

## Artefato de pré-instalação

`supabase/preflight/avisos_off_readonly.sql`

Somente `SELECT`, sem dados pessoais ou alteração de estado. Verifica objetos requeridos, colunas críticas, hashes dos seis helpers financeiros, ausência de migrations de Avisos, executor e pressão de locks. **Execute em conexão de leitura** e preserve apenas resultado sanitizado.

**Falha de qualquer linha essencial**: interromper; não executar instalação e não mascarar erro via `migration repair`, `db reset --linked` ou `db push`.

## Bundle estritamente permitido — somente após TODOS os gates abaixo

| Ordem | Arquivo | Conteúdo | Decisão |
|---|---|---|---|
| 1 | `20261015163000_avisos_phase2_rules_delivery_off.sql` | Tabelas/RLS/limites e **altera os seis helpers financeiros comerciais em uso** | Pendente, **não instalar ainda** |
| 2 | `20261015232500_avisos_durable_backend_off.sql` | Push durável, outbox, proteção de recibos e RPCs | Pendente, **não instalar ainda** |
| — | `20261015232501_avisos_active_rules_operational_gate.sql` | Permite status `active` sob gate | **EXCLUIR, não autorizada** |
| — | minhAi `20261015174500_monitoria_gateway_replay_receipts.sql` + `security-drafts/monitoria_gateway_receipt_operations.sql` | Infraestrutura do gateway; draft de operações ainda não é migration versionada | **Fora do bundle MonitorIA e da instalação atual** |

SHA256 de referência dos arquivos revisados: fase 2 `f3efd44da1cd4d676db02db7fed6e066cca2584b765673cad8d8ac8631667218`; backend integrado `7de11881ee9af0e211638cf970a00d2bbe06f47e3de61daf4679f5e87bb9b4de`. Recalcular hashes nos bytes exatos antes de qualquer futura execução. NÃO alterar migrations históricas para forçar paridade.

## Gates obrigatórios ANTES de instalar

1. **Histórico e drift:** inventário completo de `supabase_migrations.schema_migrations` e arquivos GitHub; mapear diferenças a objetos já instalados. Identificar explicitamente quaisquer migrations locais não aplicadas. Não usar `supabase db push` geral nem mudar estado remoto via `migration repair` para silenciar checks.
2. **Backup/restore verificáveis:** operador deve confirmar backups disponíveis (timestamp/retention) em Supabase Dashboard → Database → Backups e exportação independente adequada; executar **restore real em ambiente isolado**, registrar consistência, roles, extensões, auth, storage metadata, rotinas, triggers e contratos financeiros. O backup PostgreSQL não inclui os **bytes dos arquivos no Storage**; planejar backup e teste de recuperação dos objetos de Storage separadamente. **Backup disponível sem restore testado não satisfaz este gate.**
3. **Fidelidade:** PostgreSQL 17.6, roles/ACLs, RLS, schema `auth`, `storage`, `private`, extensões, funções comerciais e tabela de migrations; comparar metadata e constraints com produção. Nenhum dado pessoal em logs ou fixtures compartilhadas.
4. **Teste de instalação:** executar **somente os dois arquivos OFF** em ambiente de recuperação fiel, na ordem, capturando os erros e timeouts. Repetir instalação idempotente quando aplicável e verificar rollback/restore, lock-time, efeitos nas transações de Pesquisa IA, caps, concorrência e proteção de recibos; nenhuma notificação real.
5. **Plano de operação:** janela de baixo tráfego aprovada, executor versionado que registre as versões corretamente, `lock_timeout`/ `statement_timeout` aferidos, monitoramento e procedimento de parada/recuperação. Como os helpers da Pesquisa IA serão redefinidos, rollback deve considerar contratos financeiros reais. Não executar DDL/restore em horário aleatório.
6. **Autorização:** obter aprovação **específica para a aplicação exata das duas migrations de produção**, depois de fechar 1–5. Aprovação para fazer preflight ou merge OFF não equivale à autorização de DDL.

## Gates DEPOIS de instalar OFF (ainda sem envio)

1. Verificar tabelas, constraints, triggers, grants, RLS, funções e histórico versionado; garantir `private.aviso_runtime.delivery_enabled=false`, `paid_enabled=false`, `enrollment_enabled=false`, limites globais de envio zero e ausência de cron/worker ativo.
2. QA autenticado em `monitoria.cam` e `vip.monitoria.cam`: owner/admin/viewer, MFA, múltiplas organizações, troca de conta, sessão expirada, câmeras removidas, edição, pausa, limites, catálogo de 12 regras, históricos e acesso a evidências. Sem inscrições reais OneSignal nesta etapa.
3. Somente após esses checks, aprovar separadamente `MONITORIA_AVISOS_RULE_CONFIG_ENABLED=true` para liberar **rascunhos/pausas** e testar cadastro. `active` e disparos permanecem proibidos. Conferir que fundos da Pesquisa IA não são afetados por edição de rascunho.
4. Não ativar OneSignal, gateway, Meta/APIBrasil, worker, query de resultado ou créditos com esta autorização. Isso exige QA HTTPS, vínculo real, consentimento comprovado e ACK externo homologado.

## Critérios de stop/rollback

- **Stop imediato:** divergência do manifesto MD5, vínculo/org inesperado, executor sem permissão apropriada, função comercial alterada sem diff, lock/timeout não aprovado, backup ou restore não comprovado, Storage sem estratégia, migration futura incluída, novo cron/gate ativo, ou cheque de produção falhando.
- **Não apagar** reservas, recibos, ledger ou mensagens com ACK desconhecido; não liberar créditos por TTL; bloquear novos permits e reconciliar somente com prova durável autenticada.
- Manter integração PDV Legal em branch separada e sem dependência desta operação.

## Fontes e limitações

- [Supabase: Database Backups](https://supabase.com/docs/guides/platform/backups): backup do banco não contém arquivos binários do Storage; restore de produção gera indisponibilidade.
- [Supabase: Database Migrations](https://supabase.com/docs/guides/deployment/database-migrations): diferenças entre histórico remoto e diretório local bloqueiam `db push`; reparação sem verificação não é segura.
- PR #33 e PR #64: seus relatórios descrevem suites sintetizadas e habilitação OFF, não certificam recuperação integral ou provedores reais.
- Este arquivo não é evidência de backup existente, restore testado ou aprovação de instalação.

# Indicação — candidato independente para MonitorIA Standard/VIP

Base MonitorIA: main `72ed89ec4faa20e1add055f818dfbdfeccc803e3` (2026-12-16).
Reaproveita PRs #267 e #272, reunidos na #273. **Não mesclar essas PRs
empilhadas para liberar esta seção**: elas incluem prévia de preços, trial e
onboarding não pertencentes ao escopo atual. Conciliar a seção nas PRs antigas
antes de fechá-las; não apagar seus outros trabalhos.

## Escopo

- Menu Indicação para proprietário/administrador de empresa selecionada no
  dashboard comum (Standard/VIP), com as restrições de autenticação e onboarding
  existentes. Sem acesso a câmeras ou dados fiscais de empresas indicadas.
- Solicitação idempotente da conta verificada; empresa e e-mail confirmados
  são enviados ao hub após ação explícita. Aprovador precisa do UUID proprietário
  configurado, allowlist interna e AAL2 + sessão verificada.
- Aprovar manualmente o parceiro primeiro no hub minhAi existente e vincular à
  solicitação MonitorIA no painel Admin. Revalidar e-mail e vínculo da empresa.
  Não cria outro cadastro de parceiro, nem promove automaticamente oportunidades.
- Comissão individual de 5–40%, registro de vigência (hoje/futura), sem
  progressão. 100% da instalação guiada somente quando realizada pelo parceiro
  autorizado e o recebimento for confirmado. Nenhum desconto do cliente final
  é alterado.
- Dashboard mostra cadastros e estados de indicação sem IDs de cliente/câmera,
  valores efetivamente registrados, histórico e indicadores indisponíveis como
  indisponíveis. A tabela administrativa mostra totais registrados.
- Rota /p/[slug] primeira atribuição com cookie HttpOnly de 30 dias, apenas
  para parceiros ativos vinculados. Se o hub estiver indisponível no clique,
  preserva o slug não confirmado para revisão humana, sem gerar crédito.
  Não concede direito, desconto ou teste; a criação de empresa genuinamente
  nova nos três caminhos existentes (onboarding, guiado, convite) grava a
  referência e o cadastro na mesma transação, conservando RLS/gatilhos de
  organizações. Não há captura retroativa de clientes existentes.
- Fila persistente no banco MonitorIA: lote máximo de 5 a cada execução do
  cron operacional existente (trabalho pós-resposta, flags OFF = nenhum acesso
  à fila). Lease de 2 min, backoff de 5–60 min e replay idempotente do hub.
  Links não confirmados ou recusados ficam para revisão do proprietário com
  MFA; decisão de retentar ou encerrar exige justificativa auditada.
- Nenhum novo webhook, agendamento, alteração de fatura, preço, repasse,
  entitlement ou pagamento automático. As funções de ledger foram preservadas como contrato
  candidato e testadas com recebimento sintético; nenhuma rota as invoca.

## Gate de publicação e rollback

As flags abaixo são falsas por padrão e independentes da prévia comercial.
O projeto Supabase minhAi é o hub **qyonozbroekuqlotqcbm**, não o banco
MonitorIA xwejfayeackbrilipgrj. A chave server-only deve permanecer em segredo.
O produto histórico do hub é `monitoria_vip`; não renomear/deduplicar programa
nem alterar os programas de outros produtos. A disponibilidade para Standard
e VIP é na UI e nas regras MonitorIA; verificar a política do hub antes de ativar.

1. Conferir o schema real do hub, as migrations já aplicadas, o programa ativo,
   as funções, grants/RLS, índices e as chaves apropriadas. A consulta de
   produção retornou timeout, embora o projeto esteja ACTIVE_HEALTHY.
2. Instalar o SQL candidato **em laboratório isolado** a partir do contrato
   original. `partner-hub-candidate.sql` é exclusivo do banco minhAi.
   `monitoria-outbox-candidate.sql` é exclusivo do banco MonitorIA. Nenhum
   dos dois é uma migration de produção ainda. Para o segundo, a consulta
   somente leitura de 16/12/2026 confirmou a tabela organizations, política
   organizations_insert_self e quatro gatilhos existentes, inclusive billing.
   A RPC usa a mesma role autenticada, sem substituir esses gatilhos.
   Em homologação, conferir schemas completos/constraints/RLS e execução das
   funções e dos gatilhos reais antes da adoção.
   A fixture de teste reproduz o SQL `20261007005406_sdr_partner_programs.sql`
   de BigCorps/minhAi, ref `943ef7656b5687661bb2088afb07c84118eac1d2`, com
   apenas os pré-requisitos SDR substituídos por tabelas mínimas no teste.
3. Preview: configurar flags e hub exclusivamente isolado, com contas fictícias.
   Conferir desktop/mobile, owner/admin vs viewer, não autenticado, MFA,
   solicitação pendente/recusada, aprovação, parceiro pausado, dois parceiros,
   link inválido, cadastros existentes, Standard/VIP, erros e idempotência.
   Não apontar preview ao hub de produção (guard impede).
4. Antes de liberar link/atribuição: homologar outbox em staging integral,
   incluindo os três fluxos reais de signup, queda antes/depois do commit,
   reexecução do cron, bloqueio da atribuição retroativa, aprovação/rejeição
   de links não confirmados e comportamento de login por outro dispositivo.
   O cadastro indicado e a referência são atômicos no banco local; se o
   banco local ou a migration falhar, não criar a empresa sem a referência.
   Um clique sozinho não comprova captura (cookie pode expirar ou ser
   apagado). Validar fluxo VIP cross-domain e conflitos com links do vendedor.
   Mantê-lo OFF até completar esta homologação.
5. Sincronizar os indicadores reais de teste, conversão e câmeras com dados
   confirmados e o ledger com recebimentos elegíveis, estornos e instalação
   efetivamente realizada; validar regras de repasse manual. Não apresentar
   os totais registrados como previsão de pagamentos. Nenhum repasse automático.
6. Somente após revisão independente, testes, homologação e autorização expressa,
   aplicar SQL revisado ao hub real por migration versionada da minhAi e ao
   banco MonitorIA por migration versionada separada, conforme escopo.
   Configurar envs no projeto Vercel apropriado e ativar gradualmente.
   Configuração inicial somente leitura: MONITORIA_REFERRALS_ENABLED=true;
   habilitação da solicitação/admin: MONITORIA_REFERRALS_WRITES_ENABLED=true;
   link/atribuição: MONITORIA_REFERRALS_ATTRIBUTION_ENABLED=true apenas
   após o gate 4. Flags ON não substituem autorização de acesso.
7. Rollback: desativar atribuição, escrita e, se necessário, a seção. Preservar
   cadastros e histórico. Nunca restaurar snapshot sobre dados de produção.

## Testes

`node --import tsx --test test/monitoria-referrals.test.ts test/monitoria-referral-outbox.test.ts`:
- flags, separação preview/produção, roles e valores de comissão;
- migration base real + contrato candidato em PostgreSQL PGlite descartável;
- negação anon/authenticated, solicitação idempotente, aprovação única, recusas,
  isolamento por produto/parceiro, bloqueio de autoindicação, first touch,
  projeção Zod, registro sintético de comissões e estorno após repasse.
- outbox atômica simulada com RLS, sessão, triggers existentes representados
  por bootstrap e marcador sintético, colisão de slug e rollback, negação
  de roles, conta não verificada, organização pré-existente, fila indisponível,
  lease, backoff, repetição do mesmo ID no hub mesmo após pausa, revisão
  manual auditada, recusa de lease obsoleto e nenhuma captura em cadastro normal;
- Primeira execução CI do PR #334: TypeScript passou, 2.116 testes passaram
  e 27 falharam; a comparação por nome com o CI da main 72ed89e (28 falhas)
  não identificou nova falha naquela revisão. Build não executado por falha
  da etapa de testes. Validar novamente a revisão com outbox.
- Tipagem focada validada contra tipos do SDK/Next/React instalados, com
  declarações dos módulos do projeto ausentes do checkout parcial.
  Build e regressão completos ainda requerem repo completo/CI.
- HTML dos estados pré-aprovação, pendente e ativo renderizado com dados
  sintéticos. Chromium local não concluiu a captura; validação visual em
  Preview permanece pendente.

Esta branch não contém alteração nos serviços da Ideal Life, Agent, Inference,
PDV, Onii, cobrança, catálogo, entitlement ou trial. O cron operacional web
recebe um único callback isolado, somente quando a flag de atribuição estiver
habilitada; o fluxo de alertas/jornadas existente permanece intacto.

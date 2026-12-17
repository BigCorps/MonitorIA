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
- Solicitação idempotente por conta verificada e empresa selecionada; empresa e e-mail confirmados
  são enviados ao hub após ação explícita. Aprovador precisa do UUID proprietário
  configurado, allowlist interna e AAL2 + sessão verificada.
- Aprovar manualmente o parceiro primeiro no hub minhAi existente e vincular à
  solicitação MonitorIA no painel Admin. Revalidar e-mail e vínculo da empresa.
  Não cria outro cadastro de parceiro, nem promove automaticamente oportunidades.
  Todos os acessos e decisões são vinculados ao par usuário/empresa, com
  exclusividade por empresa; trocar de empresa não mostra a parceria anterior.
- Comissão individual de 5–40%, registro de vigência (hoje/futura), sem
  progressão. A condição comercial prevista de 100% da instalação guiada depende
  de realização pelo parceiro autorizado e recebimento confirmado. O registro
  de instalação está bloqueado no contrato candidato e na tabela financeira
  até comprovação independente de autoria do serviço e origem do pagamento. Nenhum desconto do cliente final
  é alterado.
- Dashboard mostra cadastros e estados de indicação sem IDs de cliente/câmera,
  valores efetivamente registrados, histórico e indicadores indisponíveis como
  indisponíveis. A tabela administrativa mostra totais registrados. O indicador
  de teste gerenciado descarta datas/fusos inválidos (inclusive SQLSTATE 22009)
  por registro, sem abortar a consulta. Totais com cobertura desconhecida
  continuam NULL: não apresentar uma soma parcial como um total confirmado.
- Rota /p/[slug] preserva a primeira indicação válida com cookie assinado
  (HMAC), HttpOnly, Secure, SameSite=Lax, de até 30 dias, compartilhado
  entre monitoria.cam e vip.monitoria.cam em produção. Preview usa cookie
  isolado e host-only. A ambiguidade do cabeçalho bruto é capturada pelo proxy
  antes de atualizar a sessão Supabase e propagada como marcador interno
  exclusivamente de negação, recalculado a partir do request (não confiado ao
  cliente). Assim o parser de Cookie não esconde duplicatas durante refresh.
  Apenas UTMs e identificadores de campanha permitidos
  são propagados; outros parâmetros não redirecionam o usuário. O convite
  do vendedor continua funcionando e não substitui a primeira indicação válida. Se o hub estiver indisponível no clique,
  preserva o slug não confirmado para revisão humana, sem gerar crédito.
  Não concede direito, desconto ou teste; a criação de empresa genuinamente
  nova nos três caminhos existentes (onboarding, guiado, convite) reserva a referência antes de criar a empresa, com o mesmo UUIDv5 estável do cadastro inicial sem indicação.
  A criação usa o INSERT autenticado original, com esse UUID, conservando
  RLS/gatilhos existentes e sem depender de RPC ou tabela da fila de entrega.
  Reenvio simultâneo, slug ocupado ou perda da resposta não cria outro ID;
  a leitura de recuperação exige o UUID e o proprietário exatos. A criação
  posterior de empresas adicionais continua independente deste mecanismo.
  A reserva possui seu próprio intent_id para preservar histórico expirado
  sem impedir nova reserva válida para o mesmo UUID estável.
  O primeiro local nos caminhos manual, guiado, recuperação e convite usa
  UUIDv5 determinístico por organização e INSERT com ON CONFLICT(id) DO
  NOTHING; confirma o mesmo tenant/UUID após resposta perdida. Um local
  legado já existente permanece intacto. Sem unicidade por nome, sem alterar
  a criação de locais adicionais, sem apagar duplicatas históricas.
  Convites Standard e VIP retomam a empresa existente com zero locais pelo
  formulário de primeiro local, para owner/admin, sem nova organização.
  O contexto obrigatório do formulário (usuário, empresa e modo) precisa
  coincidir com a seleção autenticada no envio, inclusive na ativação.
  Uma aba antiga não pode cadastrar local nem resgatar convite noutra empresa.
  A ação de ativação exige leitura autenticada bem-sucedida de um local;
  convites já resgatados só retomam para o mesmo usuário e organização e
  não repetem a ativação. Erro de consulta não equivale a ausência de local.
  O cron materializa a reserva durável na fila apenas quando encontra o
  UUID e owner exatos, criados após a reserva e antes da expiração.
  Conflitos ficam explícitos no admin; não atribuir outra empresa. A referência
  confirmada é imutável e pendências ainda não vinculadas podem ser confirmadas
  antes de criar a organização. Reservas órfãs vencidas podem expirar sem apagar
  histórico, permitindo nova tentativa. Se a reserva independente também
  estiver indisponível, não descartar silenciosamente uma indicação válida. Não há captura retroativa de clientes existentes.
- Antes de atribuir no hub, todas as novas referências ficam pendentes de
  conferência independente da identidade empresarial pelo admin autorizado.
  O cadastro não exige CNPJ verificado, e tax_id editável não comprova
  identidade. O admin confere o CNPJ do indicado e o parceiro precisa ter
  identidade empresarial registrada no hub. O sistema valida dígitos e
  compara somente a raiz do CNPJ; matriz/filiais da mesma raiz são uma
  identidade para evitar autocadastro e atribuição duplicada por outra conta
  ou UUID. A decisão tem ator, data e justificativa; nenhum crédito é
  automático. Um código já validado não pode ser substituído na revisão.
- Fila persistente no banco MonitorIA: materialização de até 10 reservas
  e entrega de até 5 indicações a cada execução do cron operacional existente (trabalho pós-resposta, flags OFF = nenhum acesso
  à fila). Lease de 2 min, backoff de 5–60 min e replay idempotente do hub.
  Links não confirmados ou recusados ficam para revisão do proprietário com
  MFA; decisão de retentar ou encerrar exige justificativa auditada. O hub
  só confirma a reentrega do vínculo exato (link, parceiro, empresa, owner e
  identidade); conflito retorna NULL, sem sobrescrever o primeiro vínculo.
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
   as funções, grants/RLS, índices e as chaves apropriadas. Na auditoria independente de 16/12, foram confirmados em somente leitura
   o programa monitoria_vip ativo, nove tabelas legadas com RLS, grants
   limitados a service_role e compatibilidade da RPC de captura com a fixture.
   O histórico do hub registra 20261007010813 para sdr_partner_programs,
   enquanto o repositório/fixture usa 20261007005406; reconciliar versões
   antes de criar migration. As novas tabelas/RPCs não estavam aplicadas;
   a leitura adicional do link_base_url expirou.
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
   A reserva é durável antes do cadastro; simular indisponibilidade da RPC/
   tabela da fila e confirmar que o cadastro e resgate do convite continuam,
   além da recuperação pelo UUID original. Se a própria reserva falhar,
   não criar sem referência confirmada. Testar resposta de INSERT perdida,
   concorrência, expiração e recuperação em outro browser autenticado.
   Um clique sozinho não comprova captura (cookie pode expirar ou ser
   apagado). Validar fluxo VIP cross-domain e conflitos com links do vendedor.
   Mantê-lo OFF até completar esta homologação.
5. Indicadores: o hub fornece o escopo exato de referências verificadas
   (somente server-side, até 500, sem UUIDs no browser); o banco MonitorIA
   valida todos os pares organização/referral contra a outbox entregue e
   calcula agregados atuais de trial_runs, billing_invoices/items,
   camera_subscriptions e vip_contracts. Teste gerenciado requer o estado e
   datas confirmadas de managedAssistedSetup. Exigir item da câmera com valor líquido e quantidade positivos, não só
   fatura paga por um adicional. A validação do teste gerenciado reproduz
   o contrato canônico managedAssistedSetupState, com teste de paridade e
   janela temporal comprovada de 24h; metadados inválidos = NULL.
   Contratos gerenciados com recebimentos diretos ainda não têm origem de
   pagamento homologada: retornar NULL nos totais relevantes mesmo quando
   aguardam conexão ou pagamento, nunca assumir pagamento ou zero a partir
   de status ativo ou mera configuração. Homologar as regras de períodos, pacotes e
   cobrança gerenciada com fontes reais antes de mostrar indicadores.
   O registro customer_service_installations tem modo, completed_by e
   completed_at, mas não prova que o parceiro efetivamente executou o serviço.
   Portanto guided_installation é rejeitado na RPC e CHECK do ledger até
   definir uma evidência independente e conectar a origem de recebimento.
   Recorrência permanece contrato candidato; a ligação ao recebimento real,
   estorno e aprovação manual precisa de homologação financeira separada.
   Nenhum repasse automático.
6. Somente após revisão independente, testes, homologação e autorização expressa,
   aplicar SQL revisado ao hub real por migration versionada da minhAi e ao
   banco MonitorIA por migration versionada separada, conforme escopo.
   Configurar envs no projeto Vercel apropriado e ativar gradualmente.
   Configuração inicial somente leitura: MONITORIA_REFERRALS_ENABLED=true;
   habilitação da solicitação/admin: MONITORIA_REFERRALS_WRITES_ENABLED=true;
   link/atribuição: MONITORIA_REFERRALS_ATTRIBUTION_ENABLED=true apenas
   após o gate 4, com MONITORIA_REFERRAL_COOKIE_SECRET server-only, de
   alta entropia (mínimo 32 caracteres), igual nos dois hosts de produção
   e distinto do ambiente isolado. A rotação invalida cookies anteriores. Flags ON não substituem autorização de acesso.
7. Rollback: desativar atribuição, escrita e, se necessário, a seção. Preservar
   cadastros e histórico. Nunca restaurar snapshot sobre dados de produção.

## Testes

`node --import tsx --test test/monitoria-referrals.test.ts test/monitoria-referral-outbox.test.ts test/monitoria-referral-cookie.test.ts`:
- flags, separação preview/produção, roles e valores de comissão;
- migration base real + contrato candidato em PostgreSQL PGlite descartável;
- negação anon/authenticated, solicitação idempotente, aprovação única, recusas,
  isolamento por produto/parceiro, bloqueio de autoindicação, first touch,
  projeção Zod, registro sintético de comissões e estorno após repasse.
- reserva durável e outbox simuladas com RLS, sessão, triggers existentes representados
  por bootstrap e marcador sintético, colisão de slug e rollback, negação
  de roles, conta não verificada, organização pré-existente, fila indisponível,
  lease, backoff, repetição do mesmo ID no hub mesmo após pausa, revisão
  manual auditada, recusa de lease obsoleto e nenhuma captura em cadastro normal;
- Auditoria independente do commit 04bfbcc (Node 22.24.0): TypeScript OK,
  67 testes direcionados (main 63), suíte ampla 2.117 passaram, 28 falharam,
  7 pulados (main 2.113/28/7), falhas iguais por nome e diagnóstico.
  Chromium desktop/mobile com dados fictícios validado. Detectados três
  bloqueios: cookie host-only cross-domain, consulta por usuário sem empresa
  e confirmação positiva de uma reentrega divergente. Estes são o escopo da
  presente revisão. A homologação completa precisa ser repetida.
- Revisão 3: seis testes focados (Node 24 local) incluem SQL real da
  fixture e candidatos, dois vínculos da mesma conta, rejeição de reentrega
  divergente e duplicação/autocadastro por raiz de CNPJ, revisão auditada,
  HMAC e expiração, cookie cross-domain e parâmetros de marketing. Validação
  HTTPS local com a rota real, hub fictício e cookie jar HTTP confirma os dois
  sentidos, preservação da primeira referência e recuperação após indisponibilidade.
  Sem acesso a dados reais, sem migrations aplicadas.
- Auditoria independente de 8c5c9d4 (Node 22): 70 direcionados, ampla
  2.123/27/4 vs main 2.117/27/4 (falhas coincidentes), porém TS7022 na
  variável received do teste bloqueou build. Chromium HTTPS, dois bancos
  PG17, três cadastros, gatilhos, primeira atribuição e replay confirmados.
  Novos bloqueios: dependência da fila para criação, parser de cookies,
  fbclid longo e procedência dos indicadores/instalação.
- Revisão 4: sete testes focados e tipagem focada incluindo os três testes
  passaram localmente. O teste simula a tabela da fila ausente, cadastro com
  UUID reservado e recuperação após retorno, rejeição de duplicatas no
  cabeçalho original mesmo com o parser Next colapsando valores, fbclid de
  512 caracteres, escopo exato de empresas no hub, totais SQL por fontes
  sintéticas e bloqueio da comissão de instalação sem evidência. Build
  integral Node 22, Chromium e integração de verdade dos três cadastros e
  resgate continuam exigindo nova auditoria. Nenhuma migration aplicada.
- Auditoria independente de 3ae8a50 (Node 22): TypeScript aprovado;
  71 direcionados vs 64 main; ampla 2.123/28/4 vs 2.116/28/4, mesmas falhas.
  Prebuild, next build direto (58 páginas) e postbuild passaram, mas
  npm run build bloqueou pelo aviso de segurança da dependência compartilhada
  Next.js 16.4.1. Reproduzidos três bloqueios: primeiro local duplicado em
  concorrência, ambiguidade perdida na renovação de sessão e indicadores
  incorretos em fatura de adicional/gerenciado sem prova.
- Revisão 5: nove testes direcionados e tipagem focada passaram no checkout
  parcial Node 24. O adapter do primeiro local foi testado com Supabase JS
  e PostgreSQL PGlite (resposta HTTP perdida e duas leituras iniciais
  concorrentes), o NextRequest/NextResponse real reproduz a reconstrução
  de cookies e conserva o marcador, e a fixture SQL rejeita valores zero
  ou metadados inválidos em paridade com o validador canônico. Em consulta
  somente leitura à MonitorIA, PK sites(id), grants SELECT/INSERT de
  authenticated, políticas de membership/admin/MFA e colunas quantity /
  total_amount_cents foram confirmados. Nada foi aplicado ao banco real.
  Repetir as integrações completas reais, incluindo RLS e refresh do
  Supabase, em staging antes de homologar. O bloqueio de segurança do Next
  é comum à main: identificar advisory exato, preparar atualização de
  dependência em revisão separada e confirmar npm run build normal;
  não suprimir a proteção nem publicar por meio de next build direto.
- Tipagem focada contra tipos SDK/Next/React instalados, com declarações dos
  módulos ausentes do checkout parcial. Build, suite ampla Node 22 e
  homologação dos três cadastros, cron, triggers e browser reais ainda
  precisam ser repetidos em repo completo e staging isolado.

Esta branch não contém alteração nos serviços da Ideal Life, Agent, Inference,
PDV, Onii, cobrança, catálogo, entitlement ou trial. O cron operacional web
recebe um único callback isolado, somente quando a flag de atribuição estiver
habilitada; o fluxo de alertas/jornadas existente permanece intacto.

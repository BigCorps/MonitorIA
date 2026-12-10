# Mini Marketing — integração webhook v1 (fase de homologação)

## Escopo e evidência
Sandbox v1 recebeu oito eventos de duas vendas fictícias: abertura, recusa, retirada parcial, pagamento, cancelamento, estorno e abandono. Ordem de chegada incluiu revisão histórica. O terminal de produção autorizado não enviou amostra real até esta inspeção. Nenhum evento sandbox deve virar venda operacional.

| Capacidade | Evidência |
|---|---|
| Identidade loja/terminal/venda, revisão, horário com fuso | contrato + sandbox |
| Pagamento e cancelamento parcial/total, estorno | sandbox; semântica real pendente |
| Itens (nome, unidade, quantidades, valor) | contrato + sandbox; validar unidades reais |
| Venda real, latência, replay, histórico | pendente |
| Vídeo, zona, duas contagens | pendente |

## Caminho compartilhado
Webhook autenticado -> ledger de eventos por integração, loja e terminal -> normalização do fornecedor (adaptador puro deste PR) -> projeção fiscal autorizada -> agent_pdv_receipts / agent_pdv_terminals -> planner local-receipt-clip-plan -> fila comum pdv_sale_clips -> upload/miniatura -> análises compartilhadas -> PdvMonitoringSale / dashboard padrão.

O adaptador não concede autorização, não grava nem ativa módulo. Preserva ID original e revisão da fonte; usa hash estável de loja/terminal/venda no escopo de módulo. Não inventa pagamento ou quantidade. Quantidade líquida e cancelada permanecem separadas; valores em centavos são convertidos exatamente. A projeção legada suporta três decimais; maior precisão ou divergência fica retida, não arredondada. Itens e pagamentos permanecem como detalhes do adaptador; exposição na UI ainda não implementada. A cancelada sem confirmação de pagamento não vira venda. Confirmar semântica de cancelamento/refund com amostras reais.

## Bloqueios de reutilização (não ignorar)
- agent_pdv_ingest exige revisão consecutiva e primeira revisão 1. Webhook pode iniciar projeção fiscal na revisão 4. Criar projeção autorizada e idempotente de revisões do ledger sem reutilizar credencial local de Syndata; preservar replays/gaps/última revisão. Não criar venda a partir de abertura/desistência.
- loadLocalPdvCaptureGrants: piloto global, provider syndata e IDs numéricos; generalizar por capacidade e autorização explícita, sem habilitar todos os módulos.
- localMonitoringSale / loadModuleSalesPage: restrição syndata e paginação; generalizar com testes de cursor, identidade e autorização.
- revisar RPCs de consulta, grant, ingestão, análise/segunda contagem e continuidade de perfil; algumas verificam provider syndata. Não remover gate sem alternativa de segurança.
- teste de 24h ainda não iniciado. Câmera e perfil ativos não provam gravação contínua. Verificar janela de captura, autorização intensive e ring, prova de venda real/clip/miniatura/duas análises antes de declarar homologação.

## Gates
Obter evento real autorizado e conciliado, com horário e itens. Testes de isolamento/duplicidade/revisão, replay e troca de perfil. Validar regressão PDV Legal e Syndata e câmeras convencionais, escopo misto, filtros, falhas e expiração. Usar fixtures apenas isoladas; nenhuma venda falsa de produção. Não tocar Agent padrão, outros clientes ou credenciais. Ativação do módulo e teste somente após gates aplicáveis.

## Fase 2 — candidato operacional (ainda não implantado)

- Rota `/api/v1/pdv/mini-marketing/webhook` desabilitada por padrão (flag própria; credencial `mwh_live_` distinta da `mwh_test_`).
- `infra/pdv-webhook/operational-schema-candidate.sql` contém a proposta de schema/RPC. Não é uma migration aplicada. Validar em PostgreSQL isolado e gerar migration pela ferramenta canônica antes de produção.
- O ledger e a projeção fiscal compartilham a transação. Credencial escopada ao módulo e terminal, conferência de estabelecimento/Agent/câmera/zona versionada, lock, limite de 60/min, duplicidade por evento e revisão, retenção de eventos históricos sem sobrescrever recibo recente. Projeção desabilitada por padrão e condicionada ao módulo ativado e janela fiscal. Sem importação automática de sandbox.
- Preservar dados e a janela de evidência; nenhum replay de evento de teste pode entrar no dashboard. Revisão posterior não pode alterar horário original de uma venda existente. Detalhes de itens armazenados no recibo quando projetado; exibição no dashboard continua pendente.
- Adicionado teste de contrato que passa o recibo normalizado ao projetor e planner comuns. A autorização da fila real, contrato temporal (v2 ainda exige fornecedor e IDs numéricos), rotas de clipe, recuperação, segunda contagem e SQL de paginação permanecem bloqueios. Não alterar o Agent nem ativar esses caminhos sem validar compatibilidade do runtime e regressões.
- CORREÇÃO DE ESCOPO: credencial sandbox exclusiva de dados sintéticos. A auditoria do fornecedor confirmou que não enviou a venda real nº 2660. Nunca enviar dados reais ao sandbox. A amostra real exige rota/credencial operacionais autorizadas, com projeção desativada até os gates.

## Fase 3 — identidade compartilhada e bloqueio do worker
- `shared-receipt-identity.ts` valida os formatos numéricos existentes da Syndata e o identificador de recibo SHA-256 e filial/terminal alfanuméricos do Mini Marketing. Tipos, projeção, cursor e link de detalhe do dashboard passam a reconhecer ambos; ainda sem liberação de módulos.
- Três testes do validador executados em cópia isolada com Node 22 (3/3). Suíte integral da aplicação e demais testes de integração pendentes.
- Bloqueio concreto: `agent/src/integrations/sale-clip-worker.ts` na main valida filial numérica, terminal hexadecimal de 12 caracteres e envia GET sem `x-monitoria-pdv-local-receipts: 1`. O endpoint `app/api/agent/pdv/sale-clips/pending/route.ts` só libera recibos compartilhados se o worker anunciar essa capacidade; hoje a resposta também fixa provider syndata. O runtime cloud 1.0.6 instalado precisa de homologação específica; não enviar IDs falsos ou contornar o gate. O contrato temporal também exige identidades legadas. Preparar compatibilidade em runtime cloud isolado, preservar Agent padrão, validar versão/artefato e obter autorização de implantação antes de ativar captura de vendas. A solução deve reutilizar ring, planner, upload e recuperação comuns, não criar uma segunda captura paralela.

## Fase 4 — negociação de capacidade cloud e grants de clipe
- PR nativa separada #300, branch feat/cloud-pdv-webhook-worker, commit fc41be54a456419ccc8850fc4d249a320903d7ff. Opt-in Linux por MONITORIA_CLOUD_PDV_WEBHOOK_RECEIPTS=true, mantendo o gate MONITORIA_PDV_SALE_CLIPS_ENABLED e a autorização de câmera existente. Header novo x-monitoria-pdv-webhook-receipts: 1; não reutiliza header da Syndata. O worker não envia sequência legada para recibo webhook, entrega MP4/miniatura para recuperação backend.
- Backend candidato em local-receipt-clip-queue.ts e pending/route.ts: mantém entitlement intensive, clip, zona/perfil, agente, câmera, gate temporal e módulo autorizado. Exige adicionalmente credencial operacional ativa, terminal exato, projeção habilitada e flag webhook. Filtra os grants por capacidade anunciada no polling. Provider devolvido vem do grant, não de constante.
- Validador puro do worker copiado do trecho da branch e executado isoladamente com Node 22: 10/10 casos aprovados (legado, opt-in, gate desabilitado, formato de terminal/hash, fornecedor, duração e HTTPS). Testes completos do worker, build nativo e regressões ainda não executados.
- Pendências: temporal-sequence, recuperação server-side, SQL de admissão/registro, escopo da segunda contagem, itens na UI, migração real e autorização operacional, política de capacidade/retencão de eventos, reprocessamento explícito de eventos held, verificação de qualidade MP4 e ring do cloud. Não habilitar flags nem distribuir artefato antes da homologação. Não alterar produção.

## Fase 5 — autorização de evidência e segunda contagem
- Consultadas em produção as definições atuais de pdv_temporal_register, claim_pdv_counter_review e finish_pdv_counter_review (somente leitura).
- Candidato SQL em infra/pdv-webhook/evidence-authorization-candidate.sql: mantém os contratos atuais; acrescenta grant explícito de webhook para clipe ready, recibo, tenant, módulo, terminal, câmera/Agent, zona ativa, entitlement, credencial operacional e objeto de mídia. Segunda contagem mantém canário explícito, escopo exato, concorrência e limite diário. Não permite opt-in de canário inconclusivo para o novo fornecedor. Nenhuma migration executada.
- Runtime temporal, recuperação, snapshot e leitura visual aceitam identidade fiscal exata do webhook. Worker de segunda contagem pode descobrir uma organização adicional autorizada por ciclo, via RPC própria e flag desabilitada por padrão. Não altera a seleção dos dois precedentes.
- Limitações: revisão SQL independente e testes de integração/regressão pendentes; a retenção do canário webhook exige estratégia de renovação/retirada segura; validar também os gates de publicação final, cron, prioridade e latência. A seleção do cron ainda depende do perfil de contagem autorizado. Nenhum custo de IA, teste comercial, credencial ou entitlement foi ativado. A verificação atual não encontrou vendas reais.

## Fase 6 — sincronização e validação
- Main de referência 867fafa6c3dfef8fd89be7198f1e0b94b7040705; commits de integração nas branches ecf898bfbd0590ec2de55cc8007a119e193675d6 e 0fa7dfde3410d90fe4e14d10ba300b5af41d9b43. Ambos os Previews passaram. O merge de atualização ocorreu somente nas branches, não em main.
- Mantidos componentes e schema v1 de detalhes fiscais da Syndata. Schema de leitura v2 do webhook preserva campos desconhecidos como null, e registra status de pagamento/estorno. Pré-build inclui contratos de identidade, normalização, planner e regressões atuais da main.
- O teste PGlite da transação operacional usa fixture isolada e resolveu ambiguidade do identificador receipt. Preview do commit 7b17efc0f4e125994d5f2fea7f8e8dc4ea046ffd aprovado. Não equivale a aplicar a migração real nem a homologar o resolver de zona real.
- Candidato pdv_webhook_prepare_v1 permite preparar módulo vinculado e credencial separada, inicialmente ambos desabilitados, sem sobrescrever módulo existente e com auditoria do operador. Testes de preparação e escopo adicionados no commit ad947e33ccb34ee8191d1aaeacd0099eb4a060c8; aguardar resultado do Preview.
## Procedimento de entrega operacional
1. Confirmar emissor do cliente publicado, outbox persistente, autorização explícita de dados reais, contrato de unidades/valores/horários e nenhum envio de dados reais ao sandbox.
2. Validar todas as migrations candidatas em PostgreSQL isolado com esquema real e revisar segurança/retentativas/retencao; não aplicar DDL experimental em produção. Validar integração do conector existente e testes nativos do worker cloud. Gerar migrations canônicas, revisão independente e aprovação de publicação.
3. Após publicação autorizada e leitura dos vínculos, preparar módulo via RPC service-only por operador autorizado. Gerar credencial live aleatória de 32 bytes em contexto seguro, armazenar somente SHA-256; enviar segredo por canal seguro, nunca em log/commit. Rota operacional prevista: POST https://monitoria.cam/api/v1/pdv/mini-marketing/webhook. A URL não está liberada até conclusão dos gates; token de sandbox jamais serve.
4. Habilitar somente recepção do terminal autorizado, mantendo módulo pausado e projeção desabilitada. Validar um evento real autorizado; eventos retidos não são vendidos nem geram IA. Recuperação histórica da venda 2660 exige contrato explícito de recuperação de dados disponíveis; não fabricar eventos de início ou horário. Não reclassificar registros retidos automaticamente.
5. Validar runtime cloud com ring, worker, autorização de clipe e rollback restrito à instalação. Após evidência de recepção real, liberar escopo fiscal futuro e cortesia gerenciada de 24h no padrão existente, sem consumir trial convencional; definir início de vigência, gates e política de captura com revisão.
6. Verificar venda nova no caixa, recibo, MP4 original e miniatura sem distorção, duas contagens independentes, gráficos, filtros, cancelamento/revisão e prioridade de vendas novas. Segunda contagem depende de aprovação do canário real; não aprovar por volume fiscal. Conferir Dream Foods e Bom Preço após qualquer publicação.
7. Reversão: desabilitar apenas a projeção e credencial do módulo novo; manter histórico e fila originais. Sem apagar recepção fiscal nem alterar agentes existentes. Registrar vigência, escopo, commits, testes e resultado de cada etapa.

# MonitorIA Avisos — piloto de produção com limites

## Escopo implantável

A PR #61 prepara cron HTTP autenticado a cada minuto, motor de regras, adapters Push/SMS/WhatsApp existentes, reconciliador e barreiras no PostgreSQL por empresa e limite diário. O cron **fica inerte** na ausência de qualquer flag.

A PR #75 da minhAi prepara gates independentes de despacho e consulta de recibos. O gateway mantém HMAC, antirreplay durável, template Meta aprovado, autorização por dados frescos no MonitorIA e nenhum retry automático de recibo desconhecido.

**Nunca se deve publicar um estado "entregue" a partir de HTTP 200 ou de OneSignal optedIn sem token nativo.**

## Dependências operacionais antes de habilitar

1. Aplicar a migration incremental `20261017020000_avisos_production_pilot_dispatch_guard_off.sql` uma única vez, após CI PostgreSQL 17.6. Repetição só em homologação sintética. A empresa com os dois canais confirmados é pré-cadastrada com `enabled=false`, cota 3/dia, sem envios.
2. Instalar, sob `monitoria.aviso_activation_approved=true`, somente a migration revisada `20261015232501_avisos_active_rules_operational_gate.sql`. **Não** executar bundle de migrations históricas e não ativar regras automaticamente.
3. Configurar via Vercel, com controle de acesso e sem logs, o MESMO segredo aleatório HMAC de pelo menos 32 bytes em MonitorIA e minhAi: `MONITORIA_NOTIFICATIONS_HMAC_SECRET`. Essa configuração NÃO deve ser feita no GitHub. Confirmar `CRON_SECRET` e credenciais Supabase de serviço no MonitorIA, bem como IDs/chaves OneSignal Standard/VIP e credenciais da APIBrasil/Meta. Nenhum valor de segredo entra neste documento.
4. No minhAi, preparar `MONITORIA_INTERNAL_GATEWAY_ENABLED=true`, `MONITORIA_AVISOS_RESULT_QUERY_APPROVED=true` e `MONITORIA_AVISOS_PROVIDER_DISPATCH_APPROVED=true` apenas após prova de HMAC, remetente Meta correto, autorização independente e idempotência. Resultado pode ficar ON mesmo se despacho ficar OFF.
5. A carteira do piloto encontra-se em modo comercial legado sem enforcement. **Não mudar o billing_accounts do cliente automaticamente**. Antes de SMS/WhatsApp reais, utilizar fluxo comercial normal, com saldo aplicável, consentimento verificado e limites explícitos, e confirmar que `private.assistant_commercial_enforcement_enabled(org)=true`. Não criar carteira paralela nem créditos de teste fictícios.
6. Confirmar um único tenant piloto ativado (não 0, nem 2). Habilitar `private.aviso_pilot_allowlist.enabled=true` somente para o tenant aprovado; manter teto de três SMS/WhatsApp por dia. Após `20261017170500_aviso_paid_only_daily_quotas.sql`, Push não participa de cotas diárias (regra, organização, global ou piloto) e não usa créditos. Consentimento, assinatura válida, isolamento, cooldown e idempotência continuam obrigatórios. `delivery_enabled=true` apenas após readiness e `paid_enabled` só após enforcement comercial.
7. No MonitorIA, `MONITORIA_AVISOS_WORKER_ENABLED=true`, `MONITORIA_AVISOS_DELIVERY_ENABLED=true`, `MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED=true` somente com assinatura nativa validada. Para pagos, `MONITORIA_AVISOS_PROVIDER_PAID_APPROVED=true` após gateway + carteira prontos. `MONITORIA_AVISOS_RECONCILE_ENABLED=true` mantém consulta read-only de ACKs incertos.
8. Um administrador com MFA pode criar rascunho e ativar a regra no card, e o próprio destinatário deve autorizar recebimento. Não herdar automaticamente autorização de SMS/WhatsApp para todas as regras.

## Verificação como cliente final

- Uma ocorrência real nova, posterior à criação da regra, compatível com tipo/câmera e com evidências retidas.
- Regra ativa, destinatário autorizado e consentimento válido, sem troca silenciosa de canal/câmera.
- Scan cria despacho idempotente, claim/permit únicos, provider recebe no máximo uma vez.
- Recibo acessível somente por destinatário e organização com MFA, respeitando exclusão/expiração.
- SMS/WhatsApp consomem 1 crédito somente no aceite verificado. Rejeição comprovada libera reserva. Timeout/ACK incerto permanece em conferência, sem reenvio automático nem estorno indevido.
- Push somente após token e assinatura nativa do navegador, com teste no app publicado e no domínio da variante correspondente.
- Monitorar logs por **categorias**; não coletar telefones, tokens, IDs privados ou payloads de eventos.
- Só ampliar para mais organizações depois de confirmar entrega real, recibos e reconciliação do piloto.

## Parada de emergência

Desligar worker e gates dos provedores antes de qualquer outra alteração; fechar `delivery_enabled`, `paid_enabled`, `global_daily_limit=0` e `aviso_pilot_allowlist.enabled=false`. Não eliminar outbox, histórico, consumo ou reservas. Consultas/reconciliação de recibos desconhecidos devem permanecer possíveis em modo query-only.

## Bloqueadores conhecidos na análise

- Celular Chrome Dev do piloto sem token de Push nativo, apesar de permissão e SDK OneSignal com `optedIn=true`.
- Enforcement financeiro desligado para a única organização com SMS e WhatsApp homologados; nenhum pacote adicional presente na data da revisão.
- Provisionamento de segredo HMAC compartilhado bloqueado pela ferramenta de Vercel utilizada na sessão; deve ser concluído por acesso autorizado, sem expor valor no chat.
- Não existe confirmação de entrega real para uma ocorrência pós-regra, nem um ciclo completo de crédito pago aceito/rejeitado.

CI sintética, Preview READY e deploy READY não substituem prova de entrega real ao cliente final.

## Atualização de configuração — 17/10/2026

- Sob autorização do responsável, o app OneSignal VIP passou a Web / Typical site, mantendo App ID, origem e inscrições. Worker no painel: caminho e escopo `/onesignal/`, arquivo principal e updater `OneSignalSDKWorker.js`. Prompt sem exibição automática. Boas-vindas do painel desligadas: o fluxo de confirmação durável continua enfileirando uma única mensagem por app/assinatura.
- O inicializador deve fixar `path: "/"` com `serviceWorkerPath: "onesignal/OneSignalSDKWorker.js"` e `serviceWorkerOverrideForTypical: true`; sem isso, o SDK v160610 concatena o caminho remoto e o local, duplicando `/onesignal/`. Não registrar o worker na raiz nem apagar inscrições saudáveis.
- A migration incremental de cotas só substitui funções de autorização/orçamento e remove a unicidade diária dos testes administrativos. Não reexecutar migrations históricas. Push não reserva nem ocupa a cota paga; a unicidade permanente das boas-vindas e o processamento sem retry de resultado incerto permanecem.
- A correção de caminho Typical não comprova resolução do `AbortError / service_error` Android anterior. Confirmar assinatura nativa, vínculo e recebimento no aparelho antes de encerrar essa pendência.

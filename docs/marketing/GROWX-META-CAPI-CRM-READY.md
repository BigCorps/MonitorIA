# MonitorIA — Meta Pixel, CAPI e CRM GrowX (pronto para conexão)

Data: 23/10/2026. Implementação na branch, sem alteração no Supabase nem envs de produção.

## Eventos e privacidade
- Lead da página /teste e Lead VIP: formulário persistido, UTM, consentimento para medição, ID compartilhado com Pixel e CAPI.
- StartTrial: status running da tabela trial_runs, com trialId da RPC no browser e idempotência no ledger.
- Purchase: somente fatura em status paid, confirmação no banco e valor bruto real.
- InvoiceIssued e InvoiceCancelled: eventos de faturamento separados; uma fatura aberta não comprova venda fechada.
- Dados pessoais não são enviados pelo navegador; CAPI só envia hash SHA-256 do e-mail verificado da origem consentida. Sem consentimento de analytics, a CAPI ignora o evento.
- Cada fato possui uma chave permanente no outbox. CRM e Meta possuem tentativas separadas e logs sem tokens.

## Ativar quando houver autorização
1. Revisar e aplicar a migration 20261023153000_marketing_conversion_crm_outbox.sql no Supabase; validar RLS e segurança. Não aplicar por esta branch.
2. Na Meta verificar o conjunto de dados correto; configurar em Vercel Production: META_CAPI_PIXEL_ID, META_CAPI_ACCESS_TOKEN e META_GRAPH_API_VERSION (valor validado na Meta, ex. v25.0); opcional META_CAPI_TEST_EVENT_CODE em fase de testes. Nunca usar NEXT_PUBLIC para tokens.
3. Solicitar à GrowX nome do CRM, API/webhook HTTPS, autenticação, documentação do mapeamento, exemplos, DPA e regras de cancelamento/reembolso. Somente após validação configurar MONITORIA_GROWX_CRM_ENDPOINT e MONITORIA_GROWX_CRM_TOKEN. O adaptador entrega JSON monitoria.crm.v1 por POST, Authorization Bearer e Idempotency-Key; adaptar se a API do CRM tiver outro contrato.
4. Somente depois de validar Test Events e o CRM de teste configurar MONITORIA_META_CAPI_ENABLED=true e MONITORIA_MARKETING_SYNC_ENABLED=true. A rota /api/cron/marketing-conversions usa CRON_SECRET e roda a cada hora. Preview nunca envia dados.
5. Comparar um Lead, um StartTrial e um Purchase reais entre banco, Pixel Helper, Meta Events Manager e CRM, incluindo deduplicação e valores.

## Contrato GrowX v4.1 e faturamento
Conforme cláusulas 3.3.1–3.3.8: qualificação depende de origem e critérios registrados no CRM contratual; vendas fechadas devem ser registradas com valor bruto, data e forma de pagamento em até dois dias úteis; cobranças recorrentes só entram no período efetivamente emitido e não se devem somar ciclos futuros; vendas integralmente canceladas com devolução não entram. A venda já aprovada não pode contar duas vezes por aparecer em InvoiceIssued e Purchase. Não presumir que toda venda tenha vindo da GrowX. CRM externo é contratual: a carteira interna não o substitui.

A migração captura eventos futuros; backfill de períodos passados precisa de aprovação separada para definir o período contratual. Cancelamentos e reembolsos exigem conciliação com comprovantes; mudança de status não prova estorno integral.

## Contrato JSON genérico entregue ao CRM
A entrega POST contém: schema_version, idempotency_key, crm_record_key, type, occurred_at, source_reference, organization_id, attribution, contact e financial. O campo financial.confirmed_gross_cents somente é preenchido quando a fatura está paid; InvoiceIssued serve apenas para controle operacional, não é contabilizado automaticamente como faturamento contratual.

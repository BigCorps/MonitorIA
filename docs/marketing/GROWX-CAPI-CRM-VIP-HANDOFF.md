# MonitorIA — GrowX, Meta CAPI e CRM: entrega técnica pendente de ativação
Data: 23/10/2026 | Origem: feature/growx-capi-crm-vip-20261023 | Destino: main (publicação autorizada)

## Estados e limites
- **Produção:** as quatro migrações GrowX foram aplicadas e verificadas em 23/10/2026. Publicação do código na `main` foi autorizada.
- **Pré-qualificação:** lead somente após insert confirmado; submission_id é idempotente, com cookie HttpOnly para continuidade da jornada. Preview não grava.
- **VIP:** novos interesses reseller e white_label preservam project_kind=other para compatibilidade dos Projetos. Ambos avaliados caso a caso, sem mínimos de câmeras/preços/comissões prometidos. Preview sem persistência/e-mails.
- **Eventos comerciais internos:** triggers geram Lead, CompleteRegistration, StartTrial, InvoiceIssued, Purchase e InvoiceCancelled, com IDs estáveis, a partir da gravação dos estados; eventos já existentes antes da migração não são reconstruídos automaticamente.
- **Pixel:** eventos browser recebem eventID que coincide com os IDs de evento de banco. A apresentação atual de Purchase no browser ainda precisa de validação; a captura confiável é a confirmação de fatura paga no banco.
- **CAPI:** só processa eventos com consentimento de medição, lead de qualificação com identificadores elegíveis (o e-mail do lead não é verificado nessa etapa; para eventos posteriores, o vínculo com a organização exige e-mail autenticado e verificado) e credenciais ativas. A Meta deduplica o par Pixel/CAPI pelo nome do evento e event_id.
- **CRM:** growx_crm sempre nasce em status disabled. Não há integração externa, gatilho de envio ou acesso do fornecedor habilitado. A outbox mantém idempotência, erros e IDs externos.
- **Segurança:** tabelas comerciais RLS sem políticas públicas; acesso apenas por service_role; tokens apenas no servidor. Nada de dados pessoais nos logs do worker.

## Variáveis no servidor (ativar somente após aprovação de credenciais da GrowX)
- `MONITORIA_META_CAPI_ENABLED=true` habilita o envio. Default ausente/desativado.
- `META_CAPI_ACCESS_TOKEN` token privado com escopo mínimo e acesso à fonte de dados.
- `META_CAPI_PIXEL_ID` Pixel ID aprovado pela GrowX, **igual** ao do `NEXT_PUBLIC_META_PIXEL_ID`; hoje existe fallback no código browser e é necessário validar o Pixel efetivamente usado.
- `META_CAPI_GRAPH_VERSION` versão Graph ativa, verificar na documentação da Meta antes de habilitar (padrão técnico v25.0).
- `META_CAPI_TEST_EVENT_CODE` apenas durante teste com eventos de teste, remover depois.
- `CRON_SECRET` chave privada para executar `POST /api/internal/marketing/deliver` por rotina externa autenticada.
- **Não há cron configurado:** o worker só envia quando chamado por infraestrutura autorizada, e sempre após ativação explícita.
- **Nunca** gravar chave de CRM em `NEXT_PUBLIC_`.

## Critérios de aceite
1. Revisar contrato GrowX v4.1, especialmente cláusulas 3.3.1–3.3.8 e definição de campanha/ICP aprovados pela GrowX. A qualificação comercial **não** é igual a qualquer Lead bruto.
2. Simular inserção do lead, cadastro, trial e fatura em banco isolado de produção; verificar 1 evento por chave e 1 item por destino.
3. Confirmar no Events Manager da Meta que Pixel e CAPI recebem o MESMO Pixel ID; checar `event_id` igual e deduplicação real por evento; não afirmar integração concluída antes da confirmação externa.
4. Confirmar consentimento explícito, retirada de consentimento, fbp/fbc e nenhum payload sem consentimento.
5. Confirmar webhook/invoice paid real para Pix e cartão, sem Purchase por visualização ou por invoice apenas aberta.
6. Inspecionar lista de 4 leads VIP existentes; não alterar os leads/pedidos já registrados.
7. Testar formulário VIP com revenda, white_label e projeto 10+ câmeras, mobile e sem e-mails/DB no Preview.
8. Migrações e publicação na `main` autorizadas pelo proprietário em 23/10/2026. Não habilitar integrações externas sem credenciais e mapeamento do fornecedor.

## CRM a ser confirmado pela GrowX
Pedir plataforma e endpoint, autenticação, eventos e campos, política de retentativa, como vincular criação/atualização e critérios escritos de qualificação. Depois criar adaptador que leia os eventos na outbox em status disabled, mapeie cada entidade com `marketing_crm_external_ids`, reclassifique pendências aprovadas e envie somente a dados/endpoint confirmados, garantindo entrega comercial em até dois dias úteis.

## Relatórios de desempenho versus contrato
- **Campanhas (marketing):** origem, consentimento, lead, grade e etapa do funil, aquisição atribuída, CAC, conversões e receita atribuída. O custo de mídia e dados de campanhas vêm da GrowX/Meta — não existem no banco MonitorIA.
- **Contrato (financeiro):** apuração por venda fechada com contrato assinado ou pagamento aprovado, cobranças recorrentes emitidas no período, taxas de implantação, valor **bruto**. Não incluir mensalidades futuras não emitidas; excluir venda totalmente devolvida; não descontar inadimplência de cobrança emitida. Não confundir `Purchase` da Meta com faturamento contratual.
- **Cuidado contábil:** `InvoiceIssued` e `Purchase` da mesma fatura são eventos de etapas, NÃO duas receitas distintas. Faturas, pagamentos, propostas e contratos exigem vinculação/conciliacão antes do relatório de R$100 mil. Devoluções totais não são comprovadas apenas pela transição `cancelled`.
- Filtro de elegibilidade: vendas do produto/oferta previstos no PROJETO GrowX, no período contratual. Sem estes critérios registrados no CRM, o relatório é **preliminar e não contratual definitivo**.

## Consulta operacional (somente após migração)
```sql
select destination,status,count(*) total
from public.marketing_delivery_outbox group by destination,status;
-- Eventos conciliáveis sem dupla contagem de faturamento:
select event_name,count(*) total
from public.marketing_commercial_events group by event_name order by event_name;
-- O cálculo contratual deve conciliar billing_invoices/vip_contracts e estornos;
-- jamais somar diretamente InvoiceIssued + Purchase.
```

## Atribuição de projetos VIP
A migração `20261023161538_growx_vip_project_links.sql` usa a referência `vip_lead_requests.project_id` junto a `vip_projects.organization_id` para criar vínculo forte com a organização ao efetivar a associação. Nenhuma correspondência por e-mail ou câmera mínima é utilizada para inferir esse vínculo.

## Histórico de migrações aplicado ao Supabase em produção (23/10/2026)
- `20261023161529_growx_commercial_attribution.sql`
- `20261023161532_growx_verified_attribution.sql`
- `20261023161535_growx_crm_external_ids.sql`
- `20261023161538_growx_vip_project_links.sql`

Os nomes acima coincidem com `supabase_migrations.schema_migrations`. Teste de inserção na outbox `growx_crm` desativada e de bloqueio de envio à Meta sem consentimento foi executado com rollback, sem criar registros permanentes.

## Preparação de conexão com o CRM
A implementação deixa persistidos eventos, referências de lead/organização/fatura, IDs externos, consentimento, estados `disabled` e `pending`, tentativas e chaves idempotentes. **Não há adaptador HTTP do CRM ou envio para a GrowX** sem identificação oficial da plataforma, endpoint, autenticação e regras de campos. O encaixe definitivo deverá implementar o transporte e reconciliar os critérios contratuais informados; não ativar a fila retroativamente sem escopo de dados aprovado.

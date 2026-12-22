# Onii — importação tolerante e conferência diária
O adaptador diário usa as colunas fiscais homologadas por nome, não a posição
ou a igualdade de todas as colunas. Mudanças inofensivas (ordem, cabeçalhos
opcionais, espaços, caixa, zeros decimais finais) não impedem a importação.
Colunas necessárias ausentes/ambíguas, loja/data incorretas, valores ou
descontos não conciliados e conflitos de fatos já recebidos continuam exigindo
conferência. Não se inventam descontos, horários ou quantidades.
Somente o status literal `Sucesso` com os valores conciliados gera recibo.
Novo status permanece como fato não confirmado; uma modalidade de pagamento
nova numa venda confirmada é apresentada como desconhecida e preservada no fato.
O RPC conserva a identidade, atomicidade, autorização e idempotência.

## Operação interna
O log agregado `onii_daily_import_variations` informa data e contagens de
situações/modalidades desconhecidas e alteração de layout; não contém linhas,
nomes, e-mails, telefones, identificadores de venda ou dados de pagamento.
A consulta restrita, somente leitura, abaixo identifica as categorias reportadas
em fatos Onii para conferência interna, sem expor consumidores:
```sql
select local_date, fact->>'status' as status_reportado,
       fact->>'reportedPaymentMethod' as modalidade_reportada, count(*)
from public.onii_daily_facts
where local_date >= (now() at time zone 'America/Sao_Paulo')::date - 7
  and ((fact->>'status') not in ('Sucesso','Cancelada','Recusada','Pendente','expired')
    or coalesce(fact->>'reportedPaymentMethod','') not in ('','pix','debit','credit','voucher')
    or fact->>'paymentMethod' = 'unknown')
group by 1,2,3 order by 1 desc,4 desc;
```
Não presumir que um novo status representa uma venda paga. Analisar a semântica
com a fonte antes de homologar novos estados; reenvio com revisão de status de
um fato já gravado continua em conflito até revisão fiscal autorizada.

# Homologação do Pix do MonitorIA Protect

A Central usa o intermediador Banco Inter existente. A emissão cria um único registro por pedido. Estabelecimentos do mesmo pedido podem ter planos diferentes. Se houver outro Pix em aberto para um dos locais, a Central pede para conferir o pedido anterior.

O vencimento exibido informa até quando o código fica disponível. A emissão de outro Pix para os mesmos locais depende da confirmação do pagamento ou de o banco encerrar a cobrança sem pagamento. Uma emissão sem resposta conclusiva fica em conferência e exige verificação no banco. O sistema não repete a emissão.

## Configuração de homologação

- Aplique a migração de conciliação e atualize a Edge Function `monitoria-protect-pix` no ambiente de teste.
- Configure `MONITORIA_PROTECT_PIX_PREVIEW_ORG` com a mesma organização autorizada na Vercel e nas Edge Functions. Na Vercel habilite `MONITORIA_PROTECT_COMMERCIAL_PREVIEW` e `MONITORIA_PROTECT_PIX_PREVIEW` para o Preview. Na função use `MONITORIA_PROTECT_PIX_ENABLED` e as credenciais já cadastradas do Banco Inter.
- Para checagem automática, habilite `MONITORIA_PROTECT_PIX_RECONCILIATION_PREVIEW` na Vercel e `MONITORIA_PROTECT_PIX_RECONCILIATION_ENABLED` na função. O agendador autorizado precisa chamar `/api/cron/billing` no endereço do Preview com a autorização existente do cron. O agendamento padrão da Vercel chama produção.
- Cada ciclo consulta até cinco cobranças. A consulta automática cobre até três dias depois da expiração exibida. A Central permite uma consulta manual após esse período. O valor, o identificador da cobrança e a transferência precisam corresponder ao pedido. A baixa do Pix e a atualização dos estabelecimentos ocorrem na mesma transação.

## Conferência operacional

Pedidos em conferência permanecem bloqueados para emissão sobreposta. Verifique a cobrança no Banco Inter antes de qualquer alteração operacional. Emissões sem identificador bancário não são reenviadas, pois a solicitação original pode ter chegado ao banco. Nenhum comprovante anexado pelo cliente é usado como confirmação automática.

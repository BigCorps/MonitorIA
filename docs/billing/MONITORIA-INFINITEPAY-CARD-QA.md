# MonitorIA — cartão de crédito InfinitePay ($bigcorps)

Implementação em branch de feature, sem alterar produção.

## Produto

- Cartão de crédito via checkout.bigcorps.com.br/redirect.html (repositório BigCorps/infinitepay), usando o handle bigcorps e sem API Key.
- Contratação inicial de câmeras, faturas mensais Standard e fechamento VIP mensal/anual.
- Sem recorrência automática, sem tabela de taxas adicionais e sem repasse de taxas da ConviteIA.
- Pix via Banco Inter permanece intacto. O cliente paga a fatura por um único método.
- Checkout precisa conferir o valor salvo na billing_invoices; nunca usar valores do frontend.

## Implantação (ordem obrigatória)

1. Validar branch contra main atual e executar testes de compilação e regressão.
2. Aplicar, em ordem, as migrações 20261020150000, 20261020150100 e 20261020150200.
3. Confirmar no banco que todos os objetos existem: billing_card_payments, billing_payment_events.card_payment_id,
   vip_contracts.card_payment_id e as funções de confirmação e ativação VIP atualizada.
4. Configurar em ambiente apropriado MONITORIA_CARD_PAYMENTS_ENABLED=true; sem a flag o checkout fica desligado.
5. Publicar a permissão de retorno da MonitorIA no repositório BigCorps/infinitepay ANTES de habilitar o cartão.
6. O checkout hospedado devolve transaction_nsu/order_nsu/slug pelo redirect; validar o retorno monitoria.cam.
   O fluxo usa payment_check no backend com handle=bigcorps. Não há API Key nem garantia de webhook no checkout hospedado.
7. Fazer uma operação real de baixo valor autorizada, conferindo saldo InfinitePay, transação,
   fatura, ativação de acesso e conciliação. Não realizar compras reais automaticamente.
8. Obter autorização separada antes de merge/deploy em main.

## Checklist de QA obrigatório

- [ ] Standard: primeira fatura, desconto e 1 câmera; conferir valor exato.
- [ ] Standard: renovação de ciclo posterior; licença estendida uma só vez.
- [ ] Standard: troca de planos e fatura ajustada, sem duplicar assinatura.
- [ ] VIP: fechamento mensal e cartão aprovado, gatilho Gate 5 libera o ambiente.
- [ ] VIP: fechamento anual; a vigência corresponde ao contrato original.
- [ ] Card: aprovação, recusa, abandono, múltiplas abas, retorno sem parâmetros e erro da InfinitePay.
- [ ] Card: redirect e polling repetidos não geram ativação dupla; sem depender de webhook hospedado.
- [ ] Proibir iniciar cartão enquanto Pix válido; proibir gerar Pix após checkout cartão válido.
- [ ] Conciliação: divergência de valor ou método exige revisão, nunca libera acesso.
- [ ] Pix existente e contrato VIP com payment_id legados continuam funcionando.
- [ ] Validar URLs e cookies de sessão nos domínios Standard e VIP.
- [ ] Estorno: procedimento de auditoria/manual review testado antes de produção.
- [ ] Simular falha Banco Inter sem impedir reconciliação de cartão.

## Escopo não incluído nesta entrega

- Armazenar dados de cartão, tokenização ou cobrança automática; a InfinitePay faz captura.
- Repassar taxas ou criar parcelamento próprio da ConviteIA.
- Criar novas faturas de renovação VIP: o código atual do VIP documenta datas contratuais,
  mas a criação automática de faturas VIP futuras deve ser examinada separadamente.
- Pacotes avulsos de créditos de assistente IA via cartão (não são planos de câmera/VIP).
- Cancelamento financeiro ou devolução na InfinitePay: depende de validação externa e conciliação.

## Referências de origem

- minhAi/lib/conviteria/cartao-infinitepay.ts
- minhAi/supabase/functions/funcionaria-storefront-payments-v2/index.ts
- MonitorIA/supabase/functions/monitoria-check-pix/index.ts
- https://ajuda.infinitepay.io/pt-BR/articles/10766888-como-usar-o-checkout-integrado-da-infinitepay

## Dependência entre repositórios

A branch BigCorps/infinitepay/feature/monitoria-card-redirect-20261020 adiciona app=monitoria ao allowlist seguro de retorno. A página de checkout é da BigCorps, mas os dados financeiros continuam validados server-to-server pela InfinitePay. Não é necessário criar API Key. Não presumir vencimento real do link hospedado; uma tentativa pendente não deve ser expirada e substituída automaticamente.

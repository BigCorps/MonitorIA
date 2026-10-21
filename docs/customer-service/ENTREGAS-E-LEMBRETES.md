# Entregas e lembretes do MonitorIA

Base: MonitorIA main `66377abeb29b12e75a71a16bbe06647e9ca0079f`; minhAi main `20603a1e3cfde0e34704dd63cf65644c55ff1570`.
Branch: `feature/monitoria-customer-deliveries`. Implementação integrada sobre a main atual, preservando Pesquisa IA e distribuição de instaladores.

## Entregas

- `/dashboard/entregas`: preferências individuais, kit LGPD editável, instalação, check-up, resumo da semana e histórico. Owner/admin, sessão válida e política MFA. Ativação só fica pronta com imagens recebidas e kit preenchido.
- `/dashboard/admin/customers/entregas`: operadores internos acompanham últimas 100 entregas/mensagens e concluem instalação assistida mediante confirmação. Solicitar acompanhamento registra pendência e oferece WhatsApp humano; não agenda reunião nem envia mensagem automaticamente ao atendente.
- Check-up preserva uma fotografia automática; diagnóstico antigo é marcado sem verificação recente. Conexão não equivale a monitoramento. Funcionamento mostra a situação atual.
- Kit: comunicado, sinalização e proposta de assembleia com responsável, finalidade, áreas, acesso, retenção e contato. Texto editável para baixar; impressão/salvar PDF pelo navegador. Base sujeita a avaliação jurídica, sem certificação de conformidade.
- Primeira semana: sete dias desde primeira sessão live_camera com frames_observed > 0. Contagens dos registros ainda disponíveis, excluindo eventos apagados/expirados e arquivos locais. Sessões não provam continuidade. Não estende teste, não copia imagens nem descrições de pessoas.

## Pagamentos e autorização

D-5/D0 usam a fatura existente e calendário America/Sao_Paulo. Não criam fatura/Pix/cartão/débito. Compras isoladas de créditos são excluídas. Standard/VIP usam os tipos reais dos itens; anual não gera mensalidade artificial. `reminder_due_at` preserva vencimento quando Pix expira; renovação usa início do próximo ciclo. Não inventa data sem fonte.

Materiais e pagamentos têm opt-ins separados; a prova de telefone confirmado é reaproveitada, sem assumir novas finalidades. Sem backfill de opt-ins, consumo de créditos de Avisos/Pesquisa ou chamadas de IA.

## Templates e gateway

Todos APPROVED / UTILITY, pt_BR, consultados na Meta em 21/10/2026:

| Nome | ID Meta |
|---|---|
| monitoria_entregas_ativacao_v1 | 2109055046373611 |
| monitoria_resumo_primeira_semana_v1 | 1121451367275791 |
| monitoria_pagamento_5_dias_v1 | 1119196767518204 |
| monitoria_pagamento_hoje_v1 | 1880336933131053 |

Remetente exclusivo MonitorIA, phone ID 1343347005539299, WABA 2033238560711038. Sem fallback para outros produtos. Conteúdo/categoria/botão conferidos na Meta antes de enviar fora da janela; inbound real do mesmo remetente/destinatário permite texto direto dentro de 24h. Template de saída e clique em URL não abrem janela.

Gateway separado: POST `/api/internal/monitoria-customer-service` na minhAi. Corpo só versão/id/org, HMAC de finalidade própria com cinco minutos. Destinatário, fatura e parâmetros são resolvidos no banco MonitorIA usando credenciais servidor-servidor existentes; não copia token Meta para MonitorIA.

RPC `customer_service_take` revalida membership, consentimento, geração, pagamento, valor, data, cancelamento e relatório, registrando tentativa atômica antes da Meta. Dedup por fatura/etapa/usuário ou relatório/etapa/usuário. Mudança de preferência só recupera cancelamentos por preferência nunca tentados. Sending/unknown/accepted/rejected nunca são reenviados; timeout/ACK malformado fica unknown; falha de persistência fica sending para conferência.

Histórico registra ACK/ID de provedor. Aceito não significa entregue/lido. Webhooks de entrega/leitura desses novos registros não integram esta etapa.

## Agendamento e limites

Cron próprio por hora, 10h–18h Brasília, todos os dias, sem alterar conciliação financeira. Até três organizações para relatórios por rodada, com seleção pela última consulta. Até 20 mensagens candidatas e orçamento de 40s antes de encerrar lote. Preflight bloqueado é adiado uma hora, sem repetir POST de provedor. Projetos com mil ou mais câmeras exigem revisão em vez de relatório truncado. Acompanhar backlog antes de campanhas grandes. Relatórios com mais de sete dias não são disparados retroativamente.

## Liberação

Migration aplicada em 21/10/2026, versão 20261021170707. Flags OFF por padrão; ativação e publicação coordenadas autorizadas pelo responsável.

1. Revisar commits; validar tela em staging autorizado, sem previews repetidos.
2. Aplicar migration 20261021170707_customer_service_journey.sql no MonitorIA, conferir catálogo/RLS/grants/advisors.
3. Após autorização para main: banco → minhAi → MonitorIA, flags OFF durante publicação.
4. Na liberação autorizada, `MONITORIA_CUSTOMER_SERVICE_ENABLED=true` em ambos. HMAC e demais credenciais existentes.
5. Usuário de teste confirma telefone em Avisos e autoriza finalidades em Entregas; preencher kit e preparar relatório.
6. Envio controlado, link Standard/VIP, janela direta/template e admin. Testar D-5/D0 com fixture controlada, sem alterar fatura real.
7. Resultado incerto exige conferência na Meta; nunca resetar para pending.

Rollback: flags false; preservar histórico e faturas.

## Verificações

MonitorIA: npm run check; node --import tsx --test test/customer-service-*.test.ts.
minhAi: node --test tests/customer-service-gateway.test.mjs e TypeScript dos novos módulos/rota contra dependências da main. Sem mensagem real, migration em produção, build Vercel ou alteração de instaladores.

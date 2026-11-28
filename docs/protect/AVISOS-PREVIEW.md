# Homologação dos avisos do MonitorIA Protect

A Central usa os cadastros verificados de Avisos da MonitorIA. Cada usuário escolhe os canais por estabelecimento. O Push usa o aplicativo OneSignal já atribuído à organização. O SMS usa o remetente atual da API Brasil. O WhatsApp usa a Cloud API e exige um template específico aprovado. A fila do Protect e os créditos por local são independentes das regras e dos saldos de câmeras.

A franquia de 90 créditos de SMS e WhatsApp reinicia no primeiro dia do mês em São Paulo durante uma assinatura ativa, inclusive anual. O saldo avulso usa preço, quantidade e validade do catálogo existente. A compra por Pix pertence apenas ao estabelecimento escolhido. Uma confirmação repetida do banco não cria outro pacote. Testes não debitam créditos. O limite de teste é de um por canal pago a cada 24 horas por organização ou telefone verificado. O Push de teste tem intervalo de cinco minutos por usuário e organização.

## Ativação controlada

- Aplique a migração e atualize a Edge Function de Pix no ambiente de homologação antes de habilitar as telas que dependem delas. Para emissão de Pix de créditos, configure a mesma organização de teste na Edge Function e no Preview.
- Vincule `MONITORIA_PROTECT_ALERTS_PREVIEW_ORG` ao UUID da organização autorizada e habilite `MONITORIA_PROTECT_ALERTS_PREVIEW` apenas no Preview. Mantenha os gates existentes de instalação e checkout. O worker confina as consultas, reservas e entregas a essa organização.
- O Push usa `MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED` e a chave REST existente da edição da organização. Configure `MONITORIA_PROTECT_ALERTS_PREVIEW_URL` com a origem HTTPS exata do Preview autorizado para os links dos acontecimentos. Os canais pagos também dependem de `MONITORIA_PROTECT_PAID_PREVIEW_APPROVED` e das credenciais do remetente autorizado.
- O WhatsApp exige aprovação da Meta para `monitoria_protect_aviso_v1` em português do Brasil, com dois parâmetros no corpo. Proposta para homologação: “Você ativou os avisos da MonitorIA para {{1}}. Acontecimento: {{2}}. Consulte o histórico na Central Protect.” Vincule o ID do número e a credencial da Cloud API existentes e ative `MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED` depois da aprovação.
- O worker usa a rota cron já existente `/api/cron/avisos`, com seu segredo atual via cabeçalho Authorization. O agendamento padrão da Vercel roda em produção. Para homologação, o agendador já autorizado precisa chamar explicitamente a URL do Preview, ou o operador autorizado pode executar uma drenagem controlada. Transparência sobre o resultado é dada pela Central em **Envios recentes**.

## Conciliação

Dê baixa apenas com evidência do provedor. Uma resposta de transporte inconclusiva mantém o crédito reservado e não dispara outro envio. A operação autorizada pode usar `protect_settle_notification` com a referência da evidência verificada para confirmar ou liberar a reserva. Apenas o papel de serviço executa essa função. Para aceitação é obrigatório registrar o recibo do provedor.

## Saúde da instalação e relatórios

O mesmo cron de avisos verifica os estabelecimentos autorizados e registra um incidente geral após 90 segundos sem comunicação. Uma falha de rede confirmada pelo Windows também abre um incidente. Novos avisos individuais ficam suspensos durante a interrupção, e dois retornos consecutivos de comunicação com rede confirmada encerram o incidente. A normalização avisa apenas destinatários que tiveram um envio de interrupção aceito, em andamento ou sem confirmação conclusiva. Vencimento, desvinculação e pausa de todos os equipamentos encerram o incidente sem aviso de retorno.

O relatório diário usa o fuso do estabelecimento. O tempo de ausência exclui os períodos de interrupção do monitoramento. A presença de comunicação registrada no dia é uma indicação de contato, sem comprovação de cobertura contínua. As preferências ficam na aba **Relatórios** da MonitorIA.

A geração em Preview usa `/api/cron/daily-reports` com a autorização atual do cron, `MONITORIA_DAILY_REPORTS_ENABLED` e os gates do Protect. A homologação de Push exige a conta e a organização designadas em `MONITORIA_DAILY_REPORT_TEST_USER_ID` e `MONITORIA_DAILY_REPORT_TEST_ORGANIZATION_ID`. A conta deve salvar explicitamente a preferência de recebimento. Os relatórios do Protect em Preview usam a mesma infraestrutura com uma fila separada dos relatórios de câmeras.

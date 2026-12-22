# Candidato nativo 5C.2

Base 4fb00d12. Integra o contrato Syndata v2 de fd2fc005a23112913d098dbf1f37d1c9e08a4ec3 no worker com cache da main. Solicita x-monitoria-mp4-sampling por pedido. Somente Windows solicita recibos locais. O cache associa também o resumo da identidade local sem persistir o número fiscal em claro. Worker Linux e servidor Windows delegam somente com resposta compatível de #418. Um pedido sem sinal conserva o envio. MP4 e miniatura continuam obrigatórios, ACK com visualSubmitted falso para amostragem delegada, sem duplicar o envio ao perder a confirmação.

Verificação isolada com Node 24 e dependências externas simuladas. Contrato de recibo, delegação nos dois fluxos e ACK perdido. Sem instalação. Antes da distribuição 5G verificar origem dos binários, permissões, cache, assinatura, upgrade, telemetria de captura, análise real e fila. O rollback do backend retira a indicação. Não remover slots de atividade da Ideal Life.

# GrowX | Funil de pré-qualificação MonitorIA
- Rota de anúncios: /compatibilidade, não indexável, sem alterar cadastro e teste.
- 7 perguntas, contato ao final, classificação quente/VIP/morno/revisão.
- DVR/NVR ou Wi-Fi não são garantia técnica; PC e vídeo local devem ser verificados.
- A prévia da Vercel simula envio sem gravar dados no Supabase, nem notificar comercial ou acionar pixel Lead.
- Para produção: migration, revisão e autorização explícita; flag MONITORIA_LEAD_QUALIFICATION_ENABLED=true. Reutiliza RESEND_API_KEY e RESEND_FROM do VIP; o destinatário é o primeiro operador ativo de sales_operators (mesma consulta do VIP). Não exige MONITORIA_QUALIFICATION_ALERT_EMAIL.
- Todos os leads novos geram alerta ao vendedor atribuído e confirmação ao interessado, sem notificações duplicadas para o mesmo submission_id. Assunto com prioridade QUENTE STANDARD, QUENTE VIP, MORNO ou REVISÃO TÉCNICA.
- A confirmação de entrega do e-mail depende de verificação no Resend após publicação autorizada; falha de e-mail não desfaz lead salvo.
- Não aplicar migration nem fazer merge na main sem permissão separada.
- Não prometer contato em até cinco minutos até haver SLA operacional verificável.

## Revisão comercial aprovada
- URL oficial /teste e legado /compatibilidade redirecionado 308 preservando UTMs.
- VIP comercial indexável apenas em produção; dashboards e onboarding continuam noindex.
- Linguagem de marketing somente Windows e Linux. Termos técnicos ficam na área de instalação/dashboard.
- Política de privacidade corrige referência equivocada a leitura de placas.
- Fatura exemplo 4 câmeras: subtotal R$ 309,60, desconto R$ 4,00, total R$ 305,60.
- Valores da Esteira GrowX por 4/8/16 câmeras: Econômico R$ 155,60 / R$ 299,24 / R$ 570,52; Equilibrado R$ 311,60 / R$ 599,24 / R$ 1.142,52; Detalhado R$ 584,60 / R$ 1.124,24 / R$ 2.143,52.
- Aplicar migração e configurar flag de captura comercial antes de anunciar.

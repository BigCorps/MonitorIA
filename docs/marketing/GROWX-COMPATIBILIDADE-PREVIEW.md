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

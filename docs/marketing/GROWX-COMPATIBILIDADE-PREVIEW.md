# GrowX | Funil de pré-qualificação MonitorIA
- Rota de anúncios: /compatibilidade, não indexável, sem alterar cadastro e teste.
- 7 perguntas, contato ao final, classificação quente/VIP/morno/revisão.
- DVR/NVR ou Wi-Fi não são garantia técnica; PC e vídeo local devem ser verificados.
- A prévia da Vercel simula envio sem gravar dados no Supabase, nem notificar comercial ou acionar pixel Lead.
- Para produção: migration, revisão e autorização explícita; flag MONITORIA_LEAD_QUALIFICATION_ENABLED=true; configurar e-mail comercial do Resend.
- Não aplicar migration nem fazer merge na main sem permissão separada.
- Não prometer contato em até cinco minutos até haver SLA operacional verificável.

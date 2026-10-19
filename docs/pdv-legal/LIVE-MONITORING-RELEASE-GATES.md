# MonitorIA — Conferência PDV opcional no Monitoramento

## Contrato do produto
- Clientes sem integração habilitada mantêm **exatamente** a timeline padrão e a atualização de 60s; não recebem vendas, barras ou menus adicionais.
- Credenciais salvas sem câmera apta não iniciam importação. Cada câmera pode atender somente um terminal, com vínculo exclusivo validado também por índice de banco.
- Câmera deve estar online, pareada, autorização operacional ativa, entitlement de monitoramento vigente, heartbeat de até 3 minutos e vínculo aprovado na própria organização.
- Primeira consulta começa na **ativação real da câmera**, não no cadastro do token, consultando após 1 minuto e repetindo os últimos 5 minutos para capturar cupons ainda em publicação. Janelas pequenas e checkpoint atômico impedem repetir grandes históricos.
- Um cupom que aparece primeiro é mostrado como **Venda registrada · Aguardando conferência das imagens**. Um acontecimento existente pode receber o cupom se houver correspondência **única** em ambos os sentidos e os relógios estiverem calibrados.
- Se existir mais de uma venda/acontecimento possível, horários ruins ou terminal duplicado, manter a venda separada; jamais inventar vínculo nem afirmar fraude.
- Detalhes do acontecimento podem mostrar unidades, cancelamentos e códigos de produtos mínimos, sem CPF, cartão, nome do comprador, segredos, conteúdo fiscal ou campos originais do fornecedor.
- **Ainda não existe contador visual por pixels homologado.** A ligação por horário é somente contextual; não emitir avisos de divergência ou afirmar comparação visual concluída.

## Implementação na PR #76
- \`src/pdv-legal/monitoring-visibility.ts\`: separa ausência de integração, integração configurada e câmera apta.
- \`src/pdv-legal/monitoring-sales.ts\`: consultas por organização/câmera/filial/terminal com limite, privilégios restritos ao servidor, respeitando a câmera viva.
- \`src/pdv-legal/monitoring-match.ts\`: associação conservadora 1:1 de vendas e acontecimentos por horário, apenas após calibração.
- \`src/pdv-legal/event-detail.ts\`: detalhes minimizados de vendas ligadas pelo horário, apenas quando a timeline completa da janela não for ambígua.
- \`src/pdv-legal/provider-time.ts\`: horários locais do PDV são convertidos para UTC usando fuso explícito, rejeitando transições de DST ambíguas e datas falsas.
- \`src/pdv-legal/live-sync.ts\`: batch inteiro autenticado via TabletCloud, lease renovado, quota **uma vez por HTTP** e armazenamento mínimo. Sem consultas em gates OFF.
- \`src/pdv-legal/live-window.ts\`: janelas iniciais somente após câmera online, com lag de 180s e sobreposição curta.
- \`src/pdv-legal/live-worker.ts\` + \`/api/cron/pdv-monitoring\`: executor exclusivamente servidor e agendador autorizado por CRON_SECRET. Gate desativado por padrão.
- Nova migration \`20261019190000_pdv_legal_live_camera_gate_off.sql\`, **não aplicada**: carimbo de ativação, RPC com verificação do estado da câmera e índice exclusivo terminal/câmera.
- \`vercel.json\`: gatilho a cada minuto, porém sem chamada alguma ao banco/PDV quando os gates estão OFF.
- \`app/dashboard/events\`, \`[eventId]\` e \`integrations\`: texto não técnico, vendas/contexto no monitoramento existente, sem novos menus.

## Gates obrigatórios antes de produção
1. **Aprovação expressa para merge** da PR #76 em \`main\` depois de CI/Preview/QA autenticado.
2. **Aprovação separada para executar a migration** nova em Supabase e confirmar rollback. Migrations já existentes não podem ser reescritas.
3. Garantir que \`CRON_SECRET\` esteja corretamente definido no projeto Vercel; ativação ainda OFF.
4. Validar a câmera e a zona do balcão no local, 1 câmera para cada terminal, permissões Intensive e dias de teste. Confirmar relógios **câmera × terminal × provedor** antes de setar CLOCK_CALIBRATED.
5. Após confirmar autorização formal e escopo do PDV, liberar SOMENTE a organização e filial piloto com:
   - \`PDV_LEGAL_PILOT_ORGANIZATION_ID\` e \`PDV_LEGAL_PILOT_BRANCH_CODE=37766\`;
   - \`PDV_LEGAL_VERIFIED_TERMINALS_JSON\` com somente os MACs autorizados;
   - \`PDV_LEGAL_API_PROVIDER=tabletcloud\`, \`PDV_LEGAL_VERIFIED_TIME_ZONE\`,
     \`PDV_LEGAL_CREDENTIALS_KEY_B64\`, \`PDV_LEGAL_INTEGRATION_USERNAME\` e
     \`PDV_LEGAL_INTEGRATION_PASSWORD\` exclusivamente no servidor;
   - \`PDV_LEGAL_PILOT_CONFIG_ENABLED=true\`,
     \`PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED=true\`,
     \`PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED=true\`,
     \`PDV_LEGAL_CLOCK_CALIBRATED=true\` **somente após validação de campo**;
   - \`PDV_LEGAL_MONITORING_ENABLED=true\`,
     \`PDV_LEGAL_SYNC_ENABLED=true\`, \`PDV_LEGAL_CRON_ENABLED=true\` apenas no gate final.
6. Ativar orçamento somente no piloto e medir uso. Configurar câmeras em Integrações/Câmeras; não habilitar Avisos de divergência.
7. QA com venda real, cancelamento, evento chegando antes e depois, duas vendas próximas, erro de conexão, câmera desconectada, troca de organização, múltiplas filiais, período de teste expirado, horários divergentes e custo da quota.
8. Só após QA cliente final, considerar habilitar evidências visuais/confronto de itens em fase específica. Não prometer detecção de furto automática.

## Rollback
Desligar \`PDV_LEGAL_CRON_ENABLED\`, \`PDV_LEGAL_SYNC_ENABLED\` e \`PDV_LEGAL_MONITORING_ENABLED\`. Não apagar cupons ou evidências existentes; investigar causa antes de retomar. Usuários sem integração permanecem na experiência padrão.

## Limitações conhecidas
- Não houve QA autenticado com câmera física após esses commits, nem calibração de relógios real.
- Associação cronológica não representa prova visual; motor de contagem de produtos permanece experimental.
- No período em que câmera fica offline, a fila só executa com câmera online, mas a política para lacunas de monitoramento deve ser validada antes de qualquer afirmação de cobertura ininterrupta.

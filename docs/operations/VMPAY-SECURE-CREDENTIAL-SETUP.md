# VMpay — cadastro seguro e preparação da integração

## Disponibilidade

O cadastro protegido fica em `/dashboard/integrations` e é independente de instalação de câmeras, trial e cobrança. Proprietários/administradores de uma única organização explicitamente autorizada podem cadastrar, substituir ou remover sua própria chave. O dashboard usa o estado **Chave cadastrada · Aguardando validação**, nunca "Conectado" antes da homologação.

## Procedimento reutilizável

1. Confirmar a organização, o proprietário, o CNPJ e a autorização formal do operador VMpay. Usar o guia oficial indicado em `/ajuda/gerar-chave-api-vmpay`. Não pedir a chave por WhatsApp, e-mail, captura de tela, ticket ou chat.
2. Aplicar a migration de preparação de credenciais e confirmar RLS, ausência de grants para anon/authenticated e execução da função somente pelo service_role.
3. Configurar uma vez `MONITORIA_VMPAY_CREDENTIALS_KEY_B64` (32 bytes CSPRNG, base64 canônico) exclusivamente em Production como segredo Vercel, antes do deploy coordenado. Não sobrescrever o segredo ou repassá-lo a outros provedores. A rotação posterior exige plano de recifragem; sem a chave original não é possível recuperar os valores. Não armazenar chaves de clientes em env vars.
4. Após autorização do responsável e identificação única da organização, cadastrar **somente** sua linha em `vmpay_credential_setup` com `credential_intake_enabled=true`, sem ciphertext e sem ativar módulo fiscal. Não sobrescrever credencial existente. Não copiar ID de outro cliente. A opção pode ser revogada por organização. Não alterar plano, autorização comercial nem concessionar trial neste procedimento.
5. Solicitar que o próprio cliente entre no painel VMpay com perfil autorizado, gere a chave MonitorIA e a cadastre no formulário do dashboard. O valor é armazenado por AES-256-GCM com contexto de tenant/fornecedor e não retorna ao navegador. A função verifica a autorização e a revisão corrente na gravação. Nunca consultar ou registrar ciphertext ou plaintext em logs, chamados, resultados de ferramentas ou UI; a verificação operacional usa apenas `configured`, `credential_intake_enabled`, `updated_at`. A remoção local não revoga a chave na VMpay.
6. Separadamente, obter o contrato vigente da API com o fornecedor e autorização de leitura; validar autenticação, endpoints exatos, paginação, identificadores de operador/unidades/máquinas/terminais, relógio, venda/itens e cancelamentos. O formulário **não faz chamadas ao fornecedor** e não confere autorização de leitura. Não passar chaves reais a testes, scripts ou documentação.
7. Implementar o adaptador de leitura no núcleo PDV comum após o contrato; delimitar os vínculos físicos por tenant, câmera e zona versionada (não assumir quantidade/identificadores de máquinas pelo número de câmeras). Validar uma venda real por terminal autorizado, vídeo, miniatura, itens, análise, deduplicação, retomada e cancelamentos; conservar as integrações atuais e evitar limitações artificiais de teste. Somente então liberar coleta. Cortesia/assinaturas seguem AGENTS.md 6.1. Não criar outro fluxo de vendas.

## Rollback

Desabilitar `credential_intake_enabled` somente para a organização afetada; o card e a gravação ficam indisponíveis. A desativação do intake não é revogação de API. Ao implantar futuro worker, definir controles independentes de leitura, pausa/revogação e aplicação de escopo. Preservar evidências e demais clientes.

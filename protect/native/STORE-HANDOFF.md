# Protect 1.1.0 — Microsoft Store / Partner Center (rascunho)

Primeira publicação de um aplicativo separado da MonitorIA de câmeras. Não modificar o listing existente. Não enviar antes de G5 aprovado. Campos e nomes podem variar; conferir tela real.

| Etapa | Preenchimento previsto |
|---|---|
| Nome | MonitorIA Protect (reservar nome separado, se disponível) |
| Publisher | BIGCORPS TECNOLOGIA LTA (conferir conta e certificado reais) |
| Disponibilidade | Brasil, pesquisável; demais mercados só por decisão comercial |
| Preço | Assinatura externa; configuração antes de contratar, sem afirmar avaliação paga gratuita na Store |
| Categoria | Empresas/Negócios, subcategoria Segurança ou a mais próxima disponível; confirmar opções reais |
| Pacote | EXE x64, pt-BR, versão 1.1.0 |
| Package URL | PENDENTE: URL HTTPS direta do Vercel Blob versionada e imutável, hash verificado |
| Instalação silenciosa | Previsto Inno: /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-; usar apenas após teste no RC |
| Códigos de retorno | 0 sucesso; demais códigos somente os comprovados pelo instalador e exigidos pelo formulário. Não copiar cegamente os antigos |
| Driver/NT service não Microsoft | Não, somente se QA confirmar ausência na edição Store |
| Informações pessoais | Sim, conta e dados operacionais; política revisada antes de submissão |
| IA generativa | Não para o cliente Protect se não houver recurso generativo integrado; confirmar escopo final e pergunta real |
| Site | https://monitoria.cam/protect |
| Privacidade | https://monitoria.cam/privacidade (revisar para dados de rede, finalidade, retenção e compartilhamento) |
| Suporte | https://monitoria.cam/contato |
| Termos | https://monitoria.cam/termos |
| Exclusão | https://monitoria.cam/excluir-conta |
| Classificação etária | Responder questionário real do Partner Center |
| Notas | Explicar rede autorizada, conta, pareamento, cobrança externa, início manual, consentimento no login, teste e limites; sem alegar QA pendente |

## Texto de listing preliminar

Descrição curta: Acompanhe a presença de maquininhas e outros aparelhos compatíveis na rede local da sua empresa. Receba avisos de ausência e retorno sem precisar de câmeras.

Descrição: A MonitorIA Protect verifica a presença de aparelhos compatíveis na rede autorizada do estabelecimento e registra alterações de comunicação. Instale no computador Windows, vincule sua conta com um código temporário e identifique os aparelhos. Configure os avisos na Central Protect. Notificações Push ilimitadas nos dispositivos compatíveis autorizados e SMS/WhatsApp conforme franquia e configuração. A assinatura por estabelecimento é contratada no site. Não é um rastreador GPS nem prova de furto; confira o equipamento e a rede. O computador precisa estar ligado, conectado e com sessão Windows ativa, sem suspensão. O monitoramento pode continuar com a janela fechada após ser iniciado. A inicialização nos próximos logins depende da escolha do usuário.

Palavras-chave propostas: maquininhas, proteção de aparelhos, monitoramento de rede local, segurança empresarial, avisos, PDV, proteção de loja.

Screenshots planejados: primeira abertura/consentimento, vincular conta, identificação de aparelhos, radar/estado normal, aviso demonstrativo, Central Protect e histórico. Usar apenas dados sintéticos. Ícone quadrado e assets da marca; conferir dimensões atuais no portal. Não usar screenshots da 1.0.4 como evidência da 1.1.0 sem comparação real.

## Evidências a entregar ao operador antes da submissão

- SHA do commit, IDs de runs, Authenticode válido com timestamp e identidade verificada, SHA-256 e tamanho do EXE.
- URL pública Blob + resultado de download anônimo e comparação de hash; sem sobrescrever nenhuma versão.
- Instalação/uninstall silenciosos testados, abertura manual, consentimento, execução após login, teste de usuário não admin.
- Instruções para conta de revisão de duração adequada e estabelecimento sintético, sem dados reais ou credenciais no repositório.
- Listing final campo a campo, notas e screenshots compatíveis; conferir requisitos atuais e página real no momento da submissão.

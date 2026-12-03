# MonitorIA Protect 1.1.0 — plano de migração nativa e Microsoft Store

Estado: Gate 0 iniciado/congelado no código, não é release. Branch `feature/protect-1.1.0-native-store`. Base da main: `5e132070202e7e6554c7b7fa55c2c277d43ebd27`. A 1.0.4 permanece a versão comercial recomendada. Nenhuma alteração em Agent, web, backend, migrations, produção ou distribuição.

## Fontes verificadas

- `protect/pilot/` e respectivos Test-*.ps1 e qa/ (inventário Git em BASELINE-1.0.4.json).
- `src/protect/release.ts` e release pública [1.0.4](https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/protect-windows-1.0.4-homologacao). SHA-256 declarado coincide com digest do asset: `7548cf4c8243a4153925353746eec2d8ed284f14e49ccb2c494d1ec80288fcbe`, 361224 bytes. Não se confunde com revalidação de Authenticode/baixar bytes.
- `docs/MONITORIA-1.0.3-MICROSOFT-STORE-CERTIFICATION.md`, `docs/MONITORIA-1.0.3-MICROSOFT-STORE-LISTING-PT-BR.md`, `docs/releases/MONITORIA-1.0.5-DISTRIBUTION.md`, `docs/operations/GITHUB-ACTIONS-COST-GATES.md`.
- `.github/workflows/sign-protect-104-private.yml`, `.github/workflows/build-agent-v105-store-direct-blob.yml`, `scripts/sign-inno-authenticode.ps1` (referência de assinatura citada pelos workflows, não executar nesta etapa).
- Histórico anterior do Partner Center: recusa relacionada à ausência de um método de abertura acessível e serviço NT não-Microsoft; edição Store foi separada da 24/7. Histórico 1.0.9: divergência de hash de Blob e erro de memória no Inno; não repetir o build se o binário assinado pode ser recuperado.

## Arquitetura alvo

C# WinForms, mantendo o desenho, textos, identidade, radar, bandeja e etapas da versão comercial. Projetos separados em `protect/native/`: Core (estado/inventário/contrato de sync), Windows (rede, DPAPI, persistência), Desktop (interface), Worker (execução por usuário), Tests. Selecionar SDK .NET LTS suportado no Windows alvo e fixar a versão após conferir runners e distribuição; não introduzir download de runtime durante instalação. Inicialmente x64. Não usar PowerShell, VBScript ou Add-Type como dependência de execução do novo aplicativo. Scripts de QA e build são permitidos. Reusar código C# Network.cs/WindowsIdentity.cs quando possível, com revisão de API, compilação no build e testes. Não alterar identidade comercial ou endpoints para acomodar a migração.

Dois pacotes, mesma implementação: site `MonitorIA-Protect-1.1.0-Setup.exe`, Store `MonitorIA-Protect-Store-Setup.exe`. Escolha recomendada: Inno Setup com assinatura de Setup e uninstaller, como no Agent Store. Sem serviço NT próprio, sem driver, sem elevação para a edição Store; conta Windows ativa, sem suspensão, mesma rede autorizada. Instalação silenciosa não abre a interface, não inicia worker, não registra tarefa/Run. Primeira abertura deve ser acessível no Menu Iniciar. Após autorização explícita de inicialização no login (padrão Não), registrar mecanismo por usuário; permitir desativar e remover no uninstall. Monitoramento após fechar janela, enquanto sessão está ativa, deve continuar se iniciado pelo usuário; distinguir início manual de permissão de persistência entre logins. Supervisor por usuário conserva recuperação sem criar persistência não consentida. Não trocar de canal em paralelo: migração/upgrade com exclusão de instância entre 1.0.4 e 1.1.0, preservar escolhas e pedir consentimento se não houver prova da escolha anterior. Não iniciar automaticamente sem autorização. Nenhuma interrupção de proteção silenciosa na migração: informar ao usuário se precisa reativar.

## Contrato de paridade (obrigatório)

| Área | Referência 1.0.4 | Critério |
|---|---|---|
| Estado | State.ps1, Test-State.ps1 | 2 respostas recentes para presença/retorno; 15s verificação, ausência padrão 60s + >=3 falhas consistentes e checagens direcionadas; sem duplicidade. Rede indisponível => unknown, reset de ausência, sem falsos furtos. Preservar configuração por aparelho. |
| Descoberta | Presence.ps1, Network.cs, Test-Presence.ps1 | Adaptador/IP/gateway/MAC autorizados; resposta fresca direcionada, cache e busca de fundo só pistas; troca IP, rede errada, limites e cancelamento, revalidar roteador; não ampliar rede/escopo. |
| Identificação | State.ps1, Inventory.ps1, Test-Batch.ps1, Test-Inventory.ps1 | Identificação guiada e em lote; ambiguidade rejeitada; endereço privado só com confirmação estável no fluxo permitido; manter nomes, operadora, fotos, pausa, remoção. |
| Persistência | Inventory.ps1, State.ps1, Protect.ps1 | Escritas atômicas, locks, estado consistente, fila e histórico. Migração na mesma conta, backup recuperável, sem apagar dados 1.0.4, nenhuma execução concorrente. |
| Pareamento | Commercial.ps1, Test-Commercial.ps1, QA | HTTPS oficial e lista de origem autorizada; identidade de instalação/site fixada; DPAPI CurrentUser; compatibilidade com binding antigo verificada por fixture real, sem imprimir token. Se incompatível, caminho explícito de novo vínculo sem apagar dados na nuvem. |
| Autorização | Commercial.ps1, Protect.ps1 | setup vs monitoring; lease monotônico <=300s; sem monitoramento comercial contínuo sem assinatura; expiração, revogação e recuperação. |
| Sync | Commercial.ps1, Protect.ps1 | sequência durável por instalação, confirmação do servidor, comandos revisionados, eventos ACK por ID, no máximo 100 eventos por lote; captura recente <=15s; fila não perde dados na interrupção; sem envio duplicado. |
| UI | PilotUI.ps1, Prompts.ps1, Open-Pilot.ps1 | Mesmo visual e fluxo; radar, bandeja, estado, ações, histórico, diagnóstico sanitizado, atalho, vinculação e retorno à Central. |
| Execução | Install-Task.ps1, Upgrade-Task.ps1, QA | Bloqueio de tela, fechar/reabrir, recuperação, login/reinício, suspensão, upgrade e uninstall. Sem persistência automática não consentida. |
| Avisos | backend atual | Preservar contrato existente de Push/SMS/WhatsApp e distinção de interrupção geral; sem mudar preços/créditos. |

Testes de paridade devem executar as fixtures legadas e o novo Core com os mesmos inputs, inclusive relógio controlado, e comparar estados/eventos. Não tratar ausência como prova de furto. Nenhuma descoberta ativa fora da rede escolhida pelo usuário.

## Gates e política de build

- G0: manifesto, inventário, matriz, branch e procedimento Store. Status: registrado; não executou binário.
- G1: Core determinístico + testes de paridade das máquinas de estado e inventário; depois portas de rede, sync, DPAPI/lease/fila. Não mudar publicamente a versão.
- G2: UI e worker nativos; captura comparativa de telas e validação do fluxo atual. Consentimento autostart sim/não, revogação e reinicialização; uma única instância autorizada.
- G3: instaladores unsigned + QA Windows limpo com conta não admin. Verificar instalação silenciosa, abertura manual, upgrade 1.0.4, rollback, desinstalação, preservação de dados, 24h de campo (não simular como campo real).
- G4: após revisão/QA e autorização de assinatura, reusar SSL.com eSigner e identidade BigCorps verificada. Assinar PEs próprios, Setup/uninstaller e verificar Authenticode + timestamp. Gerar SHA-256, tamanho e commit congelados. Gates Windows somente manuais, sem build nativo em push/PR, sem recompilar Agent ou Linux. Conferir cotas e recuperar candidato assinado antes de repetir. Não expor segredos.
- G5: somente após autorização de distribuição, hospedar Store em Vercel Blob público com caminho `protect/1.1.0/MonitorIA-Protect-Store-Setup.exe`; não sobrescrever. Conferir download HTTPS anônimo, tamanho e SHA-256 exatos do EXE assinado. Se upload automático indisponível, entregar EXE assinado e instrução manual; não declarar sucesso sem verificação. Site usa distribuição oficial própria, separada do Blob Store. Não usar URLs GitHub para submissão Store.
- G6: Partner Center, conta/estabelecimento de demonstração segregados, listing e screenshots reais sanitizados, formulário passo a passo (ver STORE-HANDOFF.md). Envio humano. Não publicar nem trocar download em produção sem aprovação explícita.
- G7: após homologação e aprovação do responsável, planejar publicação/rollback sem descontinuar clientes 1.0.4. Nenhuma flag/URL/versão promovida nesta branch sem gate.

## Continuidade para Codex

Começar pelo G1 na branch existente. Ler AGENTS.md, a política de custo e este documento; não alterar main. Implementar incrementalmente, começando pela máquina de estado pura e fixtures legadas; comparar casos limite, só depois portar descoberta/inventário e sync. Não alterar APIs comerciais nem efetuar chamadas de produção em testes. Usar mocks locais e testes Windows manuais em marco escolhido. Registrar arquivos, SHA, testes realmente executados, divergências, riscos e gate seguinte. Não gerar instalador assinado nem abrir release/Blob neste gate.

## Implementação G1a

Primeiro núcleo de presença e identificação em `Core/`, com fixtures e runner de paridade em `Tests/` e `Test-CoreParity.ps1`. Consulte [G1A-STATUS.md](G1A-STATUS.md). Compilação e execução pendentes; G1 não concluído.

## Implementação G1b

Inventário local compatível e regras de autorização comercial em C#, com testes sintéticos. Veja [G1B-STATUS.md](G1B-STATUS.md). G1 ainda aberto; compilação, integração e testes Windows pendentes.

## Gate de validação nativa

O comando `powershell -NoProfile -File protect/native/Test-NativeGate.ps1` reúne paridade, testes sintéticos Windows e compilação do worker. Consulte [G1E5-STATUS.md](G1E5-STATUS.md). Execução pendente; não equivale à homologação da instalação ou migração.

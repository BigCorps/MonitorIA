# MonitorIA Agent 1.0.4 — distribuição

## Artefatos aprovados

Promover os bytes da RC1, sem recompilar ou modificar os executáveis.
Run: https://github.com/BigCorps/MonitorIA/actions/runs/39164480037
Commit dos binários: `c19ce2fc5a26aa1f09aa8a1f648b2dfece9ead39`.
Assinatura Ed25519 conferida para os nove arquivos do manifesto.
Fingerprint SPKI ancorado no workflow: `2e0c9b2eb9fce9cdc29e278f7f519d48d517fff7140d80c9a8cb649226574eff`.

| Arquivo | SHA-256 |
| --- | --- |
| MonitorIA-Setup.exe | 8d3819e9280d69c1357ff0dc298ab15b4b44a7cb1c3ff78f66e6540bd1c68b6f |
| MonitorIA-Store-Setup.exe | 3a7d556962f435d71923a1d96d62ed37f1a1def93fc43eeb5bc4c26b96db94b2 |
| monitoria-agent-linux-x64.tar.gz | 8383b321f9562d926f2845a46dc0eba93e7d891f009f54e04985f182e02ab946 |
| monitoria-agent-linux-arm64.tar.gz | a8c23c23b71968ebcadd756784da8d6eb99c1c36f3c3a2169cc235c79f97aa43 |

## Upload pelo responsável

1. GitHub Releases: publicar `agent-v1.0.4` com os quatro arquivos da tabela, sem extrair os `.tar.gz` e sem enviar os ZIPs do Actions. Preservar 1.0.3.
2. Windows 24/7 e Linux usam exclusivamente URLs versionadas `https://github.com/BigCorps/MonitorIA/releases/download/agent-v1.0.4/{arquivo}`. Não usar `latest/download`.
3. Vercel Blob é usado somente para `MonitorIA-Store-Setup.exe`, em pasta exclusiva `agent/1.0.4/`, devido ao requisito do canal Microsoft Store.
4. Conferir todos os hashes antes de ativar o site. A release 1.0.4 foi publicada pelo responsável e os quatro digests conferem com a RC assinada.

## Ativação pelo operador

- Conferir SHA-256 de cada URL pública contra a tabela, além do certificado Authenticode Windows já validado pelo workflow.
- Backend: master `AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED=true` e novo `AGENT_V104_PUBLIC_ENROLLMENT_ENABLED=true` permitem escopo público, mas nunca dispensam grant futuro nem assinatura/nonce.
- Novas instalações recebem grant de 30 minutos somente após consumo bem-sucedido do código de pareamento. Versão informada pelo cliente, isoladamente, não autoriza matrícula.
- Instalações existentes sem chave precisam da ação do proprietário/administrador no card existente do computador; não criar grants em massa. Instalações com chave mantêm PoP mesmo com flags desligadas. Recuperação continua separada e desativada.
- Configurar `AGENT_WINDOWS_DOWNLOAD_URL`, `AGENT_LINUX_X64_DOWNLOAD_URL`, `AGENT_LINUX_ARM64_DOWNLOAD_URL` com as URLs verificadas.
- Só então configurar `AGENT_RECOMMENDED_VERSION=1.0.4` e `AGENT_DOWNLOAD_PUBLISHED_VERSION=1.0.4`, fazer um deployment de produção e conferir as três rotas `/api/download-agent/{windows,linux-x64,linux-arm64}`.
- `CURRENT_AGENT_VERSION=1.0.4` após confirmação dos quatro assets publicados.
- Rollback dos downloads: restaurar o commit anterior de downloads (CURRENT_AGENT_VERSION 1.0.3), voltar as duas variáveis de versão para 1.0.3 e redeploy. Não apagar chaves, grants, configurações locais ou migrations. Não desligar PoP de chaves existentes.

## Microsoft Store — edição Win32 EXE

O arquivo é **MonitorIA-Store-Setup.exe**, não o instalador 24/7. O contrato existente é por usuário, sem NT Service e sem elevação administrativa.

1. Abrir o MonitorIA existente no Microsoft Partner Center e iniciar a atualização.
2. No cadastro do pacote Win32, usar a URL imutável do **MonitorIA-Store-Setup.exe** no Blob, versão `1.0.4`, arquitetura `x64`. Não criar outro aplicativo.
3. Preservar os demais campos já aprovados. Instalação silenciosa validada: `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-`.
4. Notas: “Atualização 1.0.4: identidade Ed25519 por instalação, melhorias de reconexão de câmeras e continuidade dos acontecimentos. Configurações locais preservadas. Inicialização automática depende de consentimento do usuário.”
5. Revisar e submeter para certificação. Se o formulário atual pedir outro formato, não converter o EXE para MSIX: confirmar o tipo de submissão antes.

A disponibilidade na Microsoft Store só pode ser anunciada após aprovação/publicação da atualização. Upload do Blob não atualiza a Store.

## Limites da validação operacional

Os upgrades e cenários de reconexão passaram nos gates automatizados. O piloto usa câmeras físicas; fechamento foi detectado em 19/10, mas seu WhatsApp foi recusado antes da Meta. A correção do gateway está publicada; entrega real posterior ainda precisa de evidência. Nenhum evento ou aviso histórico deve ser fabricado ou repetido para simular homologação.

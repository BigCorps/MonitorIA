# Windows x64 legado (somente piloto) — Busy Bee

**Problema real (17/11/2026):** \`MonitorIAAgent\` permanece **Stopped**; \`monitoria-agent.exe\` 1.0.6 morre antes da inicialização com \`Bun v1.3.14 Windows x64 (baseline), Features: no_avx2 no_avx, panic: Illegal instruction\`. A conexão TCP/443 com \`www.monitoria.cam\` funcionou; quatro códigos por local foram criados no banco sem consumo. O erro ocorre antes de qualquer tentativa de pareamento. A CPU exata e a presença de SSE4.2 ainda precisam ser confirmadas.

**Objetivo:** permitir teste do mesmo Core 1.0.6 sob Node.js 22 Windows x64, sem substituir o instalador/Agent oficial, sem tocar em configuração das câmeras ou no banco e sem rollout público.

O workflow de CI apenas monta um ZIP de artefato privado com \`monitoria-agent-node.mjs\` (código-fonte da mesma 1.0.6 compilado via esbuild) e o \`node.exe\` extraído do pacote **oficial** do Node.js com SHA256 conferido com \`SHASUMS256.txt\`. Nenhuma credencial é incorporada. O arquivo de instalação faz backup do XML do WinSW e preserva o EXE Bun original, dados, vídeos, pastas e tokens; só redireciona o serviço parado ao runtime alternativo após autoteste.

## Validação antes de tocar no PC do cliente

1. No Windows de testes, executar o ZIP oficial e comprovar que \`node.exe monitoria-agent-node.mjs self-test\` devolve \`v1.0.6 aprovado\`.
2. Na CI, usar o instalador oficial 1.0.6 com dados fictícios, confirmar serviço saudável no Node, status/diagnose, reinicialização e rollback, verificando que nada em \`ProgramData\` foi removido.
3. Medir CPU real e SSE4.2 do cliente, pois a ausência de AVX/AVX2 sozinha **não prova** falta de SSE4.2. Bun baseline ainda pode falhar com SSE4.2.
4. Fazer piloto somente no computador Busy Bee, com o arquivo do ZIP verificado por SHA256 e assinatura válida do \`node.exe\`.
5. Em PowerShell como administrador, na pasta extraída, executar \`.\install-compat.ps1\`; gerar novo código e executar o comando de pareamento mostrado pelo script. Não colar token em conversas.
6. Conferir Agent \`Running\` + heartbeat no painel e teste da primeira câmera antes de oferecer como opção comercial.
7. Reversão: \`.\rollback-compat.ps1\`. O serviço oficial permanece parado na CPU incompatível, e não há apagamento de \`ProgramData\`.

**Não publicar** em \`main\`, não atualizar links da versão 1.0.6 e não colocar o ZIP à disposição do público sem teste em CPU real, assinatura/cadeia de confiança, suporte, medição de desempenho e homologação.

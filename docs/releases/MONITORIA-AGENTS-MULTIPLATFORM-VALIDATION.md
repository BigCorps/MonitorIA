# Validação da consolidação de Agents

A campanha local usa o código `029087cf5b0ff5fc82c7475940f013cdfdb59887`, na continuação de `2e9c3b7f3ae0a84445ee15e52ee7ada24803d339`. Os fluxos Windows, systemd e instalação Android assinada aguardam execução do workflow.

| Canal | Fontes implementadas | Execução e evidências | Arquivo para homologação assinada |
| --- | --- | --- | --- |
| Windows 24/7 1.0.7 | RTSP/ONVIF, RTMP push via ponte local, RTMP/RTMPS pull | Serviço Windows, Core com fallback Node para CPUs antigas, direitos de evidência definidos no servidor | `MonitorIA-Setup.exe` |
| Microsoft Store 1.0.7 | Mesmos protocolos do Windows, sujeitos às permissões do host | Instalação e consentimento por usuário | `MonitorIA-Store-Setup.exe` |
| Linux x64 e ARM64 1.0.7 | RTSP/ONVIF, RTMP push via ponte local, RTMP/RTMPS pull | systemd e retenção de evidências do Core | `monitoria-agent-linux-x64-1.0.7.tar.gz` e `monitoria-agent-linux-arm64-1.0.7.tar.gz` |
| Android convencional 0.3.0 | RTSP/ONVIF, RTMP push, RTMP pull em IPv4 privado e RTMPS pull por DNS com TLS verificado | Até duas câmeras autorizadas. Primeiro quadro no painel, captura, eventos e clipes do plano. Pareamento próprio, independente do PDV | `MonitorIA-Android-0.3.0.apk` |
| Android PDV 0.2.21-private | RTSP/ONVIF e RTMP push | Captura comum junto à fiscal, um decodificador por fonte, envio fiscal isolado e quota fiscal local de 48 MiB. Lease técnico explícito | `MonitorIA-Android-PDV-0.2.21-private.apk` |

## Resultado local

- Suíte Node de Agent e Android com 294 aprovações, nenhuma falha e um teste ignorado pela exigência de 6 GiB livres. TypeScript web e Core passaram.
- Cada variante Android passou em 79 testes JVM e lint. O protocolo recebeu AVC por RTMP e RTMPS de um publicador sintético e recusou certificado com nome divergente. Os testes instrumentados foram compilados.
- Renovação técnica verificada no backend isolado com o mesmo identificador e prova de posse. A proteção de captura respeita o prazo técnico retornado na configuração.
- O fixture de disco passou a controlar a capacidade simulada, conservando a reserva de produção. O teste de nonces acompanha o cron real de três horas e verifica a remoção limitada com preservação de nonces válidos. O fixture TS usa 25 fps explícitos, com início em 5.000 ms e último quadro em 8.960 ms.
- Syntax check dos workflows, scripts Bash e PowerShell passou. O endpoint de despacho do GitHub Actions respondeu `Forbidden` para a credencial desta sessão.

## Campanha nativa pendente

1. Em Actions, execute uma vez o workflow [MonitorIA Store 1.0.6 signed installer artifact](https://github.com/BigCorps/MonitorIA/actions/workflows/release-agent-v106-store-prep.yml) no ref `codex/agent-multiplatform-consolidation`. Esse ref seleciona os jobs 1.0.7. Autorize os ambientes de assinatura quando o GitHub solicitar.
2. Confira assinatura, versão, SHA-256, upgrade e reinício nos rascunhos privados gerados. Em Windows, use edições separadas e valide Store silenciosa, sem inicialização automática antes do consentimento. O upgrade Linux usa o systemd nativo. A instalação Android assinada verifica pacote, certificado e upgrade PDV sobre o baseline code21 assinado em API 33.
3. Execute um lote físico em equipamentos reservados após os gates nativos, com uma câmera RTSP/ONVIF e uma fonte RTMP. Exercite imagem, confirmação e clipe elegível, reconexão, reinício, suspensão/renovação e pressão de recursos. No SK210, combine as duas capturas, execute uma venda por terminal, verifique duplicidade e acompanhe memória do processo, RAM livre, CPU, temperatura e disco. Inclua um Android convencional fora de ambiente fiscal.
4. A disponibilização do canal convencional depende da aprovação da migration já registrada e da flag de habilitação. A aprovação de publicação, e a submissão ao Partner Center, ocorrem depois da conferência dos rascunhos e da homologação.

A atualização preserva a instalação da mesma edição e usa sua assinatura persistente. O [guia de instalação, atualização e rollback](MONITORIA-AGENTS-MULTIPLATFORM.md) lista as identidades, as versões anteriores e os caminhos de dados.

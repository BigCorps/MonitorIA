# MonitorIA Agent 1.0.9 — gates de homologação

Estado: candidato em desenvolvimento, não distribuído. Esta nota não é um relatório de testes nativos.

## Escopo e baseline

Preservar a ancestralidade da main 761a888 e do Agent 1.0.8 46c9d2f. Core desktop: entrada agent/src/index-v109.ts, runtime compartilhado e PoP. Android mantém as identidades de pacote e chaves existentes; confirmar o maior versionCode já distribuído antes de incrementar. Não ativar reconciliação fiscal em produção por padrão.

## Gates comuns

- Executar TypeScript web e Agent, suíte Node completa, lint e JVM das duas variantes Android.
- Validar a recuperação com IDs local/remoto distintos, ring podado, TS aberto, MP4 curto, ACK rejeitado, ACK perdido e dois eventos vizinhos; nunca limpar fontes antes de ACK confirmado.
- Conferir que lastObservedClosedSegmentAt representa observação do worker, não gravação em tempo real; orçamento desconhecido não equivale a zero.
- Regressões: pareamento preservado, prova de posse, prévia de câmera, ONVIF multicanal, RTSP/RTMP, queda de rede, reinício, limites de recursos, retenção e atualização sem reset.
- Verificar backend de conclusão de clipe, Storage real, rejeição de duração, corridas de claim, escopo do tenant e compatibilidade com versões antigas.
- Testar reconciliador fiscal no banco isolado, inclusive câmera offline, vínculo ambíguo, autorização Android revogada, venda tardia, duplicata, troca de Agent e janela de 35 minutos. Feature flag PDV_SALE_CLIP_RECONCILE_ENABLED permanece off até homologação.
- Android: simular encerramento inesperado do processo com consentimento atual, pausa explícita, atualização, limite de tentativas, lease vencido, bloqueio MDM, controle HTTP sem progresso e confirmação fiscal independente. Não prometer recuperação de force-stop ou bloqueio do sistema.

## Distribuições

| Canal | Gate específico |
| --- | --- |
| Windows serviço 24/7 | EXE assinado, fallback CPU antiga, atualização mantendo credenciais e RTMP gerenciado |
| Microsoft Store | pacote e identidade originais, consentimento por usuário, teste sem privilégios de serviço |
| Linux x64 | systemd, bridge RTMP e atualização in-place |
| Linux ARM64 | execução nativa ARM64 e atualização systemd |
| Android convencional | assinatura original, RTSP/RTMP, autorização e dois canais quando elegíveis |
| Android PDV | assinatura original, SK210 físico, carga térmica, vendas por terminal e fila fiscal |

## Distribuição segura

MonitorIA-Downloads main 75721681d98083aadd7a9c851771702f62e9be1a possui workflows Windows 1.0.7 draft, Android SK210 preview e Linux PDV private draft. São pipelines antigos, com SHAs fixos, não uma campanha 1.0.9 pronta. Adaptar e revisar para o HEAD final imutável; preservar ambientes/segredos e identidades de assinatura. Não expor fonte privada nem binários como artefatos públicos de Actions. Somente release draft, sem publicação automática. Store e Linux ARM64 exigem gates nativos próprios.

Não iniciar builds redundantes ou deploy web para homologar código do Agent. Somente depois de testes e revisão dos seis canais, gerar candidatos assinados e homologar em ZÉ BEBIDAS (Windows) e Dreams Foods (PDV), mantendo rollback e arquivos locais.

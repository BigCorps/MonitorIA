# RC.7 Gate 6 · Operação autônoma

Base `f648af44f31d69685d2db2babfc1a71209ef18ad`, branch `codex/vip-mosaic-rc7`.

## Fluxo e contratos

1. O usuário seleciona a janela no Windows e conclui o pareamento. O heartbeat assinado, a imagem temporária e a configuração continuam usando os contratos dos Gates 2 a 5.
2. O site salva e publica a geometria. A aplicação confere a origem, a resolução de análise, a continuidade e a revisão. Salva a referência reduzida no perfil local antes de confirmar a revisão pelo transporte assinado. A referência visual permanece no Windows, com pixels fora dos quadros mascarados e retenção da revisão atual e da anterior necessária à transição.
3. O proprietário ou administrador solicita o início no site. A operação exige autorização vigente e uma revisão aplicada na captura atual. O backend registra a solicitação por instalação. O botão registra a intenção do cliente e a página acompanha o progresso automaticamente.
4. O Agent consulta a operação desejada e valida uma imagem autorizada antes de pedir o vínculo da revisão ao grupo. O servidor faz o vínculo em transação, com isolamento de organização, local e instalação, capacidade e verificação de direitos. Na homologação administrativa, a política pode autorizar as câmeras do local reservado. No contrato, cada câmera precisa do entitlement existente e do vínculo ativo ao projeto. UUID de quadro sozinho não concede direito.
5. O Agent lê a autorização operacional, reconfirma a origem e anexa o motor à captura. O site indica monitoramento somente com heartbeat recente, revisão operacional correspondente e diagnóstico recente de observação. O relatório registra separadamente a última comunicação, última imagem válida, última observação confirmada e a fila pendente.
6. Para aplicar uma edição remota, primeiro o Agent valida a nova revisão, suspende novas amostras na revisão anterior e tenta enviar os lotes já confirmados. Só então troca a revisão no servidor. Se a aplicação reiniciar durante a troca, tenta drenar os arquivos já autorizados da revisão anterior sem armar nova captura nessa revisão. Uma pendência cujo envio não pode ser autorizado ou confirmado permanece no disco e pode adiar a troca. A UI mantém o estado pendente.
7. Após falha transitória, o Agent reconcilia a autorização e o mapa novamente. A captura de uma janela preservada retoma quando a imagem continua verificável. Troca de origem, aplicação fechada, bloqueio da sessão e um novo processo podem exigir selecionar ou autorizar a janela no Windows. A referência salva é usada para verificar a nova captura, sem transformar a seleção anterior em consentimento permanente.

### RC.6

A aplicação lê o mapa local pelo grupo e pela revisão autorizados pela configuração assinada. A oferta de migração só é aceita para a instalação e o grupo correspondentes, com os mesmos IDs e ordem no banco, enquanto ainda não existe rascunho web. A origem deve ter uma prévia válida e geometria proporcional. O mapa é oferecido para conferência no site, com nomes e recortes preservados. O mapa da RC.6 não continha prova durável da origem. A conferência da janela e dos quadros é, portanto, explícita antes da primeira aplicação. A migração não altera pareamento, organização, histórico ou o diretório de evidências. Um mapa válido mais recente no site tem precedência.

O editor, o sincronizador principal e a solicitação de início deste gate trabalham com **uma janela por instalação**. A capacidade de 64 em um grupo foi testada. A oferta automática de vários grupos legados e a coordenação de múltiplas janelas pelo site continuam pendentes.

### Saúde e avisos

O estado visual separa falta de comunicação, captura indisponível, autorização, identidade incerta, processamento e entrega pendente. Quando uma janela fornece quadros recentes e autorizados, uma cena estática no modo fixo não é tratada como perda de sinal. Uma interrupção sem causa comprovada é descrita pelo estado observado, por exemplo, “Aplicativo sem comunicação”.

O launcher encaminha à bandeja um código local fechado por transição e usa as notificações do Windows, respeitando o período de silêncio do sistema. Exemplos de mensagens são “Abra a janela das câmeras e confira se ela continua autorizada” e “A MonitorIA voltou a monitorar as câmeras”.

O backend reutiliza `operational_alerts` e a rotina de Avisos. A varredura usa relógio do servidor, carência inicial de 60 segundos configurável no admin e estabilização de recuperação de 30 segundos. Falhas coletivas resultam num alerta da instalação, com câmera individual associada quando apenas uma falha é identificada. A falta de heartbeat pode ser detectada mesmo quando o aplicativo não consegue enviar. Pausa ou expiração encerra o incidente sem sinalizar recuperação. Os Avisos continuam aplicando consentimento, regra ativa, carência, repetição e créditos. Indisponibilidade usa os tipos existentes, inclusive nos canais pagos já autorizados. A retomada tem tipo próprio com opt-in por push. WhatsApp e SMS para o novo evento de retomada ainda dependem de aprovação coordenada do contrato do gateway. Os testes verificaram o registro no banco, sem envio a clientes ou disparo de fornecedores.

### Resolução e recursos

- O WGC recebe o raster original da janela. A captura nativa limita dimensões e mantém apenas um slot pendente no pipe. A configuração local usa o pacote MVP6, com raster de evidências de até **1920 × 1080** como padrão conservador e sem ampliação artificial. O suporte experimental até 3840 × 2160 é para validação controlada do helper.
- Editor e referência de sincronização usam raster reduzido de até **960 × 540**. A verificação operacional compara amostras por quadro. O detector reduz a luminância para até 960 × 540 e usa a mesma geometria normalizada. Fotos e MP4 são recortados do raster de evidências. Fotos podem reduzir a qualidade JPEG e, se ainda excederem o orçamento, o tamanho. O painel interno exibe a resolução do recorte de vídeo por câmera.
- Limites de bytes e fila do Gate 5 permanecem ativos. A CPU, RSS, latência e volume abaixo são de Linux em laboratório. O RSS é do processo do teste com PGlite, excluindo Chromium e subprocessos FFmpeg. O p95 inclui preparação e processamento dos pixels, com cadência de quadros controlada. A duração e quantidade de amostras deste ensaio não comprovam uma operação contínua.
- Um mosaico 8 × 8 oferece cerca de 120 × 66 pixels por câmera na prévia de 960 × 540 e cerca de 240 × 134 no raster Full HD. A qualidade dos detalhes depende do DVR, da tela da janela, dos contornos e da compressão. Aumentar a resolução não recupera informação que a fonte já perdeu.

| Câmeras | Raster | Recorte de referência | MP4 | p95 por quadro | CPU | RSS máx. | Mídia recebida |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 960 × 540 | 960 × 540 | 1 | 257 ms | 7,73 s | 1.086 MiB | 53 KB |
| 6 | 960 × 540 | 320 × 270 | 2 | 133 ms | 8,45 s | 1.105 MiB | 42 KB |
| 12 | 960 × 540 | 240 × 180 | 3 | 147 ms | 8,89 s | 1.053 MiB | 47 KB |
| 24 | 960 × 540 | 160 × 134 | 6 | 204 ms | 10,01 s | 1.039 MiB | 72 KB |
| 32 | 960 × 540 | 120 × 134 | 8 | 155 ms | 9,67 s | 1.038 MiB | 91 KB |
| 64 | 960 × 540 | 120 × 66 | 16 | 1.007 ms | 15,01 s | 1.021 MiB | 137 KB |
| 12 | 1920 × 1080 | 480 × 360 | 3 | 548 ms | 7,89 s | 1.225 MiB | 83 KB |
| 64 | 1920 × 1080 | 240 × 134 | 16 | 787 ms | 12,93 s | 1.191 MiB | 208 KB |
| 24 | 2560 × 1440 | 426 × 360 | 6 | 695 ms | 11,30 s | 1.308 MiB | 153 KB |
| 24 | 3840 × 2160 | 640 × 540 | 6 | 1.258 ms | 15,32 s | 1.764 MiB | 228 KB |

Os roteiros de qualidade passaram por FFmpeg, recortes individuais, transmissão assinada e validação de mídia no backend de laboratório. A matriz de contagem e os ensaios de maior resolução são execuções separadas. Os resultados do caso de 64 e dos rasters maiores podem exceder o intervalo nominal de 500 ms. O Gate 7 deve medir essa margem com WGC e codificação em tempo real.

## Validação e Gate 7

- [x] Ativação do site aceita por autorização administrativa e por contrato sem trial, usando PostgreSQL 17 e PostgREST isolados.
- [x] Recuperação da referência após nova instância do sincronizador, interrupção temporária da captura, perda de conexão HTTP, fila reaberta e edição aplicada com os mesmos IDs. Falha HTTP na troca restaurou a revisão anterior enquanto ela seguia autorizada.
- [x] Importação controlada de mapa no formato RC.6, com IDs e nomes verificados no rascunho e aprovação pelo site.
- [x] Abertura, deduplicação e resolução de incidente de comunicação. Registro de aviso de retomada para o fluxo de push, sem envio real.
- [x] Testes de regressão do Mosaico, do fluxo assistido VIP, de descoberta DVR do Standard e da integração PDV. Regressão do editor com interações Chromium, PostgreSQL e PostgREST.
- [ ] Compilar, instalar e atualizar sobre a RC.6 e RC.7 em Windows de teste. Verificar que o launcher recebe o IPC da bandeja e abre a interface de recuperação.
- [ ] Exercitar WGC com janela em primeiro plano, sobreposição, alternância de aplicativos e abas, minimização, monitor físico desligado, bloqueio de sessão e suspensão do Windows. Distinguir recuperação automática de nova autorização exigida pelo sistema.
- [ ] Medir CPU/GPU, quedas de quadros, memória e pico de disco em execução prolongada com Full HD e layouts densos. Validar WARP, vídeo e fotos em tempo real e definir o limite seguro por máquina.
- [ ] Confirmar no navegador de homologação o início e a edição com uma sessão Windows real, integridade da fila durante reinício e envio final sem duplicidade.
- [ ] Conferir o recebimento das notificações de indisponibilidade e de retomada em contas de homologação autorizadas. A entrega paga do novo tipo de retomada exige aprovação conjunta do gateway.

A suíte de regressão principal passou 64 testes. Três regressões específicas passaram após a revisão, incluindo bloqueio de reaproveitamento de IDs ao trocar canais e avisos locais. A suíte adicional de Avisos passou 29 de 30. A falha isolada é uma asserção textual do painel de dispositivos já presente e reproduzida no commit-base. O painel de dispositivos ficou fora do escopo desta entrega.

## Reprodução

```bash
node --import tsx --test test/*vip*mosaic*.test.ts test/vip-assisted-sales.test.ts test/agent-onvif-incomplete-dvr-channels.test.ts test/pdv-legal-live-sync.test.ts
MONITORIA_VIP_GATE5_CAMERAS=6 MONITORIA_VIP_GATE5_HOMOLOGATION=1 MONITORIA_VIP_GATE6=1 MONITORIA_VIP_GATE6_BIND_FAILURE=1 bash scripts/validate-vip-mosaic-gate2.sh
MONITORIA_VIP_GATE5_CAMERAS=6 MONITORIA_VIP_GATE6=1 MONITORIA_VIP_GATE6_LEGACY=1 bash scripts/validate-vip-mosaic-gate2.sh
MONITORIA_VIP_EVIDENCE_RASTER=2160 node --import tsx tools/vip-mosaic-simulator/validate-flow.ts 24
bash scripts/validate-vip-mosaic-gate4.sh ./evidencias
```

A migração deste gate é `20261204110000_vip_mosaic_autonomous_operation.sql`. O avaliador remoto depende de `MONITORIA_VIP_MOSAIC_HEALTH_ENABLED` na promoção autorizada. A campanha de laboratório usa armazenamento HTTP isolado, autorização de captura simulada, SQL do projeto e provedor de IA simulado.

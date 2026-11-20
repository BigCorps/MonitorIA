# MonitorIA Agent Android 0.2.7-private / code9 — RTMP local e MP4

**Objetivo:** converter a conexão RTMP Intelbras iMX C → SK210, validada por
imagem real da câmera Prateleiras – Ideal Life, em fonte contínua do Agent
Android, preservando contratos de análise e vídeo existentes. Não alterar
a VM nem a câmera fiscal CAIXA antes de cutover autorizado.

## Implementado

- **Nome do aplicativo/notificação:** MonitorIA Agent Android. Preservados
  applicationId, certificado, dados AES-GCM, identidade e fila.
- Fontes RTSP e RTMP com interface comum; reaproveitados FrameSurface,
  detector, janela fiscal/eventos, fila, IA existente via backend,
  segmentos HardwareMp4Ring, PdvSaleVideoWorker e EventVideoWorker.
- RTSP existente não muda. RTMP só ativa com URL local/IP da câmera
  salvos após imagem real e confirmação escrita do nome autorizado.
- Receptor RTMP no IP Wi-Fi/Ethernet do SK210, porta 1935 ou 1945,
  chave aleatória guardada no Vault AES-GCM, IP publicador fixado.
  Reconexão após queda, watchdog 15 s, retry, pausa térmica/CPU/disco,
  agenda, autorização do backend e lease seguem os mesmos do RTSP.
- H.264 via MediaCodec para FrameSurface; JPEG+MP4 por hardware,
  áudio ignorado, sem uso de periféricos de pagamento no PDV.
- Recepção temporária anterior continua disponível para prévia.
  **Salvar fonte permanente exige:** imagem real, cameraId selecionado,
  nome autorizado digitado exatamente e Agent pausado.
- Migration SQL code9 somente preparada. Nenhum deploy, flags, VM ou
  Agent Linux alterados.

## Teste físico e cutover

1. Instalar APK code9 sobre code8, sem desinstalar/limpar dados.
2. Prateleiras – Ideal Life (192.168.0.2): apenas prévia RTMP.
   Nunca vincular Prateleiras ao cadastro fiscal CAIXA.
3. Solicitar reativação de CAIXA no Mibo Smart, confirmar IP e chave.
   Manter VM e monitoramento atual intactos.
4. Testar imagem real de CAIXA, pausar Agent Android e selecionar
   o cadastro CAIXA autorizado; digitar nome exato para preparar RTMP.
5. Antes de iniciar na mesma cameraId, confirmar autorização de
   cutover e evitar duplicidade com Linux Agent. Parada controlada
   da VM exige autorização explícita e rollback definido.
6. No Android confirmar online por quadros, JPEGs/IA, fila,
   MP4 de acontecimento e venda, cobertura temporal do PDV,
   reconexão, CPU/RAM/temperatura e funcionamento do caixa.
7. Falhou MP4, reconexão ou sincronização fiscal? Pausar Android,
   manter/restaurar VM sem apagar evidências. Primeira imagem não
   equivale a homologação 24/7.

## Segurança e limites

- RTMP LAN sem TLS exige Wi-Fi confiável, sem WAN/port-forward.
- Uma porta por câmera; duas câmeras exigem portas distintas e
  autorização backend. Limite de decodificador e orçamento do SK210.
- IP do SK210 alterado pausa a fonte; recomendar reserva DHCP.
- Persistência da chave protegida em Vault; reconfigurar para rotacionar.
- Clipes fiscais só com cobertura completa e ACK do servidor.
- Retomada após boot permanece explicitamente autorizada.
- Prévia privada de homologação; nada aplicado na main.

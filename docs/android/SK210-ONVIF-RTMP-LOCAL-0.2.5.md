# SK210 0.2.5-private / código 7 — diagnóstico local com três alternativas

Esta é uma atualização PRIVADA de teste de vídeo. **Não** habilita monitoramento
fiscal, pareamento novo, IA paga, migração de produção nem alteração na VM.
Usuário e chave da câmera permanecem no dispositivo, e nenhuma imagem de teste
é transmitida à MonitorIA ou persistida. O teste usa a câmera Prateleiras - Ideal
Life, não a câmera fiscal CAIXA.

## Fluxos de teste (na mesma instalação)

1. Descoberta LAN e teste RTSP autenticado com imagem real, incluindo caminhos
   alternativos e modos TCP/fallback.
2. Consulta ONVIF autenticada: Media GetProfiles/GetStreamUri e GetSnapshotUri.
   Só endereços retornados com o **mesmo IP selecionado** são aceitos; respostas
   de outros hosts, redirecionamentos e Internet são ignorados. O Agent tenta
   até quatro perfis informados pela própria câmera; a imagem avulsa, se houver,
   é marcada como insuficiente para validar monitoramento contínuo.
3. Recepção RTMP **diretamente no SK210**: uma sessão temporária de até cinco
   minutos escuta apenas no IPv4 de Wi-Fi/Ethernet local, preferencialmente porta
   1935, com reserva alternativa 1945. Um stream key aleatório de 192 bits é
   gerado por sessão; apenas o emissor que publicar com a chave correta é aceito.
   O app negocia RTMP e extrai vídeo H.264/AVC de FLV para o MediaCodec
   de hardware e renderiza uma imagem real. Áudio é ignorado. Nenhum
   upload, evento, vídeo fiscal, vínculo ou chamada de IA é produzido.

## Como fazer no PDV SK210

- Atualizar o mesmo aplicativo, com o mesmo certificado de assinatura; não
  desinstalar ou limpar dados. Abrir pelo AnyDesk autorizado.
- Para IP privado 192.168.0.2 e usuário/chave do dispositivo: primeiro
  executar **Consultar perfis e endereço da câmera automaticamente**.
  Se a câmera responder, confirmar visualmente a prévia (ou imagem avulsa).
- Depois tocar em **Receber transmissão diretamente neste PDV (sem VM)**.
  Abrir no aplicativo da Intelbras a câmera **Prateleiras** > Redes >
  RTMP > Personalizado e inserir o endereço gerado/copiar no próprio PDV.
  Quando necessário, confirmar que o áudio permanece ativado e o vídeo
  está no formato H.264. Manter o teste visível até receber uma imagem.
- A visualização sem VM é sucesso de *conectividade*: não prova autonomia
  24/7, controle térmico ou paridade MP4/PDV.
- Se funcionar com Prateleiras, solicitar que a Dreams Foods reative CAIXA
  e repetir o teste local antes de qualquer associação fiscal.
- Se nenhum método gerar quadro de vídeo, manter a alternativa RTMP
  para MediaMTX/VM já operacional, com diagnóstico de rede separado.

## Limitações e próximos gates

- Servidor RTMP suporta uma publicação de vídeo H.264 por vez, em uma
  sessão temporária; não é um servidor RTMP de produção multi-câmera nem
  implementação de todo o ecossistema RTMP. Alguns firmwares podem exigir
  comportamento adicional do servidor ou H.265 (não homologado).
- A rota ONVIF é leitura, pode falhar se o firmware exigir credenciais distintas
  das utilizadas para a transmissão ou anunciar portas/endpoints diferentes.
- O teste de RTMP **ainda não alimenta** o CameraService/MP4/PDV nem substitui
  o Agent Linux. Essa integração só pode ser ativada depois de imagem real
  decodificada e testes físicos prolongados no SK210.
- A autenticação e o stream key trafegam na rede local, não via TLS; não
  utilizar Wi-Fi de convidados, portas públicas, roteamento WAN ou encaminhamento
  de portas. A chave expira quando o teste é fechado.
- Emulador valida parser/protocolo sintético; ainda faltam Mibo Smart/iMX C real,
  MDM SK210, queda/reconexão, temperatura/CPU, segunda câmera e MP4 fiscal.
- A migration de pareamento code7 está apenas versionada; não aplicar em produção
  nem alterar flags sem autorização separada. Não desativar monitoria-agent.service
  nem alterar monitoria-agent-emerson.service ou MediaMTX compartilhada.
- Publicar APK somente após compilação/linters, JVM, Node, PostgreSQL isolado,
  instrumentados Android13, certificado persistente idêntico e manifest/SHA256.

Os critérios do piloto continuam em docs/pdv-legal/DREAMS-SK210-CUTOVER-READINESS-2026-11-18.md,
com a observação de que o Agent atual da main já recebeu MP4 code4 e que essa
página histórica deve ser revisada antes da migração operacional.

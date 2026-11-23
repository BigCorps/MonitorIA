# SK210 — Intelbras iMX C H.264 para MP4 direto (0.2.11-private, código 13)

## Evidência e objetivo

Em 20/11/2026 a câmera CAIXA – Ideal Life transmitia RTMP/H.264
diretamente para o Android, com quadros reais recebidos. A interface
da 0.2.10 informou "MP4 indisponível no codificador do Android".
O diagnóstico do SK210 confirmou decodificador H.264 e lista de
codificadores MediaTek, mas o HardwareMp4Ring não conseguiu inicializar
um codificador válido com a combinação efetiva de perfil, resolução,
surface EGL e codec disponível no PDV.

Repetir testes de RTSP, modificar o RTMP ou aumentar os limites de CPU
não corrige a incompatibilidade. A câmera já entrega H.264 válido.

## Solução de produção candidata

- Para RTMP Intelbras **somente**, evitar a recodificação H.264.
  A fonte RTMP autenticada e fixada por IP/chave envia seus NAL units
  H.264 diretamente para um `MediaMuxer`/MP4 via `RtmpAvcCopyRing`.
- Aproveitar SPS/PPS como `MediaFormat` codec-specific data,
  reconhecer IDR real como início de segmento, excluir SPS/PPS/AUD dos
  samples e gravar segmentos finalizados em disco privado, com rename
  atômico e retenção existente de 35 minutos. Não criar vídeos falsos
  nem preencher lacunas na conexão.
- Dimensões da faixa vêm do `MediaCodec` decodificador real, não de
  resolução fixa arbitrária. A passagem para a captura JPEG/IA não muda.
- Não recriar o MP4 por SPS/PPS idênticos repetidos no RTMP.
- A montagem de MP4 dos acontecimentos e vendas usa o mesmo
  `AndroidMp4Assembler` com exigência de cobertura real do período.
- Para câmeras RTSP, manter o caminho anterior sem alteração.
- CPU do encoder será evitada no caminho RTMP; respeitar as proteções
  necessárias ao PDV: térmico, RAM, disco, fila, consentimento, período
  autorizado e mapeamento fiscal.
- Testes: 4 JVM para AVCC/NAL/IDR/segmentação e 1 teste real em
  emulador Android, usando fixture sintético de H.264 (não de clientes),
  `MediaMuxer` -> `MediaExtractor` e verificação MP4.
- Migração code13 de pareamento preparada, **não aplicada** ao
  Supabase de produção. VM e Linux Agent continuam preservados.

## Homologação operacional do SK210

1. No Agent 0.2.10 tocar Pausar • preservar fila, instalar 0.2.11
   por cima sem desinstalar/limpar dados, e Iniciar uma única vez.
2. Manter o endereço RTMP já salvo; não repetir Mibo Smart, URL,
   credenciais nem pareamento.
3. Observar quadros online estáveis e MP4 com segmentos confirmados.
   Verificar acontecimento e venda com MP4 real; comparar início/fim e
   cobertura fiscal. Conferir fila, temperatura, uso de RAM/disco.
4. Confirmar funcionamento por pelo menos 15 minutos e sem duplicar
   a câmera fiscal antes de considerar a troca da VM concluída.
5. Se continuar falhando, preservar evidências e manter retorno
   controlado ao Agent Linux sem ligar dois produtores da mesma câmera.

O campo `operational_access_enabled` da câmera pode ser false enquanto
o entitlement de captura autoriza o Agent. Não modificar políticas
comerciais, licenças ou flags do servidor para mascarar erros do teste.

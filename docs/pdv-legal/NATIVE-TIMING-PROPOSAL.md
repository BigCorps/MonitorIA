# Proposta de captura temporal para o piloto PDV

Estado: revisão técnica, não implementada nem publicada. O Agent atual permanece intacto.

## Constatação na HEAD inspecionada

`agent/src/v102/timeline.ts` estima `Segment.startedAt` por `mtime - 3s`.
A montagem usa `-ss` a partir dessa estimativa; passthrough depende de quadros-chave.
`+genpts`, `-reset_timestamps 1` e `-avoid_negative_ts make_zero` reorganizam os PTS.
O protocolo de conclusão em `app/api/agent/clips/[requestId]/complete/route.ts`
contém duração, hash e IDs de segmentos, mas não a relação temporal entre o
primeiro quadro do MP4 e um relógio absoluto calibrado. `Date.now()` na recepção
de bytes também não comprova instante de exposição da câmera.

## Mudança nativa proposta, isolada

Criar branch nativa própria a partir da main vigente. Não alterar a versão
recomendada, instaladores, releases, FFmpeg distribuído ou câmeras comuns.
Introduzir capacidade experimental explícita, desligada por padrão, para câmera
PDV autorizada; sem reconhecimento facial e sem credenciais enviadas ao servidor.

Registrar proveniência temporal v1 vinculada ao SHA do vídeo: run/segmentos,
primeiro e último PTS de origem, timebase, mapeamento PTS origem/saída,
âncora temporal e relógio monotônico local, incerteza medida, lacunas e
reinícios/descontinuidades. A âncora deve vir de referência medida: por exemplo,
RTP/RTCP-NTP efetivamente disponível e validado ou marcador visual de relógio
sob autorização. Não inferir âncora da data do arquivo ou da solicitação.

Estender conclusão server-side de forma opcional e retrocompatível; ausência,
incerteza não medida, lacuna ou identidade de mídia divergente continua
inconclusiva. Registrar capacidade/versão separadamente do número da release.
Não declarar `timingVerified=true` por presença de um novo campo.

## Testes exigidos antes de distribuir

Testar PTS inicial não zero, B-frames, GOP longo, remux, transcodificação,
frames perdidos, segmento ausente, troca de relógio, reinício da câmera/processo,
reconexão, buffer e arquivo incompleto. Verificar desvio/limites com referência
visual independente em câmera real. Incluir Windows e Linux do pacote nativo
proposto e não regressão de timeline, clipes, captura, CPU e disco.

A implementação pode ser desenvolvida separadamente; publicação/distribuição
exige gate nativo próprio e não está autorizada por um merge web. O piloto
real ainda depende da câmera autorizada, referência temporal e host preparado.

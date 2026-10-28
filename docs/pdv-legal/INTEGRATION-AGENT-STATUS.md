# Agent para integrações — desenvolvimento nativo separado

Branch: `feature/pdv-integration-agent`, base `a8859bd` da main.
Autorização do responsável: desenvolver Agent específico para integrações.
Nenhuma distribuição, instalador, versão recomendada ou publicação nativa foi alterada.

## Implementação presente

`agent/src/integrations/authorization.ts` avalia uma atribuição recebida por
canal já autenticado: organização/câmera/zona/filial/terminal, consentimento,
capacidade temporal, prazo e limite de lacunas. Começa OFF. Não autentica nem
cria essa atribuição, e não deve receber dados arbitrários do navegador.

`agent/src/integrations/timing-provenance.ts` avalia proveniência temporal v1
vinculada a hash de mídia e execução: âncora medida, relação PTS origem/saída,
incerteza/drift, lacunas e descontinuidades. Datas de arquivo e horários de
solicitação não são aceitos como âncoras. A avaliação não autentica a medição.

## Integração ainda não implementada

A inspeção opcional agora está ligada ao envio, conforme a atualização abaixo.
O runtime ainda não produz uma âncora temporal absoluta medida. Não há novo
executável nem instalador do Agent para integrações. Os testes de contrato
sintéticos não demonstram captura temporal absoluta real.

Para continuar: implementar obtenção da âncora medida e registro de PTS no
pipeline de captura, mapear o recorte/remux/transcodificação para o PTS de origem,
preservar o registro no spool/recovery e vincular ao hash do MP4. Se a câmera
não fornecer referência temporal confiável, exigir calibração autorizada com
referência visual ou marcar inconclusivo. Não inventar correlação com UTC.

Depois: atribuição autenticada por câmera/integração, transporte opcional
versionado para servidor com validação tenant/mídia, testes de restart/GOP/
frames faltantes/mudança de relógio e validação real Windows/Linux. Preservar
entrada e comportamento do Agent comum. Compilações/releases seguem gates
manuais de custo/assinatura e autorização de publicação separada.

## Inspeção experimental ligada ao envio (rodada seguinte)

A conclusão de clipe em `v102/service-runtime.ts` chama a inspeção somente com
`MONITORIA_INTEGRATIONS_EXPERIMENTAL=true` e atribuição autenticada válida.
`capture-recorder.ts` inspeciona PTS reais de uma cópia privada vinculada ao
hash. `clip-inspection.ts` envia proveniência sem âncora (não verificada), quando
couber no limite do protocolo. Falha/ausência de capacidade omite o campo sem
interromper o upload comum. Não há novo gravador RTSP nem nova fonte absoluta
de tempo. A inspeção de mídia já capturada não substitui essa fonte.

No servidor, a branch web estende a conclusão de forma opcional e armazena
somente `reported_unverified`. O helper de validação requer âncora autorizada
no servidor; ainda não existe armazenamento/fornecedor dessa âncora PTS/UTC.
Nenhuma declaração enviada pelo Agent é aprovada automaticamente. Persistência
de candidatos permanece `approved=false` e não altera aprovações existentes.

Assim, etapas nativas e servidor avançaram, mas a captura temporal absoluta
contínua NÃO foi concluída. Não publicar instaladores ou declarar pronto para
Dreams Food a partir destes testes sintéticos.

## Decodificação RTCP preparada

`rtcp-clock.ts` interpreta relatórios SR do RFC3550 §6.4.1 e calcula a relação
entre o contador RTP e o relógio reportado, com validação de SSRC, limites de
extrapolação, pacotes truncados, padding e era NTP. Os testes usam pacotes
sintéticos. Isso não instala um receptor RTSP/RTCP, não altera a conexão FFmpeg
e ainda não está ligado à captura real.

Um Sender Report pode conter uptime, zero ou um relógio impreciso. O campo se
chama `reportedUtc`; não é uma âncora aprovada. Faltam captura do RTCP da mesma
sessão autorizada, verificação da fonte do relógio da câmera e relação entre
esse domínio RTP e o PTS do arquivo produzido. Uma conexão RTSP separada não
pode ser usada para presumir o mesmo SSRC/offset da conexão FFmpeg.

Referência primária: https://www.rfc-editor.org/rfc/rfc3550 (seções4 e6.4.1).

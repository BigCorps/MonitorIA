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

O runtime atual não produz essa proveniência nem recebe a atribuição temporal.
Os módulos não estão ligados à captura ou ao upload. Não há novo executável
nem instalador do Agent para integrações. Nove testes de contrato sintéticos
passaram; eles não demonstram captura temporal real.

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

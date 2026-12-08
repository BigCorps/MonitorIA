# Extensão temporal do piloto Inference

Base de interoperabilidade: MonitorIA 40b5e06 e Inference RC.3.2. O POST /api/internal/inference-pilot mantém envelope, autenticação, lease, identidade e contexto existentes. O claim autenticado de captura compartilhada pode anunciar temporalContract = monitoria-hybrid-temporal/1. Cliente novo só envia a extensão quando recebe esse valor exato. Cliente antigo ignora o anúncio. Sem anúncio a publicação permanece no formato anterior. Um backend antigo recebe somente esse formato anterior. Nenhum campo do pacote legado virou obrigatório.

## Campos da extensão v1

view.temporal é opcional e estrito. schemaVersion tem o valor monitoria-hybrid-temporal/1. O campo só é aceito em shared_capture com sessão e amostras selecionadas. A extensão exige a flag MONITORIA_INFERENCE_TEMPORAL_WIRE=1 no Preview isolado.

- observations contém até 32 itens. factIndex é o índice do fato em view.context.facts, entre 0 e 79. Índices não se repetem. evidence contém dois quadros distintos para linha ou zona e três para deslocamento. A primeira e a última evidência coincidem com os horários do fato. Presença e mudanças visuais de regiões continuam no formato anterior.
- appearance contém até 12 trajetórias temporárias da câmera, com localTrackId hexadecimal de 32 caracteres. clothing contém uma ou duas regiões distintas upper ou lower. color aceita red, orange, yellow, green, blue, purple, pink, black, white ou gray. fraction está entre 0,72 e 1 e representa a menor predominância medida nos recortes concordantes. Cada região requer três quadros distintos. Campo ausente significa aparência desconhecida.
- Cada evidência contém requestId no formato agent-UUID_DO_INGRESSO-INDICE, com índice de 0 a 127, frameId UUIDv5 da amostra compartilhada, capturedAt ISO 8601 com fuso e sha256 de 64 caracteres hexadecimais minúsculos. A referência fica no escopo da ingestão. Horários são crescentes e ficam dentro de firstAt e lastAt. A mesma referência, se reutilizada, mantém horário e hash. O conjunto não pode exceder selectedFrames.
- limitations inclui sampled_evidence e detector_can_miss_objects, mais appearance_estimate ou appearance_unknown. coverage_incomplete acompanha lacunas no contexto. O interpretador continua exigindo revisão, usa confiança mínima de 0,60 para descrever fatos temporais e não usa cor para atribuir identidade, ação ou intenção.

O SHA-256 é calculado sobre o JPEG normalizado que foi decodificado pelo Inference. O backend valida forma, vínculo, cardinalidade e consistência. Como os quadros exatos ficam no piloto local, o backend não revalida seu conteúdo; as imagens de referência que já existem no dashboard são independentes. O contrato nunca transporta vídeo, imagem, URL, credencial ou descrição livre na extensão.

## Integração e exemplos

[Pacotes de cruzamento, legado e v1](../../../../test/fixtures/inference-hybrid/temporal-wire.json) · [Pacotes de cor, legado e v1](../../../../test/fixtures/inference-hybrid/temporal-clothing.json)

Os JSONs foram produzidos pela inferência real YOLOX/OpenCV em imagem pública da scikit-image. No ensaio de cor, a área da roupa teve crominância e brilho ajustados para um controle azul. Os identificadores pertencem só ao laboratório. As amostras da imagem controlada não representam precisão de campo. Reproduza com scripts.qualify_temporal_wire do Inference usando --models, --image e --output. Use --clothing para o controle de cor.

Para homologação, aplique inference-temporal-projection.sql somente no banco isolado, distribua o gateway com a RPC de leitura autorizada e publique o Preview do backend. A projeção lê apenas revisões 1 da ConviteIA depois da autenticação do painel. Ative a flag somente depois de testar o formato legado. Para reverter, desligue a flag. As revisões salvas continuam no ledger. A flag e o SQL não foram aplicados ao piloto ativo nesta entrega.

# Continuidade — origem temporal por execução de câmera

Estado: **desenvolvimento em andamento; ainda não pronto para main/piloto automático**.
Não reiniciar a investigação nem refazer filas, ingestão, conciliação ou dashboard.

## Código preservado nesta etapa

- Agent, branch `feature/pdv-integration-agent`: `agent/src/integrations/source-sequence.ts` e teste `test/agent-integration-source-sequence.test.ts`.
- Web, branch `work/pdv-conferencia-temporal`: `temporal-provenance.ts`, `temporal-run-calibration.ts` e teste `pdv-temporal-run-calibration.test.ts`, todos em seus diretórios habituais.
- O sampler lê cópias limitadas de segmentos TS fechados, observa pacotes/quadros com FFprobe e extrai JPEGs dos próprios TS. Não usa horário solicitado do clipe nem tenta transferir horário através do MP4 transcodificado.
- O resultado do sampler contém obrigatoriamente `timingStatus: candidate_unverified`. Não autoriza UTC, associação de venda ou aprovação de calibração.
- O núcleo web valida hashes/ordem/PTS, constrói candidato de calibração não aprovado e consegue derivar provas por imagem de um registro de execução aprovado, com prazo/drift/incerteza limitados. Essas funções ainda não estão conectadas a uma API de aprovação ou à ingestão.
- A rota pública mantém o contrato anterior. A aceitação provisória de `timingProvenance` foi revertida antes de publicar, porque ainda não havia persistência imutável desde a reserva. A migration vazia não aplicada criada pela tarefa interrompida foi removida; nenhuma migration histórica foi alterada.

## Resultado dos experimentos

Teste real de FFmpeg, com vídeo sintético MPEG-2 e GOP fechado: origem PTS em cinco segundos, múltiplos segmentos com `reset_timestamps=1`, B-frames e extração repetida produziram JPEGs/IDs estáveis e o deslocamento esperado no cenário controlado. GOP aberto dependente do segmento anterior, durações ausentes, lacunas e arquivos inválidos são recusados. Isso não demonstra compatibilidade com a câmera da Ideal Life.

Há uma ressalva ainda impeditiva: o segmentador registra `max(PTS + duration)` antes do reset, mas pode sanitizar o fim quando a duração de entrada é zero. Observar duração no TS de saída não prova que a duração de entrada existia. Portanto `CSV.end - max(TS.packetPTS + duration)` ainda é uma tradução candidata, não evidência suficiente em todos os fluxos. Não retirar o marcador de não verificado para fazer os testes passarem.

Fontes primárias:
- https://ffmpeg.org/doxygen/trunk/segment_8c_source.html
- https://ffmpeg.org/ffmpeg-formats.html

## Próximo trabalho concreto

1. Observar metadados dos pacotes originais da mesma execução FFmpeg, sem outra conexão RTSP nem alteração do caminho comum desligado. Demonstrar a correspondência com o TS mesmo quando duração de entrada é zero, há B-frames, timestamp inicial não zero, gap, wrap ou restart. Um canal de metadados/packet PTS deve ser validado também no Windows antes da distribuição. Não usar relógio local/HTTP/cupom como substituto.
2. Somente depois, conectar o sampler à timeline com UUID novo por spawn, proteção dos segmentos contra limpeza, limites de CPU/bytes/prazo e bundle JPEG durável. Reenvios devem conservar exatamente bytes, evidências, run e PTS; não reextrair de outro MP4.
3. Acrescentar o contrato opcional versionado à ingestão com reserva transacional vinculando bytes E proveniência ANTES do primeiro upload. Replay com run/PTS/manifesto diferente, inclusive nulo versus presente, deve ser recusado. Evitar overloads ambíguos de RPC no PostgREST.
4. Reaproveitar `pdv_visual_calibrations` para âncora por execução, em migration nova gerada pela CLI, RLS/privilégios privados e fatos imutáveis. Não criar tabela paralela de calibração. UI/API de candidato e aprovação separada devem revalidar duas imagens privadas do mesmo run/Agent/zona e referência UTC medida independentemente. O Agent nunca aprova ou fornece UTC autoritativo.
5. Derivar e persistir automaticamente `pdv_temporal_timing_proofs` para sessões posteriores dentro do mesmo run aprovado. Invalidar outro run, zona alterada, revogação, drift/incerteza excessivos e referência vencida. Tempo aprovado mantém `session_complete_verified=false` e `units_comparable=false`; esses fatos exigem validação própria.
6. Testar corrida de reservas, substituição de JPEG, calibração revogada durante processamento e reinício da câmera. Revisão independente é pendente: agentes auxiliares atingiram limite de uso nesta etapa.

## Verificação desta etapa

- Três testes nativos novos com FFmpeg real sobre vídeo sintético.
- Três testes novos do núcleo web; suíte focada de ingestão/conciliação/calibração: 12 aprovados.
- TypeScript web e Agent devem estar aprovados no commit de entrega.
- Zero chamadas pagas, nenhuma implantação, alteração de secrets, migration aplicada, instalador ou merge na main.

O caminho integrado anterior continua preservado: captura por atividade, fila local, upload privado, processamento agrupado, rechecagem de vendas e painel. A referência temporal operacional e a comprovação de cobertura ainda não estão concluídas.

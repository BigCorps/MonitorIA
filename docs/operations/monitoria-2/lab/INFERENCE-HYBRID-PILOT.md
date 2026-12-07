# Publicação experimental integrada

A rota v2 existente continua autenticando o Agent e vinculando câmera, organização e sessão antes de persistir os JPEGs e o manifesto. A admissão experimental é feita só após a persistência. Requer prova de instalação, plataforma Windows ou Linux, organização e Agent declarados na configuração e a lista explícita das câmeras. A função de admissão verifica novamente esses vínculos, a vigência da estação e a situação das câmeras. Os uploads antigos, Android, PDV e as câmeras fora da lista usam o caminho vigente.

O Agent recebe o recibo do ingresso sem esperar o detector. A estação Windows busca por HTTPS com um Bearer próprio, sem chave do banco. O broker entrega apenas quadros da ingestão reservada, após conferir o manifesto, o escopo, a retenção e o hash. O relógio declarado pelo Agent, o prazo de admissão, as referências e a sessão são estáveis. O Inference usa sua API local e envia uma visão revisional, sem bytes de mídia. A primeira publicação é independente do complemento. Os estados híbridos, a trava do claimant v2 e o fence da tabela impedem que os workers legados assumam o mesmo trabalho. Reenvio igual retorna o mesmo recibo. Conflito de conteúdo, lease vencida e organização divergente não criam outra revisão.

A revisão 1 guarda o resultado determinístico, câmera, ID do Agent, cobertura e fatos amostrais. A revisão 2 vem apenas de um recibo do ledger Luna, depois de nova autorização para a mídia. O ledger reserva um envio por acontecimento e um slot ativo por instalação, com recuperação separada dos recibos. O tempo de validade da lease, o timeout e a ausência de recibo aparecem em auditoria. O sweep fecha trabalhos expirados mesmo que a estação não volte e marca reserva abandonada como ambígua, sem reenvio pago automático. O schema fica isolado do acontecimento canônico. A ingestão e a mídia não são removidas por este fluxo.

No modo `shared_capture` o backend entrega somente escopo, sessão e intervalo do Agent, com regras congeladas. Os quadros em cores ficam na estação e vêm do mesmo decodificador que alimenta a captura. A publicação inclui quantidade de quadros, cobertura, fatos e a indicação de fallback. A DDL bloqueia revisão no modo JPEG para um trabalho reservado à captura compartilhada. A falta de amostras termina em resultado inconclusivo. O encaminhamento Luna para esta modalidade fica indisponível e suas recomendações são auditáveis. O pedido de clipe experimental e a sincronização de amostras de cor continuam fora deste piloto.

## Ambiente autorizado

1. Aplique em laboratório/Preview autorizado [inference-luna-handoff.sql](inference-luna-handoff.sql), [inference-hybrid-pilot.sql](inference-hybrid-pilot.sql) e as [estruturas de telemetria do Inference](https://github.com/BigCorps/MonitorIA-Inference/blob/work/inference-historical-validation/deploy/cloud/operations.sql). Esses arquivos de piloto não são migrations automáticas de produção. O ajuste do claimant valida que está alterando a definição esperada.
2. Registre a estação em `inference_hybrid.stations`, com o SHA-256 do Bearer aleatório de 32 bytes em base64url sem padding, Agent, organização, uma ou duas câmeras, início, expiração e `enabled=false` até o teste autorizado. Use `evidence_mode=shared_capture` e mantenha `allow_luna=false`. Registre separadamente o escopo da telemetria com o digest próprio, host e VM. Use uma origem HTTPS alcançável pelo Agent autorizado.
3. Antes de qualquer ativação, execute os testes da rota com credenciais de laboratório. No backend autorizado, associe `MONITORIA_INFERENCE_HYBRID_ORGANIZATION_ID`, `MONITORIA_INFERENCE_HYBRID_AGENT_ID` e `MONITORIA_INFERENCE_HYBRID_CAMERA_IDS` com IDs separados por vírgula e sem espaços. Após autorização, use `MONITORIA_INFERENCE_HYBRID_SWEEP=1` para recuperar o backlog e `MONITORIA_INFERENCE_HYBRID_ENABLED=1` para a admissão. Mantenha `MONITORIA_INFERENCE_LUNA_ENABLED=0` durante a homologação. O coletor instalado pode ser conferido com as duas câmeras pausadas.
4. Para calibração manual, `stations.calibrations` aceita um objeto por ID de câmera. Cada aprovação inclui `profileVersion`, `width`, `height` e `lines` com `id`, `from`, `to` normalizados e `enterSign` de 1 ou −1. A aprovação é congelada na admissão. Uma linha direcional exige confirmação humana quando a fonte traz apenas polígono. Preserve regiões de exclusão e valide a sua geometria antes de usar regras da câmera. Permanência, fila e ocupação ainda exigem limiares explícitos para homologação.
5. Para reverter, pause as câmeras, desligue a admissão, mantenha o sweep enquanto existirem trabalhos pendentes e desative a estação. O serviço Windows pode voltar ao modo local preservando seus dados. A autorização de retomada dos motores vigentes é separada da reversão do piloto.

## Medição

```sql
SELECT j.installation_id,e.camera_id,count(*) AS admitted,
       count(j.first_published_at) AS deterministic_published,
       count(*) FILTER (WHERE j.terminal_at IS NULL) AS pending,
       count(*) FILTER (WHERE r.body->>'reason'='deadline') AS expired,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY
          extract(epoch FROM j.first_published_at-j.admitted_at)) AS publication_p95_seconds
FROM inference_hybrid.jobs j
JOIN public.event_ingestions e ON e.id=j.ingestion_id
LEFT JOIN inference_hybrid.revisions r ON r.ingestion_id=e.id AND r.revision=1
WHERE e.organization_id=$1::uuid AND j.admitted_at >= $2::timestamptz
GROUP BY j.installation_id,e.camera_id;
```

Use os recibos confirmados na [auditoria Luna](inference-luna-audit.sql). Conte reduções de consolidação por identidade revisada, dispensas determinísticas por categoria homologada e diferença de tokens apenas entre chamadas comparáveis. Estimativas e referências vão em campos separados. O [roteiro físico](https://github.com/BigCorps/MonitorIA-Inference/blob/work/inference-historical-validation/docs/operacional/PILOTO-HIBRIDO.md) lista a intervenção na estação e o procedimento de instalação e reversão.

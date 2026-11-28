# Comparação entre a main e o MonitorIA Protect 1.0

A referência da `main` é `a197e463b8b61571332a0cd3ba6252a088d61017`. A suite geral registrou 1.782 aprovados, 14 falhas e 5 ignorados na referência. Nenhuma das 14 falhas abaixo nasceu na branch do Protect. O teste de migração adicional usa somente as pastas e a tarefa Windows do Protect.

| Teste | Main | Protect | Relação com o Protect e risco |
| --- | --- | --- | --- |
| Vídeo Lab carrega ffmpeg.wasm fora do bundle do Turbopack | Falhou | Falhou | Asset necessário para o Vídeo Lab. Sem relação com a instalação do Protect. |
| Installer 1.0.6 closes a running old tray before replacing signed files | Falhou | Falhou | Teste do instalador legado de câmeras. Não valida o instalador atual do Agent. |
| 1.0.7 ships and selects both runtime paths in the Windows 24/7 installer | Falhou | Falhou | Contrato antigo de empacotamento de câmeras. Use a versão oficial publicada como referência de distribuição. |
| Every cloud-assisted API route answers 404 while the backend is not active | Falhou | Falhou | O teste espera uma contagem anterior de rotas. A verificação de que todas as rotas ficam fechadas continua uma exigência para a superfície Cloud Assisted. |
| Download oficial usa release versionada atual | Falhou | Falhou | O teste aponta para versão anterior do Agent de câmeras. O Protect usa um instalador independente. |
| Synthetic current-stack roundtrip persists immutable JPEGs, one grouped analysis and actual reported accounting | Falhou | Falhou | Cobertura indisponível para o fluxo legado de PDV que depende de arquivo removido. |
| Monitoring totals are exact and independent of the capped fiscal cards | Falhou | Falhou | Contagem de cartões fiscais do PDV. Não mede estados do Protect. |
| Reconciliation snapshots are private, idempotent and fence concurrent source changes | Falhou | Falhou | Snapshot de conciliação do PDV. O arquivo legado ausente impede comprovar as garantias desse sistema. O Pix do Protect tem fixtures próprias de idempotência e isolamento. |
| Temporal session queue OFF, immutable replay, fencing and persistent actual usage | Falhou | Falhou | Fixture ausente da fila de PDV. Sem relação com os heartbeats do Protect. |
| Fatos começam OFF, aprovação não substitui hash, retenção ou revogação | Falhou | Falhou | Fixture de segurança do PDV ausente. A lacuna permanece para o produto de origem. |
| Gate OFF, isolamento, idempotência e fencing | Falhou | Falhou | Fixture da fila de PDV ausente. As migrations novas do Protect têm validação direta de isolamento por organização e estabelecimento. |
| Desabilitar gate impede conclusão e tentativas são limitadas por sessão | Falhou | Falhou | Fixture da fila de PDV ausente. Sem relação com a fila de avisos Protect. |
| Retry usa fencing e backoff sem consumir nova tentativa imediatamente | Falhou | Falhou | Fixture da fila de PDV ausente. O Protect testa suas próprias regras de reenvio. |
| Persistência atômica, OFF, spec imutável, resultado cercado e métricas | Falhou | Falhou | Fixture da fila de PDV ausente. Sem relação com inventário ou assinatura Protect. |

Na suite geral durante o desenvolvimento, os testes de ordem dos componentes da landing e de identidade verbal detectaram duas regressões na branch. As duas foram corrigidas e voltaram a passar na validação direcionada sem mudar os testes. Uma execução também apontou falha intermitente em `cloud-rtsp-source-seal.test.ts`. A última posição de uma representação base64url pode mudar apenas bits descartados pelo decodificador. A asserção usa dados aleatórios e presume que toda alteração textual produz bytes diferentes. O código do envelope e seu teste são idênticos aos da main. A validação de RTSP fora da superfície Protect é responsabilidade do gate do produto Cloud Assisted.

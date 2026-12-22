# Ponto de controle da etapa 5C

22/12/2026, 18:45 a 19:15 UTC, agregados de 5A anteriores às marcações de 5B. Foram 6.279 consultas de clips vazias entre 6.424 HTTP 200 (mais 6 HTTP 500), 2.537 claims vazios entre 2.597 HTTP 200 do ordinary. Sequências fiscais receberam 54 HTTP 404 (102.744.125 bytes declarados) e 20 HTTP 409 (39.081.674 bytes). Eventos v2 receberam 67 HTTP 202 (40.487.454 bytes) e 1 HTTP 503 (1.112.227 bytes). Essa janela não estima 24h nem comprova duplicação.

## Continuidade

PR #415 com CI aprovado 51144266865, conteúdo verificado na main ca9030d8. Conferir SHA publicado via coordenador e primeiros lotes antes de concluir [5B](ORIGIN-5B-20261222.md). Usar [triagem por estação](origin-5c-watch.sql) no acompanhamento existente. Limiares iniciais para investigação, sem bloqueio. Não somar as últimas três colunas de bytes, pois há interseção. Não publicar pseudônimos. Reconciliar o resultado com o tráfego geral e erros. O diagnóstico se encerra em 23/12 às 20:00 UTC.

Antes de mudar polling avaliar tempo entre criação e entrega de clips, cobertura de vídeo e atraso fiscal. Não alongar a fila de vendas. Investigação de 404 deve separar atividade de venda. Guardar MP4, não enviar falso ACK nem suprimir a recuperação. Usar uma indicação na própria tarefa de captura em vez de nova requisição universal quando o destino já for conhecido. A implementação futura do Agent segue em branch própria. Inference #18 integrado dc2b1ee4 em laboratório já cobre aprendizado lento do fundo. Não repetir o replay de 600 frames. Supressão em produção permanece desligada.

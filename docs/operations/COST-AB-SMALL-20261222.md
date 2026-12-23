# Redução de custo no Small — 22/12/2026

Candidato de backend. Sem mudança de compute, preço, fila fiscal, frequência do Agent, configuração de VM ou liberação da 1.1.0.

## A. Uma leitura de autenticação

A relação agent_installation_keys.agent_id é ao mesmo tempo PK e FK do agente. A consulta por hash de token faz inclusão externa explícita da chave via PostgREST. Resposta nula da relação significa ausência de chave. Sem campo projetado, consultar a tabela separadamente. Falha na consulta ou chave malformada bloqueia o acesso. Manter prova, nonce, controles Android e leitura atual a cada requisição. Não armazenar autorização em cache.

Na janela posterior à subida do PostgreSQL às 17h30 BRT até aproximadamente 21h, a consulta de chaves apareceu cerca de 92 mil vezes no SQL de service_role. Isso inclui consumidores distintos. É um teto de oportunidades, não uma previsão de economia em dinheiro. O ganho esperado é uma ida ao banco por autenticação válida com a relação presente. O banco ainda verifica a chave. Medir tráfego REST, erros de autenticação e latência da rota, normalizados por agente ativo. Reverter o commit de backend se houver regressão.

## B. Reserva de verificação

A consulta de custo usa o mês por organização e câmera, e o preço médio recente usa apenas verifier e escalation. Os planos existentes combinam índices e consultam as linhas para filtrar JSON. O arquivo verify-cost-indexes.sql é uma proposta fora das migrations. Nenhuma regra financeira é modificada.

Em banco local descartável com 32 mil linhas sintéticas por tabela, as três consultas preservaram resultados. Blocos compartilhados acessados em EXPLAIN ANALYZE mudaram de 438 para 5, 409 para 11 e 403 para 5. Ver verify-cost-lab.mjs. O laboratório substitui a criação concorrente pela criação normal e usa um subconjunto dos índices. Não mede RAM, custo de escrita nem latência real. Os ganhos dependem de distribuição, estatísticas e visibilidade de páginas. Não executar o laboratório na produção.

Antes de aprovar DDL, conferir predicados e índices existentes, carga e espaço. Priorizar o índice parcial de papéis em analysis_jobs. Avaliar os demais separadamente pelo custo adicional de escrita. Monitorar bloqueios, leituras e latência de gravações. Em caso de regressão, remover somente o índice novo correspondente com DROP INDEX CONCURRENTLY em janela autorizada. Não executar os três juntos no Small.

## Próximos passos antes da distribuição

- Fila contextual e multivídeo: preservar prioridade, expiração, autorização por terminal, revisão de recibo, exclusão entre workers e idempotência. Medir custo antes de reduzir as consultas. A razão entre consultas e reservas não é uma taxa de falha.
- Na janela 18h–20h45 BRT de 22/12, 56.952 de 59.594 consultas nas três filas vieram vazias. Não aumentar intervalos fiscais sem proteção contra expiração. Reduzir consultas em períodos ociosos sem alterar a cadência ativa.
- VMs: manter a reutilização exata já ativa. Avaliar concorrência fiscal, custo por câmera-hora e lacunas com tráfego real, sem replay. Não habilitar supressão experimental. Preservar 2C, upload direto e MP4.
- Monitorar incidentes, pressão de memória e reinícios. Manter medições de 24 horas separadas de projeções. Conferir instalação por unidade e não distribuir a versão antes da validação completa.

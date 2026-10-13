# Pesquisa IA — complementos de conversa (13/10/2026)

## Falha e correção

O relato da issue #5 registra, no VIP às 11h44 de São Paulo, `assistant_scope_invalid` após “Resuma o que aconteceu nos últimos 30 minutos” → “detalhe mais a sua resposta”. O planejador interpretava o complemento como uma pesquisa nova. Além disso, a janela em minutos não estava persistida como intervalo preciso.

Agora, somente mensagens anteriores do assistente com plano válido podem fornecer contexto. A consulta salva a janela UTC efetivamente executada, sua precisão e os IDs de câmeras das evidências autorizadas. Complementos conhecidos recuperam as operações e todos os filtros; os dados são consultados novamente pelo cliente autenticado, sujeitos a RLS, MFA e retenção. Texto antigo de resposta não é prova nem substitui a consulta atual.

“Detalhe mais”, “explique melhor” e “por quê?” não chamam a OpenAI. O detalhamento combina agregados com uma amostra de evidências autorizadas, sem apresentar top-k como total ou inferir causa, identidade ou confirmação visual. Uma referência de câmera precisa identificar uma câmera autorizada de forma inequívoca. Nomes com qualificadores adicionais não interpretáveis pedem esclarecimento, sem ignorar idade, objeto ou período. Sequências entre câmeras exigem uma nova pergunta para mudar seus endpoints.

O intervalo de 30 minutos permanece congelado durante a conversa, inclusive ao atravessar meia-noite. “E só nos últimos 5 minutos?” restringe esse intervalo a seus cinco minutos finais. Pedidos que o ampliariam exigem nova pesquisa explícita. Filtros de período da interface intersectam a janela; interseção vazia não executa pesquisa ampliada.

## Interpretação complementar, privacidade e custo

Um complemento explicativo ambíguo pode usar uma única interpretação estruturada pela OpenAI, somente depois da checagem de acesso/saldo. O vocabulário permitido é restrito a pedidos de explicação; condições novas não podem desaparecer ao canonicalizar a intenção. O esquema estrito não admite SQL, datas, IDs de organização, filtros novos ou fatos. Limites: 500 tokens de saída, timeout de 5 segundos, zero retries, `store: false` e sinal global de cancelamento.

A chamada recebe a pergunta redigida, tipos de operações e apenas nomes pertinentes de câmeras; não recebe conteúdo anterior, resumos de acontecimentos, imagens ou vídeos. URLs, e-mails, IPs e padrões de chaves são omitidos. O modelo pode ordenar blocos explicativos; o servidor escreve o conteúdo usando somente os resultados autorizados. Standard mantém nano; VIP mantém Luna conforme a política vigente. Nenhuma segunda chamada para geração livre de fatos foi adicionada.

Caminhos determinísticos têm custo adicional de OpenAI de US$ 0. Interpretações ambíguas têm custo conforme modelo/tokens configurados, sem estimativa extrapolada de dados sintéticos. Tokens do fallback são registrados de forma agregada, sem texto bruto. Uma interpretação que termina em esclarecimento pode ter custo de provedor, mas não desconta uma interação concluída. Não foram realizadas chamadas pagas nesta validação.

## Franquia e erros

Planejamento, validação de escopo e esclarecimento acontecem antes da criação/reserva de mensagem. Falhas durante execução removem apenas a mensagem própria desta tentativa, acionando o mecanismo canônico de liberação da reserva, com retry limitado. Respostas só são debitadas após inserção concluída do assistente. Falha de metadata pós-conclusão não apaga a resposta nem a converte em erro. Payload de erro de RPC nunca é tratado como ausência de acontecimentos.

Standard e VIP compartilham mensagens de erro seguras para contexto, sessão, filtros e capacidade. A pergunta é preservada para reenvio. Não há exposição de erro SQL bruto ao usuário. O limitador canônico continua ativo, inclusive para pedidos de esclarecimento.

## Validação reproduzível

- Node 22: `npm run check`, `npm test`, `npm run build`.
- Testes de regressão: `test/assistant-followup-v3.test.ts` e `test/assistant-followup-provider.test.ts`. O SDK substituto é sintético, sem implementação de rede; cobre intenção estruturada, indisponibilidade, saldo, privacidade e rejeição de filtros/períodos extras.
- Plataforma real **local e isolada**: `work/native-venv/bin/python scripts/validate-assistant-integrated-local-v3.py --input work --https-checkpoint`, com exportações locais somente de catálogo e políticas. PostgreSQL 17/pgvector, GoTrue, PostgREST, Storage privado e dois runtimes Next. O harness recusa colisões, remove seus recursos/credenciais e nunca aceita DSN remoto.
- Smoke Standard/VIP: resumo de 30 minutos → detalhe → câmera; janela exata, evidências, quatro débitos para quatro respostas concluídas incluindo refinamento de cinco minutos; rejeição de câmera qualificada, contexto ausente, câmera/thread externos e AAL1, sem débitos adicionais; rate limit preservado. Suites existentes cobrem banco com 153/156 migrations, cookies SSR/refresh real, TLS local, objetos privados, assinatura/revogação, fallback lexical e retenção.
- Revisão independente somente de leitura: bloqueadores de qualificadores ignorados e período novo foram reproduzidos, corrigidos e retestados.

## Limites e publicação

TLS loopback e cookies locais não comprovam enforcement de SameSite no navegador nos domínios canônicos, nem substituem smoke autenticado no deploy Vercel. As versões dos serviços locais são fixadas; não reproduzem toda a infraestrutura hospedada. URLs privadas assinadas continuam bearer até seu TTL limitado. Não há chave do provedor disponível neste runtime, portanto chamadas pagas reais não foram usadas.

Nenhuma migration, flag, worker, backfill, variável de produção, configuração de suporte ou arquivo do Agent 1.0.3 foi alterado. O ajuste do texto corrompido e a remoção da navegação de cards VIP publicados anteriormente continuam preservados. A issue #5 permanece aberta para os checkpoints operacionais de ativação.

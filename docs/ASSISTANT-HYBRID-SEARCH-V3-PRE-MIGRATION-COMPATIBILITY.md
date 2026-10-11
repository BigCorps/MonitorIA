# PR #8 — compatibilidade antes das migrations

Continuação no branch `fix/assistant-v3-integrated-validation`, base aprovada `2777831ad7e5100bec61c2c46e3ae2abaf23c4aa`; main permanece `06b2363d0bec36b55be7d37d53d890c3381f250a`. Responde à [revisão do proprietário](https://github.com/BigCorps/MonitorIA/pull/8#pullrequestreview-5483346439) e ao [diagnóstico da issue #5](https://github.com/BigCorps/MonitorIA/issues/5#issuecomment-6109169985).

## Comportamento durante a transição

O banco antigo já possui `assistant_structured_event_search_v3` para filtros estruturados, mas ela **não aceita assunto textual**. A nova `assistant_hybrid_event_search_v3` só existe depois do bundle pendente. O smoke anterior instalava esse bundle antes de consultar: não comprovava a fase pré-migration.

| Pesquisa, flags OFF | Schema antigo (153) | Schema instalado (156) |
|---|---|---|
| Texto com organização/câmera/local/período | Motor lexical existente | Mesmo motor lexical |
| Filtros estruturados sem assunto adicional | RPC estruturada canônica existente | Mesma RPC estruturada |
| Texto + idade/zona/tipo/fechamento | Indisponibilidade específica se RPC qualificada ausente | Recuperação lexical qualificada, vetor nulo, todos os filtros |

Não há interseção de listas top-k, remoção do texto, descarte de filtros, tentativa sem restrições ou inferência visual por menção textual. O banco antigo não ganha uma capacidade que ele não consegue representar. A requisição verifica a capacidade pelo resultado da RPC, sem criar dependência de uma nova função de diagnóstico, cache global ou migração automática.

Somente `PGRST202` da chamada qualificada é identificado como ausência/assinatura indisponível. `42883` exige que a mensagem identifique exatamente a função solicitada; função interna ausente, autorização `42501`, JWT inválido, timeout, rede e cancelamento não são reclassificados como essa capacidade ausente.

A API responde **503 específico**, `Cache-Control: no-store`, código `assistant_scoped_search_unavailable`, sem evidências nem mensagem parcial. A interface preserva a pergunta e mostra: “A pesquisa com esse assunto e esses filtros está temporariamente indisponível. Tente novamente mais tarde.” Nenhum nome de função, migration, SQL ou texto privado entra na mensagem de erro/log de diagnóstico. Não é resposta de zero acontecimentos.

Se uma pergunta composta recuperou a primeira cláusula antes de descobrir a incompatibilidade, a requisição inteira falha: não responde só à parte atendida. O registro provisório da pergunta e eventual thread nova são removidos; uma conversa existente e suas mensagens anteriores são preservadas.

## Validação reproduzível

O harness `scripts/validate-assistant-integrated-local-v3.py --input work` agora restaura o catálogo observado com **153 migrations**, Auth/PostgREST/Storage reais, cria os tenants/eventos/PNG sintéticos e executa o app com flags OFF. Antes de qualquer migration local, `compatibility-checks.ts old` verifica:

- Resposta real `PGRST202` para a função inexistente.
- Lexical simples/frase exata e filtros de criança/adulto anteriormente suportados.
- RPC estruturada existente com organização, câmera, local, período, zona, tipo, fechamento e idade simultâneos.
- Consulta qualificada e pergunta composta recusadas de forma específica, sem evidências, sem persistir resposta parcial/thread nova.
- Conversa existente preservada após a recusa; MFA não tratado como falta de capacidade.

Somente depois instala o bundle **no socket local descartável**, confirma histórico156 e controles OFF, recarrega o cache PostgREST e executa `compatibility-checks.ts v3` com as mesmas restrições. O caso com todas as restrições retorna exclusivamente o evento esperado. Em seguida repete as 138 verificações integradas anteriores. Rede interna sem egress, chave de provedor explicitamente vazia, zero chamadas pagas. Cleanup remove credenciais e containers próprios.

Os testes unitários exercitam PGRST202, 42883 da função alvo, banco instalado, ausência de fallback ampliado, autorização, JWT, timeout, dependência interna ausente, rede e cancelamento. Revisão independente somente leitura aprovou o diff e executou os quatro testes de executor. Resultados finais estão nos artefatos `benchmarks/assistant-v3-pre-migration-*.json`.

Resultados: **634 testes**, check, build web Node22 e `git diff --check` aprovados. **192 verificações reais**: [30 no banco antigo](benchmarks/assistant-v3-pre-migration-old.json), [24 no banco instalado](benchmarks/assistant-v3-pre-migration-v3.json) e 138 verificações anteriores repetidas. [Resumo da rodada](benchmarks/assistant-v3-pre-migration-summary.json). Credenciais temporárias e containers próprios removidos. A revisão independente aprovou a implementação e os testes dirigidos.

## Operação e limites

Nenhuma migration ou variável de produção alterada; hashes das três pendentes permanecem os de `2777831`. Sem backfill, ativação, deploy manual, merge, mudanças no Agent 1.0.3, main ou staging. O erro temporário é uma limitação explícita da nova combinação no banco antigo; não é um novo motor de pesquisa ou uma perda silenciosa de precisão/recall.

Esta correção resolve o gate de compatibilidade de código antes do merge. Continuam os checkpoints e autorizações operacionais em [validação v2](ASSISTANT-HYBRID-SEARCH-V3-V2-FOLLOWUP.md): HTTPS/cookies de domínio, drift/histórico/backup/locks, bundle 153→156, worker/segredos/orçamento, backfill retido, habilitação por elegibilidade e canário/rollback. O teste local não prova que o banco hospedado foi atualizado ou que a pesquisa foi ativada.

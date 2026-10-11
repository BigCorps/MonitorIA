> Atualização corretiva da PR #8: [compatibilidade pré-migration](ASSISTANT-HYBRID-SEARCH-V3-PRE-MIGRATION-COMPATIBILITY.md). Consultas qualificadas têm resposta específica segura quando a nova RPC ainda não existe; o harness agora testa os dois estados. Métricas de embeddings abaixo não foram alteradas.

# Pesquisa IA 3.0 — validação v2 e smoke real da issue #5

Base: `main` `06b2363d0bec36b55be7d37d53d890c3381f250a`. Continuação corretiva; não houve chamada paga, migration/backfill/ativação/deploy manual em produção. Flags permanecem OFF. Agent 1.0.3, main e staging preservados.

## Qualidade e teto de recuperação

Fonte: Actions **38103513832**, artefato `embedding-real-eval.json`, reproduzido sem alterar respostas esperadas em [resultado original](benchmarks/assistant-embedding-real-v2-results.json). SHA256 JSON `09f378e9b12ed10f8e78e7fc3706ac6d02f03dfeb89a94736392bb3febec6e58`; ZIP `5e7401a900bf743707904ad95c6a46f681dfa03b7c4fd5a2535c93e360f5b390`.

Modelo `text-embedding-3-small`, 768 dimensões, versão textual 2; 32 cenas/64 perguntas exclusivamente sintéticas. Threshold 0,35:

| Métrica | Calibração | Holdout | Total |
|---|---:|---:|---:|
| Precisão original | 19/20 (95%) | 38/38 (100%) | 57/58 (98,28%) |
| Recall integral projetável | 19/19 (100%) | 38/48 (79,17%) | 57/67 (85,07%) |
| Recall global, incluindo não projetáveis | 19/28 (67,86%) | 38/51 (74,51%) | 57/79 (72,15%) |
| Recall alcançável com top5 (adicional) | 19/19 (100%) | 38/40 (95%) | 57/59 (96,61%) |

39/64 perguntas têm projeção segura; as demais preservam recuperação lexical. As listas de objeto presente (7 esperados) e adultos (11) tornam oito omissões inevitáveis no holdout top5. Seu teto integral é 40/48 (83,33%). O indicador alcançável não substitui recall integral nem reclassifica golds. Contagens de acontecimentos nunca derivam de top-k. A interface limita evidências exibidas a quatro; limites internos por operação e hidratação são distintos.

**Carro na entrada:** o gold `car` descreve “entrou na área”, sem afirmar localização na entrada. Mantido gold original e guard de localização; as duas omissões restantes são documentadas como ambiguidade da anotação, sem equiparar ação a local.

**Caixa retirada:** excluída semanticamente de presença de objeto/pacote localizado, salvo pedido explícito de retirada. SQL e TypeScript usam o mesmo guard, antes do ranking; projeção, distâncias e versão permanecem iguais. O replay offline dos vetores originais remove apenas `box-removed` da lista de três resultados de “caixa no balcão”, portanto não requer refill de top5. Precisão no corpus fixo fica **57/57 (100%)**, recall integral **57/67 inalterado**, holdout **38/48 inalterado**, zero falso positivo em perguntas negativas originais. Isso não é experimento novo, demonstração fim a fim com embeddings nem garantia de precisão de produção. @12 não é inferível do artefato top5.

Reprodução sem API: `npx tsx scripts/report-assistant-embedding-v2-topk.ts docs/benchmarks/assistant-embedding-real-v2-results.json`. [Relatório completo](benchmarks/assistant-embedding-real-v2-topk-report.json). Um experimento futuro compara top5/top12 com os mesmos golds; `--plan` estima 152 textos únicos, 4.421 tokens conservadores, US$ 0,00008842. Só executar com autorização específica. Nenhum texto livre de cliente é enviado: somente vocabulário controlado seguro.

## Correções decorrentes da integração real

- Resultado lexical com flags OFF volta a hidratar IDs de eventos de operações de busca, sem coletar IDs arbitrários. Consultas textuais qualificadas por idade/zona usam a RPC híbrida **sem vetor**, mantendo texto e todos os filtros; RPC ausente falha segura, sem busca ampliada.
- Planner preserva assuntos desconhecidos, frases entre aspas, negativas simples, assuntos compostos, filtros de idade e datas por cláusula. Palavras de idade/câmera dentro de aspas são texto, não classificação. Negação não delimitada de várias palavras e atenção qualificada que não cabe no sentinel canônico recebem erro seguro, em vez de descarte silencioso.
- Hidratação revalida eventos/assets pelo cliente RLS da sessão, sem fallback admin. Storage broker revalida evento, organização, exclusão e retenção antes de assinar, com TTL mínimo entre asset/evento, limitado a 300s.
- Policy Storage restritiva exige MFA e retenção para os três buckets de evidências e bloqueia assinatura direta pelo usuário com TTL arbitrário; o broker autorizado continua assinando. URLs bearer já emitidas permanecem utilizáveis até seu TTL, inclusive após revogação; não existe revogação instantânea.
- A função canônica de resumo tinha coluna duplicada `vehicle_instance_id`; corrigida **somente na migration pendente**, preservando campos/semântica, exigindo acesso/MFA e eventos retidos. Nenhuma migration histórica alterada.

## Validação reproduzida

[Smoke real e reprodução](ASSISTANT-HYBRID-SEARCH-V3-INTEGRATED-SMOKE.md): PostgreSQL 17/pgvector, Auth/TOTP real, PostgREST, Storage privado e duas aplicações Next reais, rede interna sem egress, cookies SDK SSR, PNG sintético. Relatórios redigidos em `benchmarks/assistant-v3-v2-integrated-*.json`.

[Validação nativa](benchmarks/assistant-v3-v2-followup-native-results.json): reconciliação do catálogo public/private, histórico 153 → 156 somente local, transação atômica e rollback sob falha tardia, RLS/MFA, triggers reais de headline/hash, tipos, concorrência de workers, leases/CAS, orçamento, retenção, exclusão e guard semântico. Sem HNSW. Histórico remoto e ausência das três pendentes reconfirmados; catálogo reutiliza captura anterior, não recaptura completa atual.

Check, **632 testes** (zero falhas), build web Node22, **138 verificações reais** (44 integrado +28 Storage +38 lexical/resumo/fallback +28 retenção) e `git diff --check` passaram. Cleanup de credenciais/processos/containers próprios confirmado; [resumo](benchmarks/assistant-v3-v2-validation-summary.json).

Latência HTTP lexical local: **p50 156,05ms /p95 194,52ms**, 24 amostras na execução final; não é SLA nem medição de carga de produção. A carga anterior com 4.009 vetores está documentada no relatório histórico de correção semântica; não foi apresentada como medição nova. No experimento v2 real já executado, latência de embedding p50 197,14ms/p95 476,23ms (20 amostras); manter timeout 1s e fallback seguro, sem extrapolar cauda de produção.

Custo desta rodada: **US$ 0** em APIs pagas. Experimento v2 anterior: 30 requisições/1.091 tokens/US$ 0,00002182. Produção depende do volume retido, entradas e orçamento durável configurado; não há autorização para gasto irrestrito.

## Revisão independente

Revisor separado, somente leitura, aprovou matemática do replay/top5, guards SQL/TypeScript, MFA/Storage/TTL, hidratação RLS e isolamento/cleanup do harness. Seus repros de descarte de cláusulas e qualificador de entrega/atenção foram corrigidos; 37 testes dirigidos executados independentemente passaram. Atenção qualificada não representável é rejeitada explicitamente, preservando o pedido em vez de responder só à outra cláusula.

## Bloqueadores efetivos para ativação

1. Aprovar/mergear esta correção e conferir checks do mesmo SHA. Validação sintética atual permite propor piloto controlado em 0,35; não é exigida nova chamada paga nesta rodada. A amostra pequena e anotação ambígua permanecem riscos monitorados.
2. Aprovação operacional específica para bundle das **três migrations pendentes**, worker/agendamento/segredos, orçamento, backfill somente dentro da retenção e ativação. Conferir novamente histórico 153, drift e [hashes](benchmarks/assistant-hybrid-v3-semantic-v2-migration-hashes.json) antes de qualquer escrita. Não usar replay/db push cego dos arquivos divergentes do histórico. Preparador gera bundle/revisão, não aplica.
3. Pré-flight de Storage: confirmar helper `storage.allow_any_operation(text[])`, grants de policy DDL `supautils.policy_grants`, policies/ACL e uso do broker. PostgreSQL local sem Supautils recebeu membership LOCAL temporária do owner apenas para DDL, revogada antes dos testes; isso não autoriza enfraquecer ACL em produção. Planejar janela/lock_timeout e rollback para AccessExclusiveLock em events; tempo local com fixtures não estima DDL real.
4. Checkpoint em domínio HTTPS autorizado com dados sintéticos: navegador Standard/VIP, Secure/SameSite/domínio de cookies, MFA/refresh e evidências. Loopback HTTP valida SSR real mas não estes atributos de navegador/domínio. Serviços locais são releases fixadas, não cópia exata da plataforma hospedada; PG17.10 local versus17.6 remoto/ICU distinto.
5. Após autorização, configurar limites de custo/lote/retenção, aplicar bundle atomicamente, registrar histórico 156, agendar worker, validar idempotência e backfill limitado; só então habilitar pesquisa/enrollment para elegíveis segundo contrato canônico. Inclusão automática para futuros elegíveis está implementada, não deve ser substituída por liberação global sem elegibilidade.
6. Verificação pós-ativação autorizada de isolamento/MFA/Storage, cobertura, backlog, custos, fallback e p50/p95 para Emerson e organização sintética futura elegível. Rollback imediato: desligar hybrid/worker/backfill/enrollment conforme revisão operacional, preservar motor lexical e não remover histórico aplicado. Nenhum teste de cliente real como corpus.

Não restam experimentos pagos ou smoke local por executar para esta rodada após os relatórios aprovados. Restam revisão/merge, checkpoint HTTPS e ações operacionais explicitamente autorizadas. Isso não declara produção ativada.

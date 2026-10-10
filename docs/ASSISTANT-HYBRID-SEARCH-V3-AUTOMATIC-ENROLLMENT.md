> Correção vigente da issue #5: [precisão semântica v2](ASSISTANT-HYBRID-SEARCH-V3-SEMANTIC-CORRECTION.md) e [smoke integrado](ASSISTANT-HYBRID-SEARCH-V3-INTEGRATED-SMOKE.md). Experimento real v1 executado, mas reprovado em precisão; calibração v2 e smoke real pendentes. Usar os novos hashes das três migrations ainda não aplicadas, versão textual 2. Resultados anteriores abaixo são históricos e não aprovam ativação.

# Pesquisa IA 3.0 — inclusão automática e conclusão da issue #5

Base revisada: `b3af7c73d6a067e4622bc950f42c77642b03615a`, após merge da PR #4.
Esta entrega implementa inclusão automática; não registra ativação em produção.

## Elegibilidade e segurança

`private.assistant_service_access_allowed` permanece a fonte canônica da
elegibilidade: Standard, VIP, trial em exploração, concessões manuais e política
legada explícita. Não se duplica a lógica comercial nem se confunde saldo de
quota com direito ao serviço. Assinaturas canceladas permanecem elegíveis somente
quando as regras existentes de período/grace permitirem.

A nova política `automatic_enrollment` começa OFF. Quando autorizada, elimina a
necessidade de cadastrar cada nova organização em duas allowlists. A preferência
privada por organização permite opt-out administrativo. Nenhum usuário recebe
permissão de escrever esses controles. A allowlist permanece útil para canário.

A consulta verifica elegibilidade por RPC autenticada com membership/MCP e MFA.
Uma organização não autorizada continua na busca anterior; erro de autorização
ou falha inesperada da RPC não é convertido em ausência de resultados. Antes de
instalar a RPC, sua ausência retorna ao fluxo anterior. Com a flag global OFF,
não ocorre essa chamada adicional.

Triggers enfileiram novos acontecimentos elegíveis. Claim e publicação do vetor
reavaliam elegibilidade; acontecimentos antigos só entram por backfill explícito.
Retenção, CAS, leases e orçamento global continuam obrigatórios. Falta da chave
OpenAI interrompe o worker antes de claim/reserva. O orçamento diário inicial é
100.000 tokens reservados, não 100.000 por cliente (US$ 0,002 em embeddings ao
preço de US$ 0,02/milhão, sem incluir outras chamadas ou infraestrutura).

O lock compartilhado de controle protege o desligamento global na publicação.
Revogação comercial/opt-out concorrente usa o snapshot SQL; não há garantia de
revogação linearizável de uma operação já iniciada. Novas consultas, claims e
publicações reavaliam a política. Não usar essa elegibilidade como substituto da
autorização de evidências: RLS/MFA e isolamento continuam independentes.

## Validação reproduzível

`docs/benchmarks/assistant-hybrid-v3-automatic-enrollment-results.json` registra
PostgreSQL 17.10/pgvector 0.8.2 isolado, reconstruído do catálogo observado, sem
copiar dados de clientes. Sem divergências nos objetos públicos/privados
comparados. Produção observada é PG 17.6; ICU local 153.120 versus remoto 153.121.

O bundle de três migrations passou aplicação/rollback atômico com falha injetada,
locks, concorrência entre workers, expiração, exclusões, RLS/MFA, gatilhos reais,
36 perguntas estruturadas e HTTP PostgREST com JWTs sintéticos. A matriz adicional
cobre onboarding/trial, Standard, VIP, cancelamento, grace, opt-out e isolamento.
Também passaram check, 552 testes e build web; revisão crítica independente não
identificou bloqueador de segurança.

A elegibilidade adiciona uma RPC por requisição habilitada, dentro do deadline
existente. As medições antigas de duas RPCs não medem esse percurso completo.
Latência p50/p95 do novo percurso e calibração semântica real ainda precisam ser
medidas no runtime autorizado; não inferir valores de produção desses testes.

## Experimento real autorizado

O proprietário escolheu GitHub Actions com o secret existente `OPENAI_API_KEY`.
`assistant-synthetic-embedding-eval.yml` é somente manual, sem schedule ou
execução em PR, e usa o corpus fixo sintético de 16 cenas/20 perguntas. O script
limita o gasto a US$ 0,01 e publica somente métricas sintéticas, não logs brutos
do provedor. Não exporta a chave nem chama Supabase.

O workflow precisa existir na branch padrão para aceitar `workflow_dispatch`;
depois disso pode ser executado contra o SHA revisado. Não executar workers ou
workflows nativos para esse teste. Se o secret não estiver vinculado ao runtime,
o job falha antes da chamada paga. O ambiente Codex atual não tem segredos e sua
política bloqueia `api.openai.com`. Nenhum experimento real foi executado nesta
validação; threshold 0,35 e timeout de embedding de 1 segundo ainda não estão
calibrados com o provedor real.

## Revisão operacional antes da produção

1. Rever código e resultados sintéticos; obter autorização operacional específica
   para schema, worker, backfill e flags. Não usar dados de clientes como teste.
2. Revalidar histórico remoto: 153 registros, fingerprint
   `bd5a8c218e2171af91dcfe36f1744a4f`. Divergência exige nova reconciliação.
3. Gerar offline o bundle com `prepare-assistant-search-v3-activation.py`: aplicar
   atomicamente `20261010190245_assistant_hybrid_search_v3.sql`,
   `20261010210302_assistant_search_v3_activation_guards.sql` e
   `20261010220258_assistant_search_v3_automatic_enrollment.sql`, com os três
   registros canônicos. Histórico esperado 156; não usar `db push` ou três
   chamadas MCP com versões geradas automaticamente. Não editar migrations antigas.
4. Conferir backup/PITR, janela de manutenção, locks e hashes. Bundle usa
   lock_timeout de 2 s e statement_timeout de 120 s; alteração de `events` exige
   AccessExclusiveLock. Medição isolada com schema vazio não estima duração real.
5. Validar sessão SSR Standard/VIP, renovação de cookies, emissão/MFA real e
   evidência Storage assinada com contas/imagens sintéticas em ambiente aprovado.
   JWTs locais/PostgREST não substituem esse teste integrado.
6. Autorizar canário: controle de indexação ON somente para organizações aprovadas,
   `automatic_enrollment=false`, orçamento limitado, chave existente no runtime,
   cron secret e variável de aprovação do scheduler. Conferir worker antes de
   backfill limitado aos acontecimentos ainda retidos. Novos eventos são automáticos.
7. Conferir cobertura, filas, custos, latência e falhas. Habilitar busca do canário
   por flag/allowlist somente após validar vetores e evidências.
8. Após revisão do canário, autorizar política automática: controle
   `automatic_enrollment=true`, flag global de busca ON e
   `MONITORIA_ASSISTANT_HYBRID_V3_ROLLOUT=automatic`. Organizações futuras elegíveis
   entram sem cadastro manual de UUID; cancelamentos/opt-out são reavaliados.
9. Rollback imediato: flag global de busca OFF, controle de processamento OFF,
   backfill OFF e scheduler não aprovado. Manter schema aditivo/histórico; não
   remover tabelas ou apagar dados em emergência. A pesquisa anterior permanece.

`assistant-search-v3-health.sql` é leitura somente e pressupõe as três migrations.
Registrar separadamente código implantado, schema aplicado, worker agendado,
vetores presentes e consulta híbrida habilitada. A issue #5 só deve ser encerrada
quando o funcionamento real e essas verificações estiverem comprovados.

Nada nesta entrega aplica migration, executa backfill, habilita flags, modifica
Vercel ou altera Agent 1.0.3, main ou staging.

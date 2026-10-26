# Piloto Ling nas imagens VIP — estado em 26/10/2026

Autorizado pelo responsável para dados reais. Seletor Production:
`MONITORIA_VIP_VISION_MODEL=inclusionAI/Ling-3.0-flash-VL`;
credencial existente `DEEPINFRA_API_KEY`.
Somente visão VIP (inclui perfil inicial). Standard permanece Nano; Pesquisa IA
permanece na política OpenAI existente. Nenhuma mudança de Agent, captura,
retenção, qualidade das imagens, planos ou seleção de quadros nesta entrega.

## Contrato e preço

Ling usa Chat Completions DeepInfra com JSON schema estrito, reasoning_effort none,
180s na primária / 90s no verificador, sem retries SDK. AbortController limita
inclusive a leitura do stream; o iterador é checado após abort silencioso.
Saída máxima entre 6000 e 8192 tokens. Só usage efetivo é contabilizado.
Tarifa normal USD/M: .06 entrada, .012 entrada em cache, .18 saída.
Sem Priority, GPU dedicada ou retenção paga de cache.

Regras Ling eliminam negações explícitas como eventos e marcam revisão. Isso
não comprova qualidade visual; conferir evidências, direção, oclusões e avisos.
JSON só é aceito completo, finish=stop, usage e contrato válidos.
Uma verificação que falha preserva a primária: verified=false,
requiresReview=true, verification_provider_failed. A falha é salva no checkpoint
antes da contabilidade auxiliar para evitar nova inferência em retry de banco.

## Cache e diagnóstico

Instruções/perfil estável em system; evento, roteamento e imagens em user.
Chave hash de organização/câmera/versão/prefixo. Não contém credenciais.
Só cachedInputTokens comprova cache hit; a chave enviada não comprova economia.
Cache pode expirar entre períodos sem movimento.

provider_timings no ledger/model_chain registra streamed, timeToFirstChunkMs,
timeToFirstTokenMs (primeiro conteúdo da resposta), receivedCharacters e
receivedReasoningCharacters. Nunca guarda texto parcial/raciocínio privado.
Raciocínio recebido apesar de none será visível em contadores e usage.
Telemetria ausente em registros antigos não significa ausência de primeiro token.

## Recuperação durável e pausa compartilhada

Retry após falha DeepInfra usa a política VIP OpenAI (Luna), sem repetir Ling.
O claim limpa event_ingestions.last_error; ler analysis_jobs.last_error.
Checkpoint existente é reutilizado antes de qualquer nova decisão/inferência.
Recovery só começa novos recibos nos primeiros 15s da Function de 300s.

Novas chamadas generativas VIP Ling consultam um circuito em Postgres, por
organização. Três falhas primárias consecutivas dentro de cinco minutos pausam
Ling por dois minutos. Eventos nesse período usam Luna; não são descartados.
Depois, somente um evento testa Ling (lease 210s); os demais usam Luna enquanto
a prova está em andamento. Sucesso reabre o tráfego normal; falha renova a pausa.
Probe expirada recebe mais dois minutos de pausa; gerações invalidam resultados
atrasados. Permits consumidos uma vez tornam settlement idempotente.
Falhas de verificador não acionam esse circuito de primárias.
Chamadas já em andamento ao abrir o circuito não são canceladas.

RPCs têm prazo de 3s. Se o controle estiver indisponível, mantém-se o caminho
anterior com Ling/retry durável; indisponibilidade do controle fica registrada.
Falha ao registrar saúde não transforma uma inferência válida em nova chamada.
Circuito não é consultado por Standard, rotas determinísticas, retries Luna,
checkpoints já pagos ou perfil inicial. Tabelas privadas/RLS; RPCs service_role.

Luna recupera com uma primária de até 120s, saída máxima ao menos 8192,
sem retry de truncamento ou verificador. Se verificação seria necessária, marca
requiresReview e recovery_primary_without_verification. Não alegar equivalência
de qualidade sem revisar esses casos. Modelo/provider reais ficam registrados.
Metadata: recovery_fallback, recovery_reason (previous_provider_failure,
provider_cooldown, provider_probe_inflight) e provider_circuit. Checkpoints e
reparo pós-commit preservam esses campos. Pausa não equivale a economia garantida:
medir quantas chamadas foram ao Luna e o custo completo, inclusive falhas.

## Medição e testes de 27/10

`VISION_AB_TEST_ENABLED=false`; `MONITORIA_DEEPINFRA_EVAL_RUN=disabled`.
Sem A/B contínuo nem avaliação paga em postbuild. Reutilizar a avaliação isolada
existente quando houver um candidato concreto; não instalar outro gateway.

Relatório read-only: `docs/operations/sql/vip-ling-live-validation.sql`.
Coorte iniciada às 09:00 de São Paulo (12:00Z), com todas as tentativas associadas
a cada job; separar câmeras/providers/recuperação. Custo por 1000 jobs concluídos
inclui falhas conhecidas e mostra pendências/ausência de ledger. SUM é custo
conhecido; timeout sem usage/id custa NULL e exige conciliação DeepInfra.
Não contar falhas desconhecidas como grátis nem comparar eventos diferentes
como se fossem um benchmark pareado. Qualidade: `VIP-VISION-QUALITY-GATE.md`.

Validação desta entrega: testes TS/HTTP mock (sem chamadas pagas), TypeScript,
`test/sql/ling-circuit.sql` em transação com rollback, teste de duas sessões
para probe única e permissões restritas. Fixtures privadas limpas antes do deploy.
Ainda não valida estabilidade ou economia de tráfego real amanhã.

## Reversão

Circuito apenas: `MONITORIA_LING_CIRCUIT_ENABLED=false` + novo deploy.
Piloto todo: remover seletor de visão VIP + deploy para voltar à política Luna.
Migration 20261026225705 é aditiva; não apagar/reaplicar nem remover histórico.
Não remover chaves ou reprocessar acontecimentos para reverter.

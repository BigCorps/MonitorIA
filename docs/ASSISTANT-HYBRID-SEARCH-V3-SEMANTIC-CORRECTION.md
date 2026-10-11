> Estado atual da issue #5: [validação v2 e smoke real](ASSISTANT-HYBRID-SEARCH-V3-V2-FOLLOWUP.md). Calibração v2 real e smoke local real concluídos; hashes/procedimento atuais nesse relatório. Resultados e pendências descritos abaixo são o registro histórico da rodada anterior, não o status atual nem autorização de produção.

# Issue #5 — correção de precisão semântica

Base revisada: main `b4bf229badfd7eb56a303b36159cc4344a85cbe2`. Flags permanecem OFF. Nenhuma chamada paga adicional, migration, backfill, configuração ou deploy manual em produção foi executado nesta correção.

## Diagnóstico real, não simulado

Actions [38092106914](https://github.com/BigCorps/MonitorIA/actions/runs/38092106914): `text-embedding-3-small`, 768 dimensões, 16 cenas/20 perguntas sintéticas, 538 tokens, US$ 0,00001076. O artefato original está em `benchmarks/assistant-embedding-real-v1-results.json`. ZIP original SHA256: `731f3a9b772364cc35d253ea6904e96f1ff73e21fc5e641bcd7593bd5a636cfc`.

| Threshold v1 | Precisão | Recuperação elegível | Falsos positivos |
|---|---:|---:|---:|
| 0,20 | 72,22% | 76,47% | 5 |
| 0,25 | 51,61% | 94,12% | 15 |
| 0,30 | 39,53% | 100% | 26 |
| 0,35 | 27,42% | 100% | 45 |

A 0,35 ocorreram também cinco falsos positivos em perguntas sem resposta esperada. A projeção antiga colapsava carro/moto em veículo e descartava atributos desconhecidos. Reduzir somente o threshold sacrifica recuperação e não corrige contradições. O baseline com texto sintético livre não autoriza enviar texto de clientes ao provedor.

## Contrato corrigido

- Projeção fechada compartilhada, versão textual/hash **2**. Somente palavras do catálogo fixo são enviadas à OpenAI; nomes, frases livres, locais particulares e descrições privadas não saem do backend. A pergunta original permanece internamente no PostgreSQL para validar intenção e FTS.
- Consultas com negação, frases exatas, atributos desconhecidos, nomes, quantidades ou combinação criança/adulto usam lexical. Não simplificar silenciosamente “carro vermelho” para “carro”.
- O banco deriva os conceitos da pergunta original e aceita apenas a própria consulta ou sua expansão lexical canônica. Caller não pode fornecer conceitos arbitrários nem remover atributos antes do ranking.
- Todos os conceitos devem corresponder à fonte antes da distância/RRF. Cada subtipo de veículo exige registro estruturado do mesmo subtipo; moto não é carro/bicicleta. Retirada exige tipo canônico de retirada. Entrada como ação exige tipo de entrada, diferente de localização na entrada. Cachorro/gato são separados e exigem contexto animal; instrumento genérico não significa violão.
- Criança/adulto exigem filtro estruturado, organização, evidência e confiança mínima de 0,6. Menção textual não confirma idade. Correspondência semântica continua probabilística, sem inventar detecção visual.
- Motor lexical, filtros, cobertura, contagens exatas e fallback com revalidação de acesso/MFA preservados. Restrição semântica não altera a contagem de cobertura dos vetores válidos.
- Storage rejeita evidência vencida mesmo se a limpeza estiver atrasada. URL assinada dura no máximo 300 s e nunca mais que a retenção restante; retenção nula mantém o limite existente.

## Qualidade e próximos critérios

Matriz fixa: **32 cenas/64 perguntas**, incluindo 20 de calibração anteriores e 44 novas para holdout, negações, ausência de resposta, veículos, ação/local, espécies, objetos e idade. Testes SQL/TypeScript usam vetores idênticos para provar que nem distância zero supera filtros. Isso valida regras, não relevância do modelo real.

O replay censurado do artefato antigo, após os guardas novos, produz em 0,35 precisão 100% e recuperação elegível 100%, mas apenas 14 perguntas elegíveis e recuperação semântica global **66,67%**, com oito positivos fora da etapa semântica. O arquivo `benchmarks/assistant-embedding-v2-censored-diagnostic.json` registra todos os denominadores. Apenas top-5 antigo está disponível; vetores v2 serão diferentes. **Não é validação do threshold v2 nem medição end-to-end do fallback lexical.**

0,35 permanece teto experimental provisório, não threshold aprovado para produção. Próximo experimento compara projeção v2 sem/com guardas, baseline exclusivamente sintético e thresholds 0,15/0,20/0,25/0,30/0,35. Relatar precisão, recuperação elegível/global, cobertura, falsos positivos, casos vazios e detalhes por pergunta nos dois grupos. Critérios propostos para piloto: precisão ≥90%, recuperação elegível ≥85%, zero falso positivo nos casos sem resposta e zero contradição adversarial; avaliar ambos conjuntamente. Esses critérios são propostas, não resultados alcançados. O avaliador recupera top-5: perguntas com mais de cinco relevantes têm teto de recall inferior a 100%, que deve ser informado; não excluir esses relevantes nem interpretar top-5 como total. Revisar a viabilidade do gate antes da execução, sem ajustar rótulos ou denominadores para fazê-lo passar. Definir threshold na calibração e confirmar uma única vez no holdout; se falhar, não ajustar repetidamente para inflar o resultado. Rótulos sintéticos exigem revisão humana, sobretudo perguntas amplas/ambíguas; não excluir relevantes para aumentar precisão. O motor lexical deve continuar passando sua matriz independente.

Limitações conservadoras: atributo não coberto e ausência de subtipo estruturado desabilitam/limitam semântica; negação na fonte pode descartar conceitos positivos; isso pode reduzir recuperação. Explicitar falsos negativos, sem afirmar ausência de acontecimento. Não extrapolar corpus pequeno/sintético para clientes.

## Custo e execução futura

`npx tsx scripts/eval-assistant-embedding-v3-real.ts --plan` não chama API: 152 entradas únicas, 20 amostras de latência, estimativa conservadora 4.421 tokens / **US$ 0,00008842**, orçamento máximo US$ 0,01. Exige **nova autorização específica**; workflow manual requer `paid_v2_experiment_authorized=true`, secret existente e marcador `MONITORIA_SYNTHETIC_EVAL_APPROVED=issue5-v2`. Não foi disparado nesta entrega. Não enviar clientes, imagens ou corpus editável ao workflow.

Timeout de consulta permanece 1 s sem retry: experimento antigo p50 157,25 ms / p95 487,20 ms, 20 amostras, nenhuma acima de 1 s. Amostra insuficiente para SLA; medir novamente antes de ativar, preservando deadline global e fallback seguro. Não aumentar timeout apenas para esconder indisponibilidade.

## Banco, integridade e revisão

Consulta somente de metadados confirmou 153 migrations, fingerprint `bd5a8c218e2171af91dcfe36f1744a4f`, nenhuma das três pendentes aplicada. Somente estas foram revisadas: `20261010190245`, `20261010210302`, `20261010220258`. Todas usam versão 2; hashes finais em `benchmarks/assistant-hybrid-v3-semantic-v2-migration-hashes.json`. Nenhuma migration histórica aplicada foi alterada. Artefatos de ativação com hashes antigos devem ser descartados e regenerados.

Validação reproduzível isolada: PostgreSQL 17/pgvector, reconstrução do catálogo registrado (não replay cego dos 173 arquivos), RLS/MFA, ACL, dois triggers reais, locks, leases/concorrência, expiração/exclusão, rollback atômico, PostgREST e carga de aproximadamente 4 mil vetores. Relatório e EXPLAIN finais em `benchmarks/assistant-hybrid-v3-semantic-v2-native-results.json` e arquivos associados. O catálogo reutilizado foi capturado na validação anterior (sourceSha e horário preservados no relatório); apenas identidade do histórico e ausência das três pendentes foram reconfirmadas nesta rodada. Não equivale a recaptura integral do schema atual. Tempos locais não são SLA do Supabase/Vercel; não incluem latência OpenAI/rede nem RPC adicional de elegibilidade automática. Sem HNSW.

Revisão independente aprovou após quatro achados corrigidos; executou 70 testes, inclusive 64 perguntas SQL/TypeScript. Check, suíte completa e build web executados pelo construtor com Node 22. Build sem variáveis públicas falhou na pré-renderização; repetição usa exclusivamente URL loopback/chave pública sintética local, sem segredos nem alterações de ambiente em produção. O smoke de protocolo tem 34 asserções preparadas/testadas por mocks, **não substitui Auth/Storage/SSR reais**: consulte [procedimento integrado](ASSISTANT-HYBRID-SEARCH-V3-INTEGRATED-SMOKE.md).

## Sequência operacional obrigatória

1. Revisar esta PR e resultados finais; não merge automático nesta tarefa.
2. Autorizar separadamente e executar experimento v2 no SHA aprovado; publicar artefato e decisão conjunta precisão/recuperação/threshold. Falha bloqueia ativação.
3. Executar smoke real local Standard/VIP, Auth, MFA, SSR e Storage; confirmar cookies no navegador. Não usar clientes nem produção como teste.
4. Revalidar histórico remoto e hashes. Se alguma pendente já tiver sido aplicada com versão antiga, **parar e criar migration nova**, nunca reescrever histórico aplicado.
5. Apresentar/aprovar revisão operacional específica. Gerar `scripts/prepare-assistant-search-v3-activation.py --output work/activation-reviewed`; aplicar bundle transacional 153→156 somente após autorização. Não usar `supabase db push` dos arquivos divergentes.
6. Configurar worker/agendamento e orçamento aprovados; backfill separado, limitado à retenção/organização autorizada, publicação versão 2. Novos eventos seguem a fila idempotente.
7. Habilitar somente organização autorizada, verificar MFA/evidências/isolamento/custos/latência e observar falsos positivos. Rollback imediato desliga híbrida/worker/backfill e conserva lexical; schema aditivo não exige apagar histórico. Nunca publicar versões mistas.

Bloqueadores efetivos: calibração **v2** real e decisão do threshold; smoke com serviços reais/cookies; revisão de código e autorização operacional dos três SQLs/worker/backfill/flags. Código e preparação não significam ativação concluída.

## Resultado final desta rodada

Node 22: check aprovado, **622 testes / 622 aprovados / zero falhas**, build web aprovado com configuração pública sintética loopback. `git diff --check` aprovado. PostgreSQL **17.10**, pgvector 0.8.2: validação completa aprovada; nenhuma divergência do catálogo public/private reconstruído. PostgreSQL remoto observado 17.6 e versão ICU diferente (153.121 vs 153.120) continuam limitações conhecidas, além dos serviços Auth/Storage não reproduzidos.

4.009 vetores de 768 dimensões, sem ANN: probe p50/p95 15.55/18.18 ms; híbrida 19.36/21.44 ms; par lexical+semântica sem provedor/HTTP 34.89/42.64 ms. EXPLAIN da query interna: probe 17.83 ms, híbrida 16.10 ms.

| Concorrência | Pares | p50 ms | p95 ms | Erros |
|---|---:|---:|---:|---:|
| 1 | 32 | 48.77 | 57.43 | 0 |
| 2 | 32 | 47.61 | 53.79 | 0 |
| 4 | 32 | 95.55 | 162.80 | 0 |
| 8 | 32 | 183.69 | 301.31 | 0 |

Locks de DDL incluem AccessExclusiveLock em events: exigir janela/orçamento de locks; duração com schema vazio não estima DDL de produção. Timeout/cancelamento testados com recuperação da conexão, concorrência/retirada de acesso e rollback sob falha tardia aprovados. Carga local e build dividiram recursos nesta rodada; timings são observações, não comparação controlada nem promessa de produção.

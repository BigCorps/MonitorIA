# Piloto Ling nas imagens VIP — 26/10/2026

Autorizado pelo responsável para dados reais por alguns dias. Seletor Production:
MONITORIA_VIP_VISION_MODEL=inclusionAI/Ling-3.0-flash-VL; chave DEEPINFRA_API_KEY.
Somente visão VIP (inclui perfil inicial). Standard permanece Nano; Pesquisa IA
permanece na política OpenAI existente. Não altera Agent, retenção, captura,
planos, verificação seletiva ou quantidade de quadros. Sem fallback silencioso.

Ling usa Chat Completions DeepInfra, strict json_schema, reasoning_effort none,
120s/call e sem retry no SDK. Duas chamadas cabem nas rotas existentes de300s.
Saída entre6000 e8192 tokens máximos; quantidade efetiva é medida, não esse teto.
Preços Standard USD/M: .06 entrada, .012 entrada em cache, .18 saída.
Não comparar somente preço de entrada: contabilizar saída, verificações e falhas.

Regras específicas corrigem os problemas da avaliação isolada: negações não são
acontecimentos, pessoa ainda visível não saiu, pessoa movendo não é objeto movido,
veículo não é pessoa e atributos escondidos ficam unknown. Observações que começam
com negação/ausência são removidas deterministicamente e a análise pede revisão.
Isso não comprova precisão: comparar descrições e evidências reais durante o piloto.

Chamadas pagas que retornam JSON inválido/truncado carregam usage para o processor,
registrado como vision_failed_response e deduplicado por response_id. Timeout sem
usage continua exigindo conciliação na DeepInfra. Se um verificador falhar após
uma primária paga ainda sem checkpoint, pode faltar essa primária no ledger;
conferir também a cobrança do fornecedor, não presumir margem mensal segura.

Comparar custo por1000acontecimentos/câmera, tokens, verificações, latência,
falhas, entradas/saídas falsas, abertura/fechamento e alertas. Os testes isolados
anteriores ficaram separados (isolated_vision_evaluation). Não há A/B contínuo.
A flag MONITORIA_DEEPINFRA_EVAL_RUN permanece disabled: sem novos testes automáticos.

Reversão: remover o seletor de visão VIP e publicar novo deploy; retorna Luna.
Chaves OpenAI e DeepInfra não precisam ser removidas para reverter.

## Recuperação e medição — 26/10

A chamada principal agora aguarda180s e a verificação90s (máximo270s de
inferência por acontecimento, dentro das rotas300s). O recovery só inicia
novos recibos nos primeiros15s da execução; os demais ficam para a próxima
invocação. Isso não descarta acontecimentos nem limita câmeras.

Falha da verificação DeepInfra preserva a primária, com verified=false,
requiresReview=true e reviewReasons=verification_provider_failed. Nenhuma
segunda IA é chamada silenciosamente. O checkpoint guarda também a falha
antes da contabilidade auxiliar; retry de persistência reutiliza a primária.

Falhas sem usage/id têm request_id local e estimated_cost_usd=NULL,
metadata.cost_unknown=true e requires_provider_reconciliation=true. Contar
essas linhas separadamente: SUM(estimated_cost_usd) é apenas custo conhecido,
nunca custo total conciliado. Falhas com usage continuam por response_id.
A ausência de cobrança retornada exige conciliação com a conta DeepInfra.

## Recuperação pelo Luna

Autorização ampliada em26/10: priorizar funcionamento e medir custos reais.
Primeira tentativa VIP continua Ling. Se uma tentativa anterior terminou em
falha DeepInfra (inclui timeout legado), a próxima tentativa durável usa a
política OpenAI VIP existente (Luna). Não faz Ling+Luna na mesma execução.
Checkpoint existente sempre é reutilizado antes de decidir nova inferência.
Modelo/provider e recovery_fallback=true ficam no ledger final, e as falhas
DeepInfra anteriores continuam separadas. Não atribuir custo Luna ao Ling.
Esse modo de recuperação usa uma primária de até120s, sem retries SDK,
retry de truncamento ou segunda chamada verificadora. Se a verificação seria
necessária, marca requiresReview e recovery_primary_without_verification.
Falhas Luna mantêm o fallback nos próximos retries e registram uso conhecido
ou custo desconhecido. Standard não ganha esse fallback.
Luna pode aumentar o custo; comparar economia efetiva incluindo recuperação.

A recuperação Luna reserva pelo menos8192 tokens de saída: o teto econômico
de2400 truncou respostas reais em20s. Esse é um teto, não consumo cobrado
antecipadamente; usage efetivo e falhas pagas permanecem contabilizados.

## Cache e diagnóstico por streaming — 26/10

Tarifa normal mantida: sem Priority, GPU dedicada ou retenção paga de cache.
VISION_AB_TEST_ENABLED=false desliga as chamadas experimentais legadas; a flag
MONITORIA_DEEPINFRA_EVAL_RUN continua disabled. Sem testes pagos em postbuild.

Ling agora recebe instruções/perfil estável em mensagem system e evento,
roteamento e imagens em mensagem user. A chave prompt_cache_key é um hash do
escopo organização/câmera/versão e prefixo; mudanças de evento não mudam a chave,
mas mudanças de perfil ou instruções mudam. routingDecision deixa o prefixo
estável e permanece integralmente no contexto variável. Não reduz quadros,
campos do contrato, recursos de análise ou qualidade das imagens.

Respostas usam streaming+include_usage; JSON só é aceito completo, finish=stop,
com usage e validação do contrato. AbortController limita o corpo inteiro180s
(primária)/90s(verificação), inclusive depois dos headers. SDK pode encerrar
iterador silenciosamente no abort, por isso há checagem explícita ao final.
Usage recebido antes de interrupção permanece contabilizado como custo conhecido.

provider_timings no ledger e model_chain registra streamed, timeToFirstTokenMs
e receivedCharacters, sem armazenar texto parcial. Em timeout, esses campos
permitem separar falta de início da resposta de geração lenta. Não inferir
cache hit pelo envio da chave: só cachedInputTokens prova o uso e a economia.
Comparar custo por acontecimento concluído, incluindo falhas e recuperação Luna.

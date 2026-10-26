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

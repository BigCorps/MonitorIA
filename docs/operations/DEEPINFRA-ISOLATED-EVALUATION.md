# Avaliação isolada DeepInfra — limite de US$0,06 de entrada

Autorizada em 26/10/2026. Não muda o modelo do monitoramento ativo.

Modelos Standard, por milhão de tokens: Gemma 3 4B (.05 entrada/.10 saída),
Ling 3.0 Flash VL (.06 entrada/.012 cache/.18 saída). Ling com reasoning none.
Quatro acontecimentos fixos da organização autorizada, Entrada e Produção,
com menor/maior movimento local do dia. Ambos recebem os mesmos quadros,
perfil histórico e contexto anterior; mode balanced. Isso não é uma amostra
estatística nem prova de precisão visual. O baseline existente é comparação,
não ground truth humano. Não há nova chamada Luna, verificador ou retry.

Execução: script postbuild somente quando VERCEL_ENV=production e
MONITORIA_DEEPINFRA_EVAL_RUN=camera-cost006-20261026. A chave existente
DEEPINFRA_API_KEY permanece exclusiva do servidor. Usar um único build
para execução, remover a flag depois. Sem flag, postbuild é no-op.
A criação atômica de um PNG de 1px no bucket privado event-keyframes,
no prefixo da organização /evaluations/<run>/claim.png, impede repetição
paga no mesmo run. Erro interrompe; não retomar automaticamente.
O build normal não falha se a avaliação falhar.

Máximo de oito chamadas, seis mil tokens de saída/call, 120s, sem retry.
Snapshots limitados a quatro JPEGs de 2MB por evento e SHA256 validado.
Os registros de avaliação entram somente em usage_events, com purpose
isolated_vision_evaluation e analysis_job_id nulo. Não escreve events,
analysis_jobs, avisos ou configurações. Sem migration ou atualização do Agent.
A saída e baseline ficam na metadata privada para revisão; não em logs.
Tokens/custo de respostas truncadas/inválidas também são registrados.
Se uma chamada falha sem usage, custo é NULL e costUnknown=true;
conciliar esses casos na DeepInfra. Não assumir custo zero.

Depois: conferir formato aceito, custo por resultado aceito, tempo e todas
as falhas. Precisão visual exige confrontar imagens e descrições; não
classificar JSON inválido como erro de percepção visual.

Fontes: https://deepinfra.com/inclusionAI/Ling-3.0-flash-VL
https://deepinfra.com/google/gemma-3-4b-it
https://docs.deepinfra.com/chat/reasoning

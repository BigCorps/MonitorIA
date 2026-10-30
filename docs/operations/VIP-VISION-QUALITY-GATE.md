# Qualidade e economia — piloto VIP

## Amanhã, 27/10, a partir de 09:00 São Paulo

1. Usar tráfego normal, sem duplicar chamadas em todos os acontecimentos.
2. Rodar o relatório SQL por câmera, incluindo falhas e recuperação. Conferir
   fila/heartbeat separadamente: ausência de evento pode ser ausência de movimento.
3. Revisar evidências de uma amostra estratificada de até 30 acontecimentos:
   entradas, saídas, atendimento, múltiplas pessoas/oclusões, sem mudança relevante,
   e estados do marcador de abertura/fechamento quando disponíveis.
4. Incluir resultados Ling, recuperação Luna e todos os casos de requiresReview
   da amostra. Não escolher apenas exemplos que deram certo. Não presumir que
   Luna é a verdade; evidência e anotação humana são a referência.
5. Registrar por caso: job, câmera, categoria, fatos observáveis, fatos afirmados,
   omissões, invenções, direção correta, marcador correto, revisão necessária.
   Não incluir nomes civis, RTSP, credenciais ou imagens em Git/logs públicos.

## Antes de mudar prompt/quantidade de imagens

Criar conjunto fixo privado com contexto/perfil/frames idênticos para baseline
atual e candidato; preservar parte não usada na otimização. A avaliação isolada
existente serve como ponto inicial, mas seu prompt legado não representa o
adaptador atual: comparar pelo adaptador de produção ou wrapper equivalente.
As skills oficiais promptfoo-provider-setup/promptfoo-evals podem orientar esse
trabalho; nenhuma dependência Promptfoo foi instalada nesta entrega.

Não reduzir teto de tokens como substituto de concisão: JSON truncado é falha.
Não descartar automaticamente quadros parecidos: uma mudança pequena pode ser
uma saída, entrega ou abertura. Não reutilizar resultado entre câmeras/locatários.

Critérios de promoção: contrato válido; nenhum novo evento crítico perdido ou
inventado na amostra; direção e marcador preservados; custo total por análise
válida inferior no conjunto pareado; latência/timeout não piores. Amostra pequena
não prova ausência de regressão, então revisar também tráfego posterior.

Avaliação paga deve ser finita, identificada à parte e sem escrever eventos,
acionar avisos ou alterar estado operacional. Falhas de custo desconhecido ficam
explicitadas. Usar revisão humana/regra determinística quando possível para não
adicionar um modelo avaliador pago a cada chamada de produção.

## Decisão após a primeira janela

- Cache útil e Ling concluindo: observar por mais horas para custo representativo.
- Sem primeiro conteúdo: investigar espera/prefill/provedor com os novos timings.
- Conteúdo inicia e não termina: avaliar geração e resposta redundante em teste.
- Luna assume com frequência: confiabilidade pode melhorar, mas a meta de custo
  não está demonstrada; não declarar piloto rentável pelo preço de entrada Ling.

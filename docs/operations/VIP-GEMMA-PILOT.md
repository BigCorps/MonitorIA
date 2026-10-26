# Piloto de imagens VIP — Gemma 3 4B / DeepInfra

Autorizado em 26/10/2026: testar Gemma somente na análise de imagens VIP.
Standard e Pesquisa IA continuam com a política OpenAI existente. Captura,
planos, verificação seletiva e retenção não mudam durante esta comparação.

## Ativação

1. Criar conta e chave em https://deepinfra.com/dash/api_keys e habilitar saldo/faturamento.
2. No projeto MonitorIA da Vercel, ambiente Production, cadastrar:
   - `DEEPINFRA_API_KEY`: chave, tipo Secret, somente servidor.
   - `MONITORIA_VIP_VISION_MODEL`: `google/gemma-3-4b-it`, tipo Config.
3. Publicar o código e validar um acontecimento real depois do deploy.

Não mudar `VISION_PROVIDER`, `OPENAI_API_KEY` ou `MONITORIA_VIP_OPENAI_MODEL`.
A variável nova seleciona Gemma apenas nas rotas de imagens de organizações
com Projeto VIP, incluindo o perfil inicial. Ela não altera o modelo de texto.
Sem a seleção explícita, o comportamento anterior é preservado.

## Contrato e custos

API: `https://api.deepinfra.com/v1/openai/chat/completions`.
Imagens continuam privadas (URLs assinadas ou base64); nunca publicar evidências.
Saída json_object com esquema explícito no prompt e validação local estrita. Não há fallback silencioso
para OpenAI: falhas seguem a fila/recovery atual. Não há retry oculto no SDK.
O teste real com chave é necessário para confirmar suporte do modelo ao esquema,
qualidade das imagens e latência; mocks não comprovam inferência real.

Registrar `provider=deepinfra`, modelo, tokens, latência e preço em cada chamada.
Tabela padrão consultada em 26/10: entrada US$0,05/M, saída US$0,10/M;
nenhum desconto de cache presumido. O relatório existente agrega o custo salvo
em `usage_events`. Não requer migration para trocar o fornecedor.

## Comparação

Após alguns dias, comparar por câmera e por mil acontecimentos: custo,
chamadas de verificação, falhas, latência, acontecimentos perdidos/inventados,
abertura/fechamento e coerência das evidências. Normalizar por atividade;
totais de dias com movimentos diferentes não bastam. Conferir os totais
estimados com a cobrança da DeepInfra. Chamadas falhas/retries podem exigir
conciliação no fornecedor, assim como no fluxo OpenAI anterior.

## Reversão

Remover `MONITORIA_VIP_VISION_MODEL` e publicar novo deployment. As imagens
VIP voltam à política OpenAI existente. Dados históricos e preços por chamada
continuam identificados por fornecedor/modelo.

Fontes: https://deepinfra.com/google/gemma-3-4b-it/api
e https://docs.deepinfra.com/chat/structured-outputs.

O piloto 12B falhou em 26/10 por timeout de 60 e 120 segundos e foi revertido.
O responsável confirmou resposta visual do 4B na demo e autorizou seu teste.
A ativação 4B exige validação real; não confundir sucesso da demo com sucesso da API.

4B: mínimo de 6000 tokens de saída para acomodar o contrato estruturado;
JSON compacto solicitado. Falhas registram somente motivo/totais, sem conteúdo.

Após truncamento confirmado em 6000 tokens com json_schema, testar json_object
com contrato completo no prompt. Saídas inválidas continuam rejeitadas localmente.

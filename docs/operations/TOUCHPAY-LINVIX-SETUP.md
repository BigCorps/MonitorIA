# Conferência de vendas por unidade

A página `/dashboard/integrations` permite ao responsável conferir os dados de um dia encerrado. A confirmação da TouchPay guarda a chave cifrada e o último resumo validado por caixa. O Linvix 1004 faz a leitura em memória. Ambas as opções começam desligadas.

## Caminho até o núcleo comum

| Etapa | TouchPay Public API v1 | Linvix 1004 |
| --- | --- | --- |
| Origem | Chave de leitura por conta, com descoberta dos pontos e seleção explícita quando houver mais de um | Excel original de um dia, com as duas abas e validação de blocos e totalizadores |
| Identidade | Organização, local, vínculo, PDV, caixa e UUID da venda. O número do PDV e o código do produto podem se repetir em contas diferentes | Organização e local escolhidos pelo administrador. O arquivo fornece faturamento, mas não identifica com segurança o estabelecimento e o terminal |
| Horário | `date` preservado como instante da transação. A correspondência com o relatório não garante que seja o instante de aprovação | `Hora` representa o pagamento na operação de referência. Confirmar essa semântica em cada implantação |
| Itens e valores | Quantidades inteiras, centavos, método quando disponível, soma das linhas pagas e originais, paginação e total por PDV | Quantidades com até três casas, preço unitário com até quatro casas, total de cada venda e do dia. Pagamento TEF único, sem devoluções, serviços ou descontos |
| Limites | Validar com o fornecedor a aprovação, a abertura, os cancelamentos totais e parciais, as revisões tardias e a expiração da chave | Descontos, serviços, devoluções, pagamentos mistos e divergências ficam para revisão. Confirmar origem e terminal fora do Excel |

Os dois adaptadores ficam antes de `src/lib/pdv-module-sales.ts`. Campos desconhecidos de cancelamento e confirmação não devem ser publicados como fatos. A conferência não grava recibos em `agent_pdv_receipts`, não vincula câmeras, não cria módulos, filas, agendamentos, assinaturas ou cortesias. O fluxo diário Onii permanece separado. Para homologar, validar a matriz fiscal e o escopo por terminal, incluindo revisão de estorno e reprocessamento idempotente. Usar a mesma gestão de recibos, clipes, zonas, contagens e evidências do núcleo comum, com a experiência do PDV Legal como referência. Exigir uma venda real com vídeo e segunda análise antes da liberação operacional.

## Preparar um ambiente de teste autorizado

1. Aplicar a migração `20261229211042_touchpay_setup.sql` apenas no ambiente autorizado. A tabela com RLS e a função aceitam somente o serviço do servidor. Conferir permissões de leitura e bloqueio das linhas de `organization_members` e `sites` para esse serviço.
2. Confirmar a origem HTTPS da API na seção Request URL de uma consulta de leitura no Swagger oficial. Configurar `TOUCHPAY_API_ORIGIN` apenas com a origem verificada, sem caminho. A lista permite `touchpay.market`, `amlabs.com.br` e respectivos subdomínios. O documento fornecido não declara `servers`. Não deduzir o host a partir do portal de login. Uma origem diferente exige revisão.
3. Em um cofre de segredos do ambiente, provisionar `MONITORIA_TOUCHPAY_CREDENTIALS_KEY_B64` com 32 bytes aleatórios em Base64 padrão. Manter o material estável e exclusivo do servidor e do ambiente. Não há variável por cliente. Trocar a chave mestra ou a origem sem recifrar antes impede abrir os vínculos anteriores.
4. Para oferecer o teste de Excel, configurar `MONITORIA_LINVIX_DIAGNOSTIC=true` separadamente. O limite é 750 KB. Ao concluir, apagar a cópia de trabalho do relatório conforme a política de retenção da operação.

## Uso pelo cliente

O proprietário ou administrador entra na organização e seleciona a unidade. A MonitorIA exige o segundo fator quando a conta o requer. O cliente cola a chave com ou sem o prefixo Bearer diretamente no campo protegido. Não pedir a chave por mensagem nem incluí-la em capturas de tela.

A consulta usa o último dia encerrado por padrão. Somente dias completos no fuso UTC−03 são aceitos nesta versão. A integração consulta `GET /api/public/pointsOfSale`, `GET /api/public/transactions` e `GET /api/public/transactions/totals`. A paginação começa em 1, com até 1.000 registros por página. O verificador encerra a consulta sem salvar em caso de timeout, chave rejeitada, página ausente, duplicidade de UUID, caixa não identificado, valor divergente ou dia vazio. Para um dia vazio, selecionar outro dia com movimento. Grupos não são necessários.

Depois de conferir nome, PDV e caixa, o cliente confirma em até cinco minutos. A confirmação é assinada e vinculada ao usuário, à organização, ao local, à chave e ao resultado. A gravação verifica o papel do usuário e a revisão da conexão novamente. O caixa não pode ser deslocado para outra unidade da organização por uma troca de chave. Uma troca na mesma unidade exige nova conferência e confirmação explícita. O botão de reconferência usa a chave salva. Se a consulta falhar, mantém-se o último resumo. A remoção apaga a chave local e o resumo. A revogação no fornecedor é independente.

Apenas leituras manuais iniciam chamadas. Com um PDV e uma página são três GETs na consulta inicial. Há limites por tentativa de 20 chamadas, 30 segundos, 4 MiB por página e 24 MiB no total. Não registrar o corpo, a autorização, dados dos compradores ou credenciais. Os resultados do navegador se limitam ao cadastro de pontos, totais agregados e confirmação assinada.

## Validações e retorno

- Em ambiente isolado, as duas amostras de vendas da API foram conciliadas com seus respectivos Excel por UUID e PDV, horário, método, cesta e valores. Os totais agregados do endpoint foram simulados. Repetir com o host, chaves e respostas reais em ambiente autorizado. Conferir datas limítrofes, múltiplas páginas, dias vazios e estornos.
- Conferir em celular e computador o cadastro, o bloqueio de duplicatas e de outra unidade, a rotação, a reconferência e a remoção. A suíte de banco usa PGlite. Não depende de credenciais reais.
- Para suspender, retirar a configuração da origem e desligar o diagnóstico Linvix. Remover os vínculos pelo painel antes de retirar o acesso quando a intenção for excluir as chaves. Uma reversão da interface preserva os dados privados. Após verificar a ausência de vínculos necessários, uma migração posterior autorizada pode remover a função e depois a tabela.

```sh
node --import tsx --test test/touchpay-*.test.ts test/linvix-daily.test.ts test/pdv-xlsx-sales-diagnostic.test.ts test/pdv-csv-sales-diagnostic.test.ts test/onii-fiscal-import.test.ts test/onii-visit-file.test.ts test/agent-pdv-module-contract.test.ts test/agent-pdv-sales-view.test.ts test/pdv-legal-credentials.test.ts test/pdv-legal-live-sync.test.ts test/pdv-legal-official-api.test.ts test/vmpay-credential-setup.test.ts
```

# Integração CSV — diagnóstico e preparação da importação diária

## Estado
O diagnóstico estrutural e envio de solicitação de avaliação estão implementados. O adaptador diário é uma função pura, isolada e **não ativada**, sem gravação de recibos, jobs, cobrança, upload de vídeo ou chamadas IA. Não há perfil real homologado. A aprovação de um diagnóstico estrutural NÃO é autorização fiscal.

## Mapa de integração
| Transporte | Adaptador | Contrato e apresentação |
|---|---|---|
| PDV Legal (API) | integração atual | monitoramento, evidências e vendas existentes; intocado |
| Syndata (conector local) | integração atual | recibo normalizado, autorização de terminal e projeção existente; intocado |
| CSV | `csv-sales-diagnostic.ts` / `csv-daily-adapter.ts` | recibo candidato compatível com campos de `app/api/agent/pdv-module/route.ts`; `LocalFiscalDetails` quando completo. A ingestão comum ainda necessita de gate e generalização mínima. |

## Capacidades
Ainda não comprovadas na Minha Quitandinha: estrutura, IDs e escopo estáveis, filial e terminal, cardinalidade de linhas, fuso, horários de abertura/conclusão/estorno, significado da quantidade gross/net e de status, valor/itens/pagamento/cancelamento, janela histórica, política de revisão e tempo de exportação. O diagnóstico sugere colunas; não transforma campos ausentes em dados confirmados.

O perfil versionado é explícito: cabeçalho exato, delimitador, codificação, mapeamento, convenção decimal, formato de data e offset previamente confirmado (datas locais com DST variável não estão suportadas), semântica de quantidade/cancelamentos, estados conhecidos, granularidade por venda ou por item, escopo por empresa/módulo/unidade/terminal. O perfil não vem do upload; deve vir de registro autorizado do servidor. Por item, ID da linha e detalhes fiscais completos são requeridos; se o arquivo só tiver informações parciais, homologar uma evolução retrocompatível do contrato antes de ativar. Pagamentos múltiplos não estão implementados nesta versão; não colapsar/somar observações repetidas. O limite do arquivo é 750 KB/10 mil linhas, sem novas dependências. Não usar como limite comercial definitivo sem medir o volume real.

A preparação rejeita arquivo com estrutura alterada, linha sem identidade ou terminal não autorizado; rejeita a venda toda quando algum item é contraditório ou inválido. Deduplica linhas iguais no mesmo escopo, conserva decimais exatos e instantes UTC, separa pagamento/cancelamento/estorno e não inventa produto, preço ou horário. Reenvios com recibo idêntico podem ser classificados como duplicatas a partir do snapshot existente fornecido pelo servidor; mudanças são conflitos para revisão, não sobrescrita silenciosa. Isso é comparação em memória, não idempotência transacional do banco.

## Gate pendente para o carregamento diário
1. Homologar amostra real sanitizada com o fornecedor e conferir cada capacidade e vínculo autorizado câmera/zona/terminal, sem alterar clientes existentes.
2. Persistir perfil revisionado e estado de ativação, com controle de acesso da organização/admin, aprovação explícita e rollback por integração; não reutilizar o estado genérico de solicitação como autorização.
3. Generalizar pontos específicos no core, não criar motor paralelo. Exemplos verificados: inscrição/ingestão do módulo via instalação Windows em `app/api/agent/pdv-module/route.ts`; `agent_pdv_modules` e RPC exigem autorização de módulo, revisão e credencial; `loadLocalPdvCaptureGrants` (local-receipt-clip-queue) filtra Syndata e IDs numéricos; projeção/paginação, detalhes e fila precisam do mesmo escopo. Conferir chave persistida por terminal (receipts históricos usam módulo/venda), autorização de evidências e revisão sem colisão. Não fabricar credenciais, não atribuir vendas CSV a módulos Syndata/PDV Legal, não enfraquecer gates.
4. Servidor revalida bytes, usa perfil aprovado e snapshot existente estritamente escopado, verifica novamente autorização e versão atomicamente, grava via contrato comum com idempotência/locks e auditoria. Não persistir o arquivo bruto ou dados pessoais desnecessários. Mostrar contagens efetivas do commit, não as da prévia. Conflitos e revisão explícita, sem reabrir análises históricas automaticamente.
5. Só liberar o card diário para a empresa com perfil ativo: unidade quando houver mais de uma, área de upload, estado de envio, último resultado e contagens importadas/duplicadas/rejeitadas. Reutilizar o dropzone e o dashboard actual de Acontecimentos. Manter diagnóstico para cliente sem perfil ativo.
6. Validar retenção real de vídeo: exportações tardias podem chegar depois da expiração; sem vídeo não declarar divergência nem prova de perda. Testar evidência recuperável e indisponível, retomada e histórico, cancelamento parcial/estorno, filtros e relatórios, e não regressão PDV Legal/Syndata. Nenhuma operação sintética em produção.

## Testes
`test/pdv-csv-sales-diagnostic.test.ts` e `test/pdv-csv-daily-adapter.test.ts` fazem parte do prebuild web. Cobrem detecção de formato, granularidade, escopo, decimais, cancelamentos, calendário, duplicata, conflito, mudança de layout e conciliação de pagamento. Não substituem homologação com arquivo real, testes de banco/concorrência, captura e autorização.

## Fronteira de ingestão (etapa seguinte implementada)
`src/pdv/csv-daily-ingestion.ts` prepara o lote no servidor a partir de contexto autorizado, rejeita perfis inativos, pausados, não homologados e vínculos ausentes. O ID interno usa SHA-256 da identidade completa (empresa, módulo, fornecedor, filial, terminal e identificação original), preservando o ID original separadamente. O número fiscal pode repetir em terminais distintos sem colisão. Revisar o perfil não altera a identidade. Um relatório que contenha uma venda inválida não envia as demais à gravação, evitando lacunas que possam parecer ausência de compra. Venda paga/estornada é apenas candidata a planejamento fiscal; desistência e cancelamento sem recebimento não são pagamentos. Não declarar disponibilidade de vídeo com base nessa classificação.

O contrato `CsvImportRepository` é uma interface de integração, **não uma implementação do banco**. Nenhuma rota HTTP ou card diário chama a interface ainda. O adaptador real exige uma RPC transacional autorizada e testes Postgres de concorrência, tenant, pausa, revisão, vínculo e replay. A RPC deve comparar todos os recibos sob lock antes de inserir qualquer novo; se houver conflito, não inserir nenhum novo e devolver contagens de duplicatas, conflitos e novos bloqueados. Ingresso autorizado precisa resultar em contagens efetivas, não em estimativas do parser.

Pontos verificados para a implementação transacional: `agent_pdv_receipts` tem chave módulo/venda e coluna `sale_received_at` obrigatória; a projeção atual exclui recibos sem pagamento; cursor/planejamento de clipes contêm restrições Syndata. Não transformar `sourceClosedAt` em recebimento de um cancelamento sem pagamento. Antes de ativar CSV, evoluir explicitamente a persistência/consulta dos estados não pagos e a política de disponibilidade histórica do vídeo, preservar o caminho fiscal atual e testar que a câmera só se torna dedicada depois da ativação homologada. Não reaproveitar a credencial Windows ou cadastrar um Agent fictício. A modalidade cloud precisa de autorização própria, não de um bypass de credenciais.

Cinco novos testes do boundary simulam o contrato de repositório; nenhum deles comprova transação real.

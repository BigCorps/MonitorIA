# Auditoria de visitas em paralelo · preparação, cobertura e sessões

O padrão é desligado. A comparação é interna e não cria captura, inferência, agendamento ou publicação. A integração com a Cloud é independente. O único ponto conectado ao serviço web é a importação diária Onii já existente, que pode manter uma indicação privada do formato da transação. Não alterar os perfis, a identidade fiscal ou a entrega habitual na ativação.

### Canal opcional na mesma importação

1. Conferir a versão da função existente, o vínculo ativo do módulo com a organização e o terminal, a câmera, o agente e a coluna homologada `Formato Transação`. Mudanças na base exigem autorização. Aplicar `20261224125900_onii_visit_channel.sql` em transação antes de ativar. O script bloqueia versões inesperadas da função e limita a espera por locks. A coluna admite NULL e não há atualização de históricos.
2. Validar a produção da rota `sales-file-daily`. Sem opção ativa, o payload fiscal segue igual. Habilitar somente no módulo autorizado com `config.oniiVisitReview = {"version":1,"enabled":true}`. O servidor e a função de importação leem a opção no módulo. O arquivo não pode habilitá-la. A operação usa o mesmo envio, a mesma transação e a mesma RPC, sem uma leitura extra de vídeo.
3. Na próxima importação normal, conferir a data fiscal, os totais de sucesso, os recibos, as outras situações e a cobertura do canal. Os fatos novos recebem `tef`, `ecommerce` ou `unknown`. Linhas discrepantes, formato ausente ou não reconhecido ficam sem classificação útil. Um fato já gravado mantém o valor anterior, inclusive NULL. Nunca reenviar a planilha para enriquecer o histórico.
4. Usar o formato apenas para priorizar a revisão. TEF favorece a bancada. E-commerce exige olhar o percurso sem pressupor exposição do produto no caixa. Pendência, recusa, expiração e cancelamento são distintos. Uma pendência não inicia uma sequência de tentativas interrompidas.
5. Para reverter, desligar a opção no módulo afetado e conferir o fluxo normal. Caso seja preciso restaurar a função anterior, revisar o script em `supabase/rollback/rollback_20261224125900_onii_visit_channel.sql` e aplicá-lo em nova mudança autorizada. Ele conserva a coluna e os dados. A retomada após esse rollback exige nova migration compatível com a coluna existente. Não reaplicar o script inicial.

Verificações locais em `test/onii-visit-file.test.ts`, `test/onii-tolerant-import-postgres.test.ts` e `infra/visit-comparison/test-onii-screen.cjs` cobrem o desligamento, a importação, a repetição, o retorno à função anterior e os trechos de comparação.

## Por que separar a comparação

A ponte de eventos em `src/lib/ordinary-event-bridge.ts` e a migration `20261218222841_ordinary_market_selective_live_fallback.sql` permitem retornar à análise convencional em casos seletivos, inconclusivos ou fora do prazo. O valor `shadow` pode corresponder a uma análise faturável. Por isso a comparação não ocupa uma segunda reserva nem enfileira um evento na ponte. O fluxo comercial atual continua como único responsável por avisos, análise fiscal e mídia publicada.

| Entrada existente | Reuso para a comparação |
|---|---|
| Agent, MediaMTX e arquivo diário V4 | Referências aos originais da câmera autorizada. Na Rubi, a retenção técnica de 30 horas foi confirmada para os temporários das duas câmeras. A limpeza antecipada do legado do CAIXA foi autorizada e executada. A GERAL tem cobertura parcial no dia de ativação. |
| Estação local e resultados verificados | Reutilizar evidência compatível com a mesma revisão e finalidade. Manter as contagens fiscais independentes exigidas pelo motor atual. |
| `onii-daily-snapshot.ts` e `onii-daily-archive.ts` | Projetar campos de vendas já normalizadas. Respeitar o dia civil, a unidade e o terminal. |
| `dreams-market-journey-policy.ts` | Reaproveitar as regras de continuidade e cobertura na etapa de associação. O carregador exclusivo da Dreams não é um adaptador genérico. |
| `cloudctl.capacity_status`, arquivo de saúde e inventário V4 | Consumir as medições existentes. Não chamar a operação de recuperação de saúde para obter um diagnóstico. |
| `usage_events`, `event_ingestions`, `clip_generation_requests` e medidores da origem | Usar agregados internos. Separar tráfego observado por rota do total faturado. Ausência de medição não vale zero. |

## Contrato de integração para o próximo PR

1. O servidor autentica e reúne configuração e concessões atuais, identificando a versão do perfil válida na captura. A autorização de visita é separada da autorização fiscal. Nunca projetar a autorização do CAIXA para a câmera de entrada. Consultar novamente em cada uso, inclusive após retomada ou revogação. O resultado de `planVisitComparison` não é uma credencial.
2. Passar a janela semiaberta, a referência opaca do objeto e a revisão das fontes. Enviar ao adaptador somente o snapshot normalizado de origem confiável com o escopo independente da leitura. Cruzamentos de meia-noite exigem todos os dias fechados e revisões válidas. Cabe ao responsável pela conciliação provar a cobertura e resolver hipóteses concorrentes. O relatório do usuário nunca fornece essas permissões.
3. Para `visitDiagnostics`, preparar a mesma leitura temporal das duas câmeras e do host. Separar alerta do volume do Agent da reserva do host. Usar taxas observadas com margem e orçar temporários e evidências protegidas adicionais em `extraWorkingBytes`. Seguir a regra de projeção abaixo.
4. Manter o processamento principal prioritário. Somente depois de validar novamente escopo, cobertura e recursos, aplicar `nextVisitAction`. A indicação `request_shared_qwen` depende de concessão do agendador exclusivo do Qwen. Ocupação gera pendência. Prazo vencido leva a revisão manual. Falha técnica não deve gerar conclusão sobre pagamento.
5. Ao fechar o dia, usar a mesma chave de período e revisão para as duas amostras de `compareVisitDay`. Medir chamadas adicionais à Luna e mídia enviada às Functions exclusivamente pelo paralelo. Qualquer valor positivo bloqueia a comparação de economia. Os custos recebem a mesma base de rateio em centavos, ou nulo se incompletos. Um resultado positivo não libera publicação automática.

O primeiro fechamento parcial informa as lacunas. Comparar inicialmente três dias completos com conferência humana dos alertas e amostra de visitas sem alerta. Não atribuir economia realizada à execução paralela. Manter controle por unidade e reversão por desativação da comparação. Uma troca do fluxo que atende o lojista é uma decisão posterior.

## Projeção durante a mudança de retenção

Informar `primaryRetentionHours: 30` somente após confirmar a ativação no serviço da unidade. O valor afeta apenas as gravações futuras do CAIXA. O padrão conservador é 72 horas. Qualquer valor fora de 30 ou 72 é inválido. A projeção não altera o serviço nem apaga segmentos.

O espaço livre inicial já desconta o inventário atual. Manter `primaryExpiresByHour` com 72 somas de bytes, uma por hora futura, mesmo após a mudança. Para cada original existente, usar o vencimento da regra vigente quando foi gravado. Excluir os arquivos protegidos das liberações e usar zero quando o vencimento for desconhecido.

O cálculo verifica o pico antes da rotação, durante 73 horas. Reserva uma hora adicional de gravação para cada câmera. Na Rubi, com a mudança confirmada, isso representa até 31 horas de novas gravações por câmera. Atualizar as expirações com o inventário real, sem voltar a descontar o que já foi removido. O CAIXA continua compartilhado e entra na conta uma única vez.

## Dia comercial, cobertura e concorrência entre sessões

O caminho de produção permanece responsável por captura, análise convencional, importação, clipes fiscais e publicação. O caminho de comparação consulta cópias de metadados já autorizados. Um fechamento pode ser completo para a operação e parcial para a comparação. O horário de ativação não entra no filtro do relatório comercial. Manter as 30 horas móveis por original e a retenção própria das evidências. O recebimento de uma planilha não redefine o vencimento dos arquivos.

### Entradas e responsabilidade

- **Relatório.** O adaptador Onii fornece os limites civis por `oniiDayWindow`, o snapshot normalizado e a revisão. Os demais adaptadores fornecem os limites da sua fonte no fuso configurado. O módulo fiscal confirma recebimento, unidade, versão, completude e pendências. Usar `waiting` enquanto faltarem dados. Não reutilizar a confirmação de outro dia.
- **Planejamento.** Chamar `planVisitDay` com configuração e concessões atuais. A janela comercial é o dia local inteiro. A janela interna começa na ativação ou na meia-noite, a que for posterior. Termina na última leitura ou no final do dia, o que vier primeiro. Quando o serviço está desligado ou falta uma concessão, encerrar sem ler evidências. Renovar a validação a cada lote e mudança de revisão.
- **Vídeo.** A origem autorizada entrega ao `visitDayCoverage` intervalos semiabertos recortados para o plano, com duração verificada e relógio consistente. Unir sobreposições por câmera. Arquivos recuperados fora desse período continuam disponíveis ao serviço habitual. Não converter uma data de arquivo, um pedido de clipe ou um sinal de vida em prova de cobertura.
- **Sessões.** Consultar os vínculos de `operational_sessions`, `operational_session_events` e `events` em lotes da mesma organização, unidade, câmera, agente, perfil e revisão. Trazer sessões de permanência que intersectem a janela, incluindo as abertas. Excluir eventos vencidos, removidos ou invalidados pelo revisor. Validar contagem e paginação dos dois lados antes de declarar os lotes completos. Para sessões que cruzam a borda, fornecer só a referência opaca e os limites, sem capítulos de fora do escopo. Reavaliar a sessão quando as duas janelas forem autorizadas.
- **Procedência.** A indicação `local_verified` é exclusiva do produtor interno após qualificação local, validação das âncoras, zonas, perfil e lacunas. Nunca confiar em tags avulsas, dados recebidos de um navegador ou um resultado bruto de shadow. A interface deste PR pressupõe essas verificações na origem. A conexão ao produtor ainda está pendente.

### Processamento interno

`visitTiming` recebe apenas horários e estado de fechamento. A mesma conta atende o diagnóstico agregado e a triagem. `indexVisitJourneys` reutiliza `evaluateMarketJourneyContinuity` e exige capítulos íntegros, limites observados e cena sem ambiguidade. Considera concorrência nos dois sentidos e sessões em aberto. Uma sessão sem passagem no caixa é compatível com compra pelo aplicativo. A coincidência única permanece temporal, sem atribuição de identidade ou pagamento. Nenhum destes métodos lê imagens, escreve no banco ou solicita inferência.

Para comparar custos, usar `compareClosedVisitDay`. O chamador entrega uma linha de contabilização por sessão de origem, incluindo inconclusivas. Uma importação tardia pode completar o fiscal, mas não transforma o primeiro dia parcial em amostra integral. Falta de cobertura, fonte local sem verificação, capítulos ausentes, sessões abertas, totais divergentes e revisão incompatível impedem economia presumida. O diagnóstico de isolamento continua valendo mesmo em dia parcial. Usar a comparação financeira somente após a verificação de qualidade das duas amostras.

## Seleção local de trechos na porta

Usar `planDoorReview` somente na comparação privada e com origem de entrada validada. O adaptador local fornece a zona de acesso do perfil vigente na captura e uma única sequência contínua por evento. Os limites são absolutos em milissegundos. Os quadros usam deslocamentos em milissegundos a partir do início desse trecho. Manter os pixels na estação, fora das rotas da aplicação, logs e banco. A função `measureDoorMotion` permite calibrar uma amostra fornecida separadamente, sem incluí-la na comparação.

- Reaproveitar a luminância da imagem inteira já decodificada, sem bordas artificiais, antes da redução da cadência. Usar preferencialmente duas amostras por segundo. Interrupções, resolução diferente, menos de três amostras ou intervalos superiores a um segundo suspendem a seleção. Manter a revisão pendente nesses casos.
- Medir só o polígono da porta. A referência inicial é a variação superior a 24 níveis em pelo menos 8% dos pontos, duas vezes em até um segundo. Uma variação única de iluminação não basta. Sombras e reflexos ainda podem selecionar trechos. São parâmetros de triagem a acompanhar em outros horários.
- Quando houver detecções disponíveis, considerar as pessoas de todos os quadros, antes da escolha do pico. O centro inferior da caixa dentro da zona ou a até 0,02 em coordenadas normalizadas serve para pedir contexto. Essa margem não muda o perfil, as zonas ou os requisitos de evidência.
- Reunir intervalos sobrepostos com dois segundos antes e três depois. Reutilizar os resultados locais antes de pedir nova leitura. As sugestões abrangem só a porta. A análise de produtos e a cobertura do restante da visita continuam independentes. Uma lista vazia não significa loja vazia.
- Uma aproximação seguida de retorno não comprova saída. Duas detecções simultâneas perto da porta indicam possível ambiguidade. Tratar claridade, interrupção de trajetória e sobreposição sem evidência suficiente como inconclusivas. Nunca gerar capítulos verificados, contagem de visitas, identificação, alertas ou conclusões fiscais a partir destas janelas.

## Duas câmeras na mesma cena

`reviewVisitViews` organiza evidências para revisão interna. A entrada é uma cena curta, já selecionada e contínua, com os horários na mesma base. O adaptador local deve validar as permissões, os objetivos e as exclusões de cada perfil. Fornecer o snapshot original de cada câmera, com os campos na ordem usada ao calcular sua revisão SHA-256. O perfil da câmera fiscal precisa de sua própria origem autorizada. A função não pressupõe que ele esteja no cache de acontecimentos convencionais.

- Vincular a revisão do mapa à configuração da unidade. Se mudar qualquer correspondência, incrementar a revisão. Conferir organização, unidade, terminal, câmera, agente, perfil vigente na captura e janela. A numeração da tela e os nomes das zonas só servem para exibição. Não inferir vínculos a partir de duas zonas do tipo `general`.
- Selecionar a soleira no perfil de entrada para a triagem da porta. O pé da pessoa ajuda a acompanhar passagens. Para prateleiras e expositores, fornecer a posição observada do gesto ou objeto em cada imagem inteira, normalizada, já corrigida por recorte ou barras. Não usar a zona dos pés como localização da mão. As instruções do perfil continuam valendo para cada ação.
- Só cadastrar pares físicos conhecidos. Marcar a sobreposição parcial como `partial` e o mesmo equipamento como `same_fixture`. Fornecer todas as ações concorrentes, inclusive incertas. A mesma ação em intervalos sobrepostos, sem outra candidata em nenhum sentido, permite rever os dois trechos juntos. O par não confirma identidade, retirada ou devolução. Um contato bloqueado ou ambíguo requer revisão. Manter os registros de cada câmera, inclusive os sem correspondência.
- Calibrar a relação entre relógios por trechos com eventos em comum e continuidade verificada. Interromper o cruzamento se houver corte, deriva sem correção, falta de cobertura ou dúvida sobre o alinhamento. Horários impressos na imagem e durações de arquivos ajudam na inspeção manual. Isoladamente, nenhum comprova sincronismo.
- Para a bancada autônoma única, usar o contexto de `resolveTemporalZone` e o ID físico congelado em `analysis_zone_id`. A referência estável do terminal pode ser diferente. Recusar geometrias incompatíveis. Reaproveitar até 64 quadros já selecionados de uma mesma cena. Usar somente unidades físicas distintas, visíveis e qualificadas pelo produtor, com o centro dentro da área fiscal. Excluir aparelhos, mãos, objetos fixos e reflexos antes da contagem.
- `counterPeak` aplica `corroborateCounterReview`. O pico simultâneo exige dois quadros de conteúdo diferente separados por pelo menos 500 ms, com confiança de 0,8 ou mais. Quadros ambíguos ficam de fora. Sem apoio suficiente, manter `null`. O pico descreve a bancada e pode omitir itens apresentados em sequência. Nunca somar quadros, ângulos, gestos ou produtos que aparecem de novo. Não atribuir esse pico a uma pessoa, saída ou venda. Compras pelo aplicativo podem passar sem nenhuma observação na bancada.

Essa etapa não detecta objetos nos pixels, não calibra automaticamente os relógios e não grava trajetórias. Exige observações do produtor local. O resultado não alimenta decisões fiscais nem altera o fluxo atual.

## Da retirada à conferência com o Onii

### Localizar trechos já processados

`reviewLocalActions` recebe a referência da GERAL e o resultado original de uma única ingestão. O adaptador autorizado precisa verificar organização, unidade, câmera, agente, perfil na captura e permissão de leitura. Passar `agent_event_id`, os limites originais do evento em milissegundos e `ordinary_result`. Os horários das relações são relativos ao começo do evento. A estação já ajustou os deslocamentos das observações na resposta final.

- Com metadados autênticos da estação, uma revisão inconclusiva com três âncoras distintas, uma chamada já feita e cobertura válida dos dois ângulos permite localizar um intervalo curto (`locate_only`). O alinhamento e a margem para reprodução cabem ao adaptador. Não usar o fragmento como prova, agendar inferência automaticamente ou converter uma resposta bruta de comparação em capítulo qualificado.
- Uma sequência local qualificada pode sugerir retirada ou devolução para revisão. Verificar a ação, o objeto, o ator, a ordem e as âncoras. O identificador temporário é restrito ao evento. Não interpretar a colocação em bolsa como devolução. Não converter uma hipótese em unidade, código de barras ou mercadoria levada.

### Conferir o que saiu

`visitGoods` recebe uma revisão privada independente do relatório. Exigir autorização separada para contar mercadorias. Manter as limitações do perfil convencional. Um produtor confiável precisa validar trajetórias, posição das mãos, movimentos reais e continuidade antes de entregar essa entrada. Uma chave opaca representa uma unidade física acompanhada naquela visita. A mesma retirada pode ter evidências das duas perspectivas. Uma âncora identifica um objeto em um instante e não pode explicar outras unidades ou visitas.

Uma devolução confirmada sai do saldo. Uma incerta mantém um intervalo. Para saída observada, exigir a unidade na travessia verificada da GERAL no capítulo de saída. O pico da bancada é só contexto. Não substituir por ele uma segunda conferência independente do que efetivamente saiu. A falta de mercadorias observáveis, escopo, continuidade, segunda leitura cega ou autorização mantém a análise pendente.

### Conferir o dia fechado

Usar `oniiVisitRevision` no snapshot normalizado completo como revisão de fonte em `planVisitDay`. Qualquer alteração do relatório invalida a associação anterior. `reviewOniiVisits` recebe as sessões completas, a cobertura verificada, o inventário por visita e o fechamento canônico. A origem confiável deve confirmar todos os canais, tolerância dos relógios, unidades comerciais e vínculos revisados independentemente do horário. O tipo de uma embalagem ou a sugestão de nome não identifica o SKU. Preservar zeros à esquerda.

- Conferir a concorrência do dia inteiro antes de atribuir qualquer venda. Incluir sessões sem revisão. Uma venda compartilhada, uma visita em grupo ou uma janela que dependa do dia vizinho fica pendente. Uma falha distante permite conferir uma janela íntegra, mantendo o dia parcial para a comparação de custos.
- Verificar todas as tentativas compatíveis e consolidar as compras com sucesso. Aceitar compras pelo aplicativo mesmo sem sessão na bancada. Um sucesso posterior pode resolver uma recusa. Uma transação pendente ou desconhecida impede a conclusão. Uma ausência no arquivo só merece revisão com cobertura integral da janela, alternativas resolvidas e saída com mercadoria comprovada.
- Conferir milésimos, ocorrências repetidas e total fiscal. Exigir equivalência física por SKU antes de comparar unidades. Quantidades iguais com produtos incertos continuam inconclusivas. Produtos diferentes ou unidades observadas a mais geram apenas revisão privada. Não declarar furto, quitação individual, cancelamento de linha ou identidade de pessoas.

O adaptador permanente da VM, a verificação dos itens na saída e a comprovação das correspondências comerciais ainda dependem da integração local. A implementação não liga automaticamente as sugestões à contagem e não escreve em vendas, alertas ou eventos. Para suspender o paralelo, manter a configuração desligada. O arquivo das câmeras e a entrega normal são independentes.

## Leitor privado de horários na VM

O diretório `infra/visit-comparison` reúne dois módulos Python para uma máquina que já possui o detector e os arquivos temporários. A importação dos módulos não inicia serviços. A configuração específica de cada unidade e a instalação do serviço ficam fora do repositório.

1. Antes de fornecer dados ao leitor, conferir autorização, instalação, unidade, papéis das câmeras, perfil vigente, revisão, zonas e versões dos módulos locais. Fixar um instante de início e interromper a alimentação se o escopo mudar.
2. `Observations` abre o SQLite local do detector em modo de leitura por consulta curta. Busca janelas finais pelo índice da organização, câmera e horário. Seleciona apenas os metadados necessários. Não lê os arquivos de imagem do banco. `frames_of` verifica sessão, geometria, continuidade e limites da captura e elimina a âncora repetida. Se o detector descartar os dados antes da leitura, o período fica sem comprovação. A ausência de registros não demonstra ausência de pessoas.
3. `observe` reaproveita o rastreador e o módulo de acessos da versão instalada. Considera o ponto inferior da caixa da pessoa e uma margem de 0,02 da imagem normalizada. Agrupa quadros próximos à porta em intervalos com dois segundos antes e três depois. Reinicia o rastreamento a cada evento. Os contadores medem quadros e hipóteses de direção. Não representam visitas únicas. Concorrência, oclusão ou contato com a margem exigem conferência.
4. `recent_segments` considera somente metadados do trecho recente do arquivo de cada câmera. O limite de busca de 12 minutos não altera a retenção de 30 horas. Para cada intervalo elegível, `check_span` confere sequência, identidade e duração de segmentos completos com `ffprobe` e uma cópia anônima selada em memória. O processo que consulta o vídeo perde privilégios. Registrar separadamente a resposta de cada câmera. Duas durações compatíveis permitem localizar os trechos para revisão, sem estabelecer sincronismo dos relógios ou equivalência de ações.

O processo externo deve ceder ao fluxo normal sob carga, limitar os dados aos horários e contadores privados, expirar os resultados e manter a rede desabilitada. A leitura de horários não gera contagem de mercadorias, não entrega imagens ao cliente e não compara pessoas com pagamentos. A bancada depende do perfil fiscal e de observações próprias, mesmo quando há vídeo nos dois arquivos.

### Janelas inconclusivas e observação privada de produtos

O detector pode terminar um trecho de até 12 quadros com `inconclusive / no_supported_observation`. Esse trecho pode ter imagens reais e cobertura íntegra. O leitor exige que o estado do trabalho e o resultado coincidam, que as duas listas de lacunas estejam vazias e que as âncoras e o perfil correspondam. Ele desconta a repetição nas emendas. No modo `locate_only`, uma distância acima de dois segundos inicia uma trilha separada. A direção continua inconclusiva se houve esse corte ou qualquer trecho sem ação reconhecida. Falta de imagem, falha de captura ou outra causa de inconclusão mantêm o caso pendente.

Para recuperar uma pendência técnica, consultar apenas o registro local autorizado ainda disponível, posterior ao marco do leitor. A localização de trechos no arquivo maior usa `pair_index`. O índice por si só não autoriza decodificação. `pair_jpeg` exige um único segmento elegível para o instante, recusa lacunas, caminhos substituídos ou aliases, confere a duração e limita o processamento a um quadro em memória. O consumidor deve conferir ambos os arquivos, o limite da visita, a revisão e o direito de uso antes de ler mídia. Aplicar a máscara convexa da área de interesse quando a amostra sair do extrator. Nenhuma imagem fica no índice.

`item_instants` seleciona horários a partir das caixas das pessoas, sem reconhecer identidade. Uma interseção com um expositor só prioriza um trecho. O escopo de inventário privado é separado da captura convencional. No módulo `item_review.py`, uma leitura independente de três quadros por câmera recebe apenas a imagem da região e a tarefa visual. A venda não entra na contagem. Conferir o centro do produto no polígono, o contexto (na mão ou sobre a bancada), classes aceitas, confiança mínima de 0,8 e duas imagens distintas com a mesma composição, separadas por pelo menos 500 ms. O maior número corroborado em cada vista fica em um campo próprio. Manter a ausência de evidência como desconhecida. Os picos não são somados e não comprovam o total levado. Para concluir o saldo ainda são necessários `visitGoods`, a cobertura da saída e a revisão independente.

Na extração de MPEG-TS por pipe, o primeiro filtro seleciona o instante pedido. O segundo limita a sequência resultante a um quadro. Só então o FFmpeg ajusta a escala e aplica a máscara. Uma busca na saída pode calcular a máscara nos quadros descartados e consumir os cinco segundos disponíveis para aquela extração. Se não houver imagem no trecho restante, manter a amostra pendente. Não repetir o último quadro nem retirar a máscara. Para o diagnóstico por câmera, separar quantidade de imagens válidas, quantidade de imagens distintas e duração da extração do tempo gasto na análise visual.

### Triagem por horário após a importação

`infra/visit-comparison/onii-screen.sql` contém uma consulta interna de leitura compatível com a base anterior e posterior à migration. Preencher os parâmetros do primeiro bloco com valores vinculados pelo operador autorizado. Usar os IDs de organização, local, módulo, filial, terminal, câmeras, Agents e perfis confirmados, o instante de ativação com fuso e a data local do dia a conferir. Deixar as duas vigências de bancada vazias quando não houver autorização comprovada. Não interpolar entrada livre, identificadores recebidos do cliente ou campos do relatório na consulta.

- A consulta agrupa as sobreposições transitivas de intervalos semiabertos, com uma linha por grupo. Horários coincidentes são contexto. Uma gravação longa da bancada pode abranger duas aparições independentes na GERAL. Uma transação no intervalo entre elas pertence somente ao contexto do CAIXA.
- O campo `trechos_com_registros` divide o grupo a cada mudança de cobertura dos eventos. Cada registro aparece em um único trecho semiaberto. Considerar o trecho ou seu total pai uma única vez. Ausência de trecho com registro não prova ausência de pessoa ou mercadoria. A coincidência nos dois ângulos não comprova continuidade de vídeo.
- Os campos `tef` e `ecommerce` incluem tentativas. Para sucessos conciliados, usar `recibos_tef`, `recibos_ecommerce` e `recibos_sem_formato`. Canais sem cobertura permanecem nulos. Não somar uma tentativa a um recibo da mesma transação.
- Só comparar dados de um arquivo do mesmo módulo e dia após o encerramento. O total comercial no horário exige conciliação de cada sucesso com o recibo, em milésimos e com multiplicidade das linhas. Uma quantidade comercial não informa sozinha quantas embalagens foram levadas.
- A falta do arquivo, a concorrência ou uma evidência parcial não geram uma divergência automática. Os totais contextuais de um grupo ambíguo não atribuem compra a uma pessoa. A consulta não confirma cobertura fiscal, sincronismo, identidade ou quitação individual e não substitui `reviewOniiVisits`.

## Triagem privada de arquivos por canal

A ferramenta de linha de comando `infra/visit-comparison/replay.ts` lê somente arquivos locais. A entrada é um lote autorizado de uma única unidade, com uma data e um terminal. Executar em ambiente isolado com Node e tsx do projeto, FFmpeg e FFprobe, Python 3.10 ou superior, NumPy e SciPy. O operador verifica unidade, câmeras, revisão, orientação, duração e horário dos arquivos antes da execução. O programa não consulta credenciais nem valida permissões de produção. Manter os arquivos e os resultados fora do Git.

```sh
node --import tsx infra/visit-comparison/replay.ts "$MANIFESTO" "$PASTA_LOCAL" "$ARQUIVO_ONII"
```

O manifesto JSON privado usa os campos abaixo.

| Campo | Conteúdo |
|---|---|
| `scope` | Contrato `OniiDailyScope` da unidade. O operador aprova os cabeçalhos fiscais e a coluna opcional `Formato Transação` previamente. Não deduzir a autorização do cabeçalho enviado. |
| `profiles.entrance` | Versão inteira positiva em `version`. O objeto `zones` contém os polígonos normalizados `door`, `aisle`, `shelf`, `freezer` e `cooler`, com pontos nas coordenadas x e y do vídeo. |
| `profiles.checkout` | Versão em `version`, zona de bancada em `zones.counter` e, quando autorizada, zona auxiliar em `zones.freezer`. Informar juntas as zonas auxiliares `zones.approach` e `zones.passage` quando validadas. Os sinais auxiliares nunca são somados. |
| `clips` | Lista de entradas com `name` local em MP4, `role` igual a `entrance` ou `checkout` e `from` ISO 8601 com fuso no primeiro quadro. Os vídeos devem corresponder à mesma unidade e data comercial. |
| `singleUnitSkus` | Lista facultativa de códigos revisados para os quais uma unidade comercial equivale a uma embalagem. Sem ela, o leitor mantém a comparação numérica em aberto. |

### Contratos e limites

1. O normalizador fiscal e a geração dos recibos permanecem no caminho atual. O adaptador privado lê a mesma planilha uma vez. O campo de formato é associado à identidade escopada, fora do recibo, mantendo revisões anteriores compatíveis. Campo ausente, não aprovado, inconsistente ou desconhecido gera `unknown`. Modalidade Pix não identifica aplicativo. A projeção não inclui cadastro do consumidor.
2. O formato ecommerce prioriza percurso e saída, mesmo sem passagem pelo balcão. TEF prioriza bancada e saída. Formato desconhecido preserva ambos. Uma transação ecommerce também pode disputar um pico com TEF. Isso impede atribuição exclusiva pelo horário.
3. A triagem procura uma tentativa posterior com sucesso por até dois minutos, comparando multiconjuntos de códigos em milésimos. Mesmo carrinho e cesta ampliada são pistas distintas. Havendo mais de um pagamento candidato, o vínculo fica em aberto. Nenhuma tentativa é apagada nem convertida em sucesso.
4. Antes de abrir o arquivo fiscal, a ferramenta observa o movimento na GERAL em seis amostras por segundo, reutilizando `measureDoorMotion`. As zonas oferecem horários para revisão. Não há reconhecimento de identidade, sentido ou inventário de saída pela diferença de luminosidade. Uma única decodificação do CAIXA a quatro amostras por segundo alimenta análises separadas. A primeira procura formas estáveis por pelo menos meio segundo na zona fiscal e ignora quadros repetidos. A segunda localiza mudanças na superfície do freezer quando há deslocamento e desaparecimento sustentados. Os parâmetros de forma e cor foram ajustados para uma vista superior de 704 × 480, sem validação em outras lojas. Uma mudança no freezer não prova origem nem acréscimo de produto.
5. Para cada horário de transação dentro dos vídeos, `covered` exibe o contexto de dois minutos de cada lado. Lacunas, bordas, múltiplas compras ou presença simultânea de compradores impedem tratar uma coincidência como atribuição de venda. `same_number_only` assinala somente igualdade numérica entre o pico candidato de bancada e uma cesta em unidades autorizadas. A saída continua desconhecida. A ferramenta não alimenta a decisão de `reviewOniiVisits`, não altera os critérios da conferência fiscal e não mede visitas sem transação. O fechamento completo ainda exige trajetória, cobertura, contagem independente e calibração de horário.

O programa é manual e pontual. Não instalar como observador de diretórios, não agendar como substituto da importação e não publicar a saída. Para reverter a experiência basta deixar de executar o comando. A implantação no leitor permanente requer nova validação dos perfis e integração com a fila existente.

### Localizar o que ocorre fora da bancada

A leitura procura instantes para revisão, inclusive onde as pessoas compram pelo aplicativo. Uma única decodificação por arquivo alimenta a bancada, o freezer e a localização dos gestos no CAIXA ou a porta e as zonas de mercadorias na GERAL. O vídeo vem antes da planilha. Não fornecer quantidade esperada, modalidade ou marca aos extratores.

- Na GERAL, `route.ts` usa o mesmo plano de luminância da porta, com dimensões de 176 × 120 a seis amostras por segundo. Descarta as duas componentes de cor logo após o exame de cada imagem. O limite anterior de 96 MiB para luminância por clipe permanece. Usar trechos curtos, pois uma gravação contínua de uma hora ultrapassa esse orçamento.
- As faixas internas da prateleira à esquerda e do refrigerador à direita são calibradas para essa perspectiva. Uma mudança localizada exige pelo menos cinco amostras distintas e contexto anterior e posterior. O rótulo `scene_restored` indica que a aparência voltou ao estado anterior. Uma pessoa pode ter simplesmente se afastado. Nenhum desses sinais comprova retirada ou devolução.
- O corredor fornece pistas de pequenos detalhes verdes em deslocamento, com ao menos quatro posições distintas. O CAIXA usa uma pista independente sobre uma superfície clara em aproximação ou passagem, com ao menos três observações distintas e deslocamento contínuo. A região registrada vem do centro do detalhe. Reflexos, acessórios e roupas ainda podem gerar pistas. A falta de um sinal não indica mãos vazias.
- `visual.pointers` preserva cada trecho uma vez. `nextInAisle` aponta para os detalhes no corredor até quatro segundos depois da mudança no mesmo arquivo. `otherView` preserva todos os detalhes da outra vista a até dez segundos. Os vínculos usam apenas tempo para abrir trechos juntos. Nunca identificam a pessoa ou somam volumes. A revisão por transação usa `routePointers`. A lista `sharedPointers` inclui as pistas disputadas por janelas de mais de uma transação, inclusive tentativas interrompidas.
- Em paralelo, `carry_tracks.py` é uma função para os quadros já validados por `frames_of` da estação. A posição central de um único objeto elegível no quadro de uma única pessoa localiza zonas. A posição dos pés serve apenas para a porta. A sequência é interrompida com mudança de classe, salto, oclusão, baixa qualidade ou pessoas simultâneas. Exigir duas observações consecutivas por zona. Presença inicial na porta, afastamento e retorno à mesma zona são motivos para inspecionar imagens. Acessórios e objetos pessoais permanecem possíveis. O módulo não identifica pessoas, não conta produtos e não conecta eventos.
- Os sinais não disparam inferência, acesso remoto, publicação, decisão fiscal ou instalação de serviço. A aferição do relógio e do perfil vigente de cada câmera, a cobertura das mãos e da saída e a validação de precisão em visitas independentes continuam pendentes. O procedimento de reversão permanece interromper a leitura opcional. A fila normal não depende desses módulos.

## Verificação local

```sh
node --import tsx --test test/visit-route.test.ts test/visit-screen.test.ts test/onii-visit-file.test.ts test/visit-day.test.ts test/visit-door.test.ts test/visit-comparison.test.ts test/visit-local-actions.test.ts test/visit-reconciliation.test.ts test/dreams-market-journey-policy.test.ts test/onii-daily-archive.test.ts test/onii-fiscal-import.test.ts
python3 -IB -m unittest discover -s infra/visit-comparison
node infra/visit-comparison/test-onii-screen.cjs
```

## Rubi 2.0 — candidatos de aproximação, 24/12/2026

No lote privado observado (24 eventos, 1.960 quadros), o seletor encontrou zero aproximações estritas; 376 quadros tinham zonas concorrentes. A ausência de um trecho elegível não prova ausência de uma compra. O seletor `infra/visit-comparison/display_cues.py` mantém o modo original como padrão e acrescenta um modo optativo de conferência pela proximidade projetada do torso e deslocamento de aproximação/afastamento, com margem entre zonas. Não confunde sobreposição de uma caixa de detecção com retirada/devolução. Multi-pessoa, empate, lacuna, perfil inadequado, identidade do tracker alterada e qualidade insuficiente continuam interrompendo a associação. As distâncias normalizadas são limiares de triagem ainda não calibrados em campo; não são metros nem medida de acurácia.

Validar em modo leitura, comparando os dois seletores no mesmo lote e a dupla de vídeos originais. Separar casos de balcão com nova marcação, vendas pelo aplicativo e outras sem uso do quadro. Confirmar retirada e devolução visualmente; o mesmo item nos dois ângulos conta uma vez. Não inferir quantidade do cupom nem chamar IA indiscriminadamente. A contagem final fica inconclusiva se cobertura, identidade temporal, sincronismo ou evidência do produto não forem suficientes. O modo complementar não está conectado ao leitor da Cloud ou publicado no cliente.

### Resultado de campo e localização de janelas (24/12)

A leitura somente de metadados do lote de 24 eventos (23 analisados, um fora dos critérios) retornou 1.723 quadros, 412 elegíveis estritos e 778 no modo proximidade (+366, +88,8%). Ambos retornaram zero trajetos completos. Quadros elegíveis incluem pontos distantes do expositor; não equivalem a aproximações verificadas. Os agregados não permitem localizar a causa temporal sem nova leitura da mesma timeline verificada.

O diagnóstico optativo reutiliza exatamente o fluxo aceito pelo seletor existente. Separa quadros próximos por zona e distantes, sequências curtas/longas/delimitadas, limites observados (incluindo começo e fim do evento), quebras por qualidade, lacuna, concorrência e tracker, e motivos das avaliações de trajetória completa rejeitadas. Uma janela local de triagem exige pelo menos três observações consecutivas válidas da mesma zona e tracker, duração de 1–20s. Não atravessa quadros excluídos, lacunas, troca de zona ou tracker, nem combina eventos. Não implica aproximação completa, contato, retirada, devolução, contagem, visita ou venda. Intervalos longos permanecem sinalizados sem corte arbitrário. As janelas são apenas ponteiros locais para revisão das imagens, com validação de índice temporal, não de integridade visual/sincronismo; o relatório standalone emite somente totais. Os critérios anteriores e o resultado fiscal não mudam. Testar visualmente retirada e devolução nas duas vistas antes de inferir quantidade.

### Janelas em campo e amostragem visual restrita

Na mesma amostra de 23 eventos em 24/12/2026, a auditoria optativa identificou 670 quadros próximos de expositores (freezer 551, prateleira 68, refrigerador 51), 108 elegíveis distantes, 71 sequências delimitadas e 238 curtas. As sequências delimitadas ocorreram em 19 eventos: freezer 57, refrigerador 9, prateleira 5; índices temporais nas duas câmeras em 60, só no CAIXA em 2, sem confirmação em 9. Houve 160 interrupções por espaçamento temporal. Não interpretar esses índices como sincronismo, ações, itens, visitas ou vendas.

`review_sampling.py` seleciona até quatro janelas de revisão qualitativa de eventos distintos, sem sobreposição, com índice nas duas câmeras, priorizando diversidade de zonas e duração observada. Os intervalos entre quadros são medidos separadamente da cobertura de vídeo. O leitor privado opcional revalida perfil, escopo e inodes, aplica `check_span` e `pair_jpeg` existentes antes de extrair três imagens distintas de cada câmera dentro da janela observada. O CAIXA usa a máscara fiscal congelada; a GERAL usa a união exata do corredor e um expositor convexo aprovado, ou somente o corredor se a geometria não suportar máscara convexa. Nunca usar a envoltória retangular, preencher imagens ausentes, publicar ou atribuir contagem pela coincidência de índices. A amostra é privada e temporária, sem upload, sem acesso de rede, sem IA e sem mudança no gravador. Quadros mascarados não são necessariamente anônimos; descarte a cópia de revisão após a conferência e não aumente o prazo da mídia original. Limite de quatro casos e seis imagens por caso; priorizar a estação principal. A confirmação depende da imagem e do relógio de cada câmera; os tempos aproximados do arquivo não provam sincronismo.

# AGENTS.md — regras obrigatórias do MonitorIA

Este arquivo é a primeira leitura obrigatória para qualquer agente, pessoa ou automação que altere o repositório.

## 1. Ordem das fontes de verdade

O GitHub é a fonte da verdade: antes de alterar, faça fetch, leia este arquivo e confirme a HEAD atual da `main`.

Quando houver conflito, use esta ordem:

1. código, testes e migrations atualmente no `main`;
2. `AGENTS.md`;
3. `README-CONTINUIDADE.md`;
4. `docs/PRODUCT-CONTRACT.md`;
5. `README.md`;
6. documentação operacional específica ainda mantida em `docs/`;
7. histórico do Git.

Documentos removidos ou commits antigos explicam como chegamos até aqui, mas não definem o estado atual.

## 2. Produto atual

- Produto: MonitorIA.cam.
- Domínio padrão: `https://monitoria.cam`.
- VIP: `https://vip.monitoria.cam`.
- Stack web: Next.js 16.3.8, React 19, TypeScript, Node 22.x, Supabase e Vercel.
- Slogan: importar de `src/lib/app-config.ts`; nunca duplicar texto.
- Nome e identidade: **a MonitorIA** (feminino) em toda a experiência do cliente.
- O slogan canônico é **“Sua câmera vê, a MonitorIA lembra!”**, sempre vindo de `src/lib/app-config.ts`.
- Essa escolha é deliberada e permanente; não restaurar o masculino por inferência gramatical, sem autorização expressa do responsável.

## 3. Agent congelado

O Core 1.0.3 permanece a fundação de compatibilidade. **O Agent 1.0.5 foi publicado oficialmente** na tag `agent-v1.0.5` (Windows 24/7 assinado, Store assinada, Linux x64 e ARM64), com manifesto de SHA-256 assinado Ed25519. Fonte: `docs/releases/MONITORIA-1.0.5-DISTRIBUTION.md`. A recomendação pública no painel permanece controlada por gate próprio até verificar URLs acessíveis sem autenticação.

**Não alterar `agent/**`, instaladores, hosts nativos, FFmpeg local ou workflows de release do Agent** em tarefas web/backend/comerciais. Manter correções do Agent em branches e validar a versão atual antes de distribuir. A atualização dos instaladores exige gate e autorização de publicação.

Atenção: `agent/package.json` ainda contém superfícies legadas 1.0.2. Não “corrigir” isso isoladamente. O contrato 1.0.3 usa `agent/src/index-v103.ts` e os workflows específicos de 1.0.3.

## 4. Standard e VIP compartilham o core

- Standard e VIP devem reaproveitar motores, componentes e contratos comuns sempre que possível.
- VIP não é um segundo produto técnico; comercialmente usa Projetos/pacotes próprios, mas todas as câmeras VIP usam o plano técnico `intensive`.
- “Online” nunca significa automaticamente “Monitorando”.
- Ausência de acontecimentos não prova falha.
- Continuidade entre câmeras/pessoas é correspondência provável e não biometria.

## 4.1. Regra permanente — câmeras dedicadas às integrações PDV

- Uma câmera explicitamente vinculada a terminal/zona de uma integração PDV ativa é **dedicada às vendas** na experiência do cliente, independentemente do fornecedor (PDV Legal, Syndata ou futuros). A regra é por câmera, não por organização inteira, e não depende de já haver vendas no período.
- A tela de Acontecimentos deve exibir nessa câmera somente vendas, cancelamentos/estornos, miniaturas, vídeos e análises vinculados à venda. Não mostrar acontecimentos convencionais duplicados dessa câmera, nem substituí-los por uma associação aproximada de horários. Preservar os registros de origem e a captura necessária para evidências.
- Câmeras não vinculadas à integração continuam mostrando acontecimentos convencionais e suas evidências. Respeitar organização, local, câmera e filtros; não ocultar acontecimentos das outras câmeras.
- Na tela Acontecimentos, usar um único gráfico com Dia (últimas 24 horas, padrão) e, para organizações com integração conectada, Mês (últimos 30 dias de calendário local), do intervalo atual ao mais antigo, acompanhando Vendas / Acontecimentos / Tudo. Acontecimentos independentes de todas as câmeras autorizadas, inclusive caixas; Tudo soma registros de venda e acontecimentos sem inferir vendas a partir de movimentos. Respeitar unidade, câmeras selecionadas, retenção e disponibilidade; não apresentar falhas como zero. Clientes sem integração veem apenas acontecimentos. Relatórios Diários preservam suas regras de agregação.
- Reutilizar o motor de evidências, cards, detalhes, filtros e relatórios existentes. O adaptador do fornecedor apenas normaliza vendas e vínculos; não criar layout ou motor paralelo. Uma venda sem vídeo deve informar que a evidência está pendente/indisponível, nunca inventar vínculo, estimativa ou perda. Com dois caixas na mesma câmera, exigir o vínculo exato terminal/zona.
- Homologar câmera exclusivamente PDV sem vendas, com vendas, escopo misto com câmera convencional, filtros por local/câmera, cancelamentos e ausência de integração; preservar o comportamento da PDV Legal e dos clientes sem integração.

## 4.2. Regra permanente — integração PDV única, independente do fornecedor

**Obrigatório ler e cumprir esta seção antes de iniciar qualquer integração de vendas, inclusive API, webhook, consulta local, arquivo ou novo ERP.** **Dreams Foods (PDV Legal) é a referência canônica de experiência, funcionalidades e qualidade para TODAS as integrações PDV, existentes e futuras, independentemente do fornecedor, transporte, instalação local ou VM.** Bom Preço (Syndata) é referência complementar para supermercado com operador, sem criar um padrão comercial ou de qualidade inferior ou paralelo. Nenhum precedente autoriza copiar IDs, credenciais, valores, configurações ou código específico. Uma integração nova não autoriza reconstruir o produto. Esta regra define o alvo obrigatório; não pressupõe que toda a implementação atual já seja genérica ou homologada.

### Padrão obrigatório de paridade com Dreams Foods

- Entregar o mesmo fluxo funcional e visual da Dreams Foods: dashboard operacional padrão, plano exibido como Integração quando gerenciado para PDV, período contratado visível, locais conectados contados por estabelecimento (não por computador), vendas como seleção inicial na tela de monitoramento para cliente integrado, acontecimentos das câmeras convencionais disponíveis nos filtros correspondentes. Não obrigar reinstalação/onboarding quando a operação paga em nuvem já está conectada e autorizada. Respeitar entitlement, preço, prazo, escopo e capacidades efetivamente contratadas.
- Aplicar o mesmo contrato de qualidade: vídeo original e evidências temporais suficientes, recuperação automática e diagnóstico das falhas, contexto completo do perfil e zonas versionadas, primeira contagem por trajetórias e segunda contagem independente, exclusão de celulares, cartões, chaves, equipamentos fixos e mercadorias preexistentes sem vínculo com a venda, interpretação contextualizada, cancelamentos separados e comparação fiscal como possível inconsistência, nunca prova de perda. Sem duplicar evidências, somar observações repetidas ou inventar dados ausentes.
- **Inteligência adaptativa em todas as integrações:** o plano comercial Integração não fixa uma única rota de interpretação. Escolher Econômico, Equilibrado ou Detalhado conforme a complexidade de cada acontecimento, mantendo autorizações técnicas e comerciais coerentes. Mesmo a rota econômica deve comparar até três quadros distintos disponíveis numa única chamada principal; aproveitar até quatro no Detalhado conforme a seção 5. Não aumentar chamadas por imagem. Não confundir essa política dos acontecimentos convencionais com as duas análises independentes da venda PDV.
- Toda melhoria comum validada na Dreams Foods deve ser implementada no core reutilizável e estar disponível às demais integrações mediante configuração e autorização, sem condicionamento ao nome do fornecedor ou cliente. Antes de homologar nova integração ou alterar uma existente, comparar com a referência Dreams Foods, registrar divergências e tratar capacidades ausentes como indisponíveis. Não considerar integração concluída apenas porque o recibo chega.
- Potengi/Inference é piloto de evolução; não migrar automaticamente outros clientes para motor experimental, não copiar orçamento de revisão Luna, configurações de VM ou valores comerciais. Promover melhorias somente após validação de qualidade e não regressão; manter os motores homologados até autorização de migração.

### A. Fronteira de responsabilidade

- O fornecedor só determina transporte, autenticação, driver/dialeto, consultas autorizadas, mapeamento de campos/estados/horários, estratégia de sincronização e capacidades efetivamente comprovadas. Implementar adaptador específico, isolado e versionado; reutilizar o módulo multi-fornecedor existente para fontes locais. API/nuvem não exige instalar conector local se já houver fonte remota autorizada.
- O core da MonitorIA é responsável por autorização, normalização final, identidade e revisões do recibo, deduplicação, filas, recuperação, vinculação câmera/zona/terminal, planejamento/captura/upload de vídeo, miniaturas, análise visual, duas contagens, comparação fiscal, apresentação, relatórios, saúde, observabilidade e comercial. Reutilizar os mesmos contratos, componentes e funções. Não duplicar motor, dashboard, instalador ou fluxo de cobrança por fornecedor.
- Antes de implementar, fazer inventário das funções existentes e apresentar mapa fornecedor → adaptador → contrato comum → funcionalidades. Localizar cada condição específica de fornecedor/cliente no caminho completo. **Novo cliente deve ser configurado, não codificado.** Não introduzir UUID de cliente, filial, Agent, câmera, terminal ou zona no runtime comum, nem depender de uma variável global de piloto para processar todos os clientes. Exceções atuais são dívida técnica temporária: generalizar mediante autorização, sem remover proteções nem migrar clientes existentes por conta própria.
- Se uma função comum reconhecer exclusivamente PDV Legal/Syndata ou uma organização específica, tratar isso como bloqueio de reutilização: generalizar o ponto mínimo por configuração/autorização e capacidades explícitas, testar regressão nos dois precedentes antes de acrescentar um terceiro fornecedor. Não copiar o caminho específico para criar uma terceira exceção. Não fazer refactor amplo desnecessário; compatibilidade e isolamento têm prioridade.

### B. Contrato fiscal e matriz de capacidades

- Identidade estável e escopada: organização, integração/módulo, fornecedor, estabelecimento/filial, terminal e ID de venda; revisão monotônica/idempotente; moeda/quantidades decimais exatas; horários com fuso conhecido e instantes normalizados; abertura, pagamento/recebimento, cancelamento/estorno, quantidade bruta, cancelada e valor quando comprovados. Não inferir terminal por proximidade de horário. Verificar colisões entre lojas, terminais, módulos e fornecedores, reenvios e revisões.
- Manter dimensões separadas: venda paga, estorno total, cancelamento parcial de itens, desistência/orçamento e estado desconhecido. Desconhecido não é zero nem venda paga. Quantidade líquida deve respeitar a semântica comprovada da fonte; não confundir quantidade de linhas, unidades, itens pesáveis/fracionários ou valor monetário. Não classificar perda/furto a partir da origem fiscal.
- Levantar matriz de capacidades antes de codificar: identificação estável de venda, filial/terminal, início/fim, pagamento, cancelamento total/parcial e revisão tardia, linhas de produto (identificador/descrição, unidade, quantidade e cancelamentos), limites de consulta, latência e disponibilidade histórica. Classificar cada campo como comprovado, ausente ou ainda não validado. Expor dados disponíveis pelo contrato comum; ausentes ficam indisponíveis, nunca inventados. Não descartar nomes/quantidades de itens que o fornecedor oferece só porque o contrato antigo era agregado; evoluir contrato versionado e retrocompatível de ponta a ponta (leitor → outbox → API/DB → projeção → UI), com minimização de dados. Não enviar dados pessoais, cartões ou credenciais desnecessários.
- Usar amostras reais autorizadas e sanitizadas para validar a semântica no banco/API, incluindo valores NULL/default (ex.: hora zero não comprova cancelamento), pagamento, troco, totais, caixas e estornos. A fonte local é somente leitura, com permissões mínimas, transações curtas, paginação indexada/limitada, timeout e backoff. Sem SQL arbitrário pelo painel, sem escrita no ERP ou exposição de banco à internet. Fonte remota respeita autenticação, limite, expiração, retentativa e termos autorizados.
- Configuração/segredos por organização/local/instalação, revisionados, pausáveis e revogáveis; segredos locais em cofre, nunca em logs/chat/comandos. Reutilizar pareamento do host quando possível e instalação independente autorizada quando necessário. Não distribuir instaladores nem mudar Agent congelado sem gates próprios (seção 3).

### C. Fluxo único de vendas e evidências

**Horário fiscal colapsado e captura em nuvem:** quando abertura e recebimento coincidirem exatamente no minuto, não presumir duração zero nem que dez segundos de cada lado cobrem o atendimento. Nos workers Linux Inference autorizados, somente para cancelamento integral explícito sem outro recibo conhecido concorrente no mesmo terminal, planejar uma janela estimada limitada de 60s antes até 70s depois do minuto informado, preservando identidade fiscal, zona congelada, vídeo original, limites de duração/bytes e retenção; não alterar as vendas existentes nem a captura legada. A janela é evidência candidata, não prova de que todo movimento nela pertence ao recibo. Medir sucesso de captura e atribuição visual; não confundir redução de falha com confirmação da causa nativa. Registrar finish_reason e uso de tokens do Qwen sem conteúdo/credenciais; respostas truncadas não são contagens confiáveis. Validar orçamento de geração sem reduzir evidências nem adicionar chamadas pagas.

**Contingência de vendas com múltiplos trechos:** o worker V4 mantém o fluxo V3 de contingência limitado a trechos novos da venda multipartes ainda não analisados, excluídos os resultados existentes antes do limite e em ordem do mais antigo. Preservar versões, escopo, autorizações e histórico; não somar contagens de trechos, não declarar resultado da venda inteira a partir de uma contagem parcial. A análise unificada de vendas longas exige homologação própria antes de publicar uma classificação fiscal.

**Acontecimentos locais da Dreams Foods (decisão de 13/12/2026; ativação ainda pendente):** para as câmeras autorizadas no Inference, o objetivo é YOLOX/rastreamento/regras determinísticas primeiro, Qwen local somente para fatos que exigem interpretação, sem Luna, Ling ou outro provedor externo em acontecimentos convencionais. Na venda fiscal V4, conservar Qwen primeiro, Luna independente somente se a quantidade anterior não coincidir com o cupom elegível, e Luna contextual somente quando a segunda não confirmar. Manter as exceções de cancelamento, medidas, estorno, vídeo incompleto e atribuição entre caixas. Não reduzir cobertura ou preencher fatos desconhecidos com zero; não transformar mera presença em entrada, atendimento, fila ou abertura/fechamento sem evidência/calibração. Reutilizar a ingestão, identidade, perfil, quadros, vídeo, retenção e publicação atuais; não duplicar captura ou jobs. Antes de desligar a rota externa para acontecimentos, homologar a ponte autenticada de produção, lease/idempotência, JSON compatível e evidência real, preservar estados inconclusivos e testar isolamento, retomada, alertas e rollback. Após ativar o modo local, falhas devem permanecer pendentes/inconclusivas ou ser recuperadas localmente, sem fallback pago silencioso. Medir desde o horário efetivo de ativação, distinguindo eventos YOLOX, complementos Qwen, chamadas externas fiscais, tempo de fila, CPU/RAM, cobertura, qualidade e armazenamento. Não confundir ensaio offline com operação real, nem ampliar a outras unidades/clientes sem autorização e evidência de capacidade.

**Escala econômica do Inference:** priorizar a venda elegível mais antiga, excluindo trabalhos já processados antes de aplicar limites de consulta. Não reabrir resultados terminais, roubar leases nem aumentar chamadas de IA para reduzir fila. Medir vazão sustentada, p95 de espera e duração, CPU/RAM do host, captura, falhas e custo por venda. Qualquer aumento de concorrência deve ser comparado ao mesmo modelo, resolução, amostragem e critérios de evidência, com benchmark em vídeos conhecidos e anotação humana; concordância com o cupom não prova acurácia. Preservar as revisões autorizadas até validação de precisão; não reduzir quadros, resolução ou critérios para caber mais câmeras. Escalar primeiro na infraestrutura existente, com limite de recursos, retomada e rollback; não migrar outros clientes sem autorização.

**Regra de encerramento sequencial PDV (12/12/2026):** para venda paga em unidades, sem cancelamento/estorno e com gravação completa, uma contagem visual positiva igual ao total fiscal encerra a conferência como Compatível, mesmo com limitações de visibilidade. É uma opinião indicativa de quantidade, não prova de entrega. Só executar a próxima chamada de IA se a anterior não sustentar uma quantidade igual ao cupom; nunca copiar a quantidade fiscal para a contagem. Preservar cada resultado anterior, as autorizações, a segregação por caixa e as exceções de medidas comerciais e evidência incompleta. Não somar trechos automaticamente. O filtro de divergência deve usar a mesma resolução da lista e do detalhe.

**Revisão contextual de checkout compartilhado (Inference V4):** manter as duas primeiras análises independentes e restritas à zona individual congelada do terminal fiscal. Quando o fluxo já exigir a terceira análise e a câmera possuir múltiplos caixas autorizados da mesma filial e versão de perfil, usar uma superzona delimitada pela envoltória dos balcões (incluindo divisor e superfícies compartilhadas; nunca liberar a imagem inteira). Extrair quadros reais do MP4 original verificado; não ampliar um recorte já mascarado, nem modificar a zona vinculada ao terminal. Exigir janela fiscal sincronizada sem registro concorrente em outro terminal e vínculo visual dos produtos ao mesmo atendimento; se houver compra simultânea, dúvida de atribuição, zona/versionamento inválido ou recuperação indisponível, conservar a zona original ou resultado inconclusivo. Nunca somar automaticamente contagens de dois caixas, copiar quantidade do cupom ou confundir objetos de outro cliente. Preservar evidência/escopo/horários da revisão em diagnóstico interno. Sem quarta chamada, sem alterar as duas primeiras análises, sem migração do motor legado, sem reanálise indiscriminada do histórico. Validar caso real compartilhado, compra simultânea, caixa único e revisão de perfil antes de promover.

**Estado único de apresentação de TODAS as vendas — obrigatório:** independentemente de ERP, Windows/Android/Linux/VM, motor legado ou Inference, mostrar **Processando** enquanto existir captura/retry, submissão visual/recuperação automática elegível, primeira análise ou revisão autorizada ainda em execução/na fila. Não publicar contagem intermediária, Compatível, Divergência ou Não verificado enquanto a conferência não terminou; não confundir ausência temporária do ACK/submissão ou contagem nula com conclusão inconclusiva. Consultar estados duráveis, identidade/hash do vídeo, política efetiva da fila e expiração, sem supor uma chamada adicional de IA. Só exibir Não verificado após resultado terminal inconclusivo, falha terminal, expiração ou vídeo comprovadamente indisponível/incompleto sem recuperação restante. Se houver resultado terminal com evidência válida, mostrar a comparação correspondente. Não deixar registros antigos sem trabalho real eternamente processando. Preservar título fiscal de venda/cancelamento/estorno e o mesmo status em card, detalhes e filtros. Testar inclusive vídeo pronto sem submissão (recuperável), revisão pendente/falha/concluída, múltiplos trechos, expiração e motores distintos. Não migrar o motor da Bom Preço nem aumentar chamadas de IA por esta regra.

**Padrão visual permanente de TODAS as vendas (PDV Legal, Syndata e quaisquer integrações, locais ou em VM):** cada venda com vídeo íntegro deve oferecer três quadros reais do próprio vídeo, em ordem cronológica: **Início, Meio e Fim**, com a imagem do meio como capa do card, miniatura e poster. Em vendas com vários trechos, início/meio/fim referem-se à venda inteira, não a três imagens de cada trecho. A galeria é independente do motor de análise (Inference/Qwen/Luna ou fluxo legado), do número de chamadas, dos quadros selecionados para a IA e da expiração das sessões temporárias de IA. Gerar/persistir os quadros a partir do MP4 verificado, com autorização, hashes, proporção original e mesma retenção do vídeo; recuperar automaticamente vídeos já existentes sem reanálise ou nova chamada de IA. Nunca duplicar imagens para simular cobertura, usar uma imagem de outra venda, esticar a imagem ou apresentar a miniatura inicial como se fosse o meio. Se faltar vídeo/evidência, informar indisponibilidade parcial e preservar o registro fiscal. Testar capa intermediária, três imagens, ordem, múltiplos trechos, histórico, ausência de vídeo, retenção e regressão Bom Preço/PDV Legal antes de publicar.

**Roteamento operacional autorizado em 12/12/2026:** Ideal Life e Potengi, quando associados aos workers Linux Inference autorizados, utilizam o fluxo V4, sem ingresso fiscal duplicado no fluxo antigo. Bom Preço permanece no motor anteriormente homologado até autorização de migração. Nenhuma mudança de motor pode modificar o contrato visual acima.

**Qualidade visual de câmeras PDV — requisito obrigatório, independente do fornecedor:** a economia de captura dos acontecimentos convencionais não é critério suficiente para uma câmera fiscal. Não escolher automaticamente a fonte de menor resolução nem homologar uma integração apenas porque o vídeo existe. Conferir a fonte efetivamente configurada no equipamento, resolução nativa, codec, FPS e bitrate dos MP4s originais, qualidade efetiva do recorte histórico e dos quadros entregues às duas análises. Comparar com os precedentes homologados da mesma modalidade de atendimento (mercado autônomo ou supermercado com operador), considerando distância, dimensão do objeto em pixels e velocidade de passagem. Se a imagem não sustentar a interpretação, ajustar a fonte da mesma câmera, preferindo H.264 com detalhe suficiente, sem impor a preferência econômica de substream; 640×480 a 720p e aproximadamente 256–600 kbps são referências iniciais, não garantias de precisão ou limites universais. Preservar os tetos de segurança de bytes, prazos, CPU, disco, rede, retenção, concorrência, quantidade de quadros e custo de IA; não liberar bitrate/resolução ilimitados nem alterar todas as câmeras por efeito colateral. Se a fonte atual admitir ajuste no DVR ou substituição validada pelo Agent instalado, usar esse caminho sem reinstalação, sem excluir/reparear câmera, sem mudar IDs, zonas, vínculos fiscais ou credenciais no backend. Planejar a troca fora de venda em andamento, preservar evidências e fila, validar primeiro a nova fonte e manter retorno à anterior. Uma eventual política de qualidade por câmera enviada remotamente exige contrato compatível com a versão instalada, autorização e homologação nativa próprias (seção 3); nunca presumir que um campo do backend muda o stream local. Confirmar próxima venda real por terminal, vídeo, quadros, duas análises e estabilidade após a mudança. Se não houver acesso à configuração local ou a imagem real, registrar bloqueio explícito, não declarar qualidade corrigida.


**Continuidade da recepção fiscal — gate obrigatório:** antes de liberar qualquer alteração de perfil, zona, autorização, fila, banco ou backend PDV, testar o contrato real de controle do conector, recepção de nova venda em cada terminal, reenvio idempotente, histórico e geração de novas evidências. Nunca considerar HTTP 200, Agent online, gráfico ou mapeamento visual suficientes para provar recepção fiscal. Controle, ingestão e planejamento devem resolver a mesma identidade estável e zona versionada; uma ativação que invalide a autorização fiscal deve falhar atomicamente. Após a publicação, conferir a chegada real das vendas e investigar atraso durante expediente sem confundir ausência de movimento com falha. Preservar fila fiscal, token, revisão, histórico e isolamento; não criar vendas falsas em produção. Testes sintéticos somente em ambiente isolado ou transação integralmente revertida.


**Continuidade de perfis e zonas — obrigatória para todos os fornecedores:** a edição de uma câmera deve criar uma versão, nunca invalidar vínculos fiscais ou mídias anteriores. Separar o identificador estável do caixa da zona física versionada. Congelar a versão da zona em cada ordem de trabalho, incluindo todas as partes de uma venda; preservar vídeo, miniatura, JSON, contagens, hashes e autorização do histórico até a retenção aplicável. A ativação deve ser atômica, validar correspondência inequívoca de cada caixa no mesmo tenant/câmera e manter o perfil anterior ativo se não for possível. Nunca remapear evidência histórica, relaxar isolamento, forçar reanálise, editar polígonos já usados ou apagar clipes para satisfazer uma chave estrangeira. Testar histórico, fila em andamento, próximas vendas, ambos os caixas, alterações ambíguas, revogação, PDV Legal e fornecedor local antes de liberar. Câmeras convencionais devem manter o comportamento atual. Esta regra define o contrato obrigatório, não declara a implementação já homologada.


- O recibo fiscal validado é a ordem de trabalho, independente de movimento ou acontecimentos comuns. Autorizar entitlement, escopo de integração, instalação, câmera, perfil ativo, terminal/zona e janela temporal antes de criar/entregar cada trabalho. Dois caixas na mesma câmera exigem vínculo e máscara corretos; câmera convencional continua independente (seção 4.1).
- Priorizar evidência recente ainda recuperável, não permitir que backlog antigo bloqueie novas vendas. Planejar partes com motor comum; registrar início estimado quando necessário, cobertura e partes ausentes; preservar vídeo original, confirmação verificável de upload/miniatura e submissão visual. Lease, ACK idempotente, retry limitado, backoff, expiração explícita e recuperação de arquivo já enviado sem duplicar análises. Não apagar trabalho/arquivo sem ACK ou política autorizada; não reprocessar histórico indiscriminadamente. Não prender buffer, memória ou disco indefinidamente.
- Reutilizar primeira contagem por trajetórias e segunda contagem independente dos produtos físicos visíveis no balcão, respeitando política de IA, zona mascarada, confiança/corroboração, limites e autorização de custo. Configurar as duas por integração autorizada, sem criar worker ou prompt específico por cliente. Segunda contagem não é soma de quadros/partes, nem necessariamente quantidade da venda; não usar quantidade fiscal para forçar a visão. Distinguir resultado publicado, pendente, inconclusivo e não habilitado; zero comprovado não equivale a ausência de evidência. Não contar celulares, cartões, chaves, terminais e objetos pessoais. Não baixar critérios de publicação para obter número positivo. Se o responsável autorizar liberar contagens com teste inicial inconclusivo, usar o opt-in existente, preservando critérios por execução, escopo e limites.
- Dashboard padrão das vendas: mesmos cards, filtros, gráficos, detalhes, miniatura e vídeo reproduzível, itens fiscais quando disponíveis, totais/cancelados, primeira e segunda contagem separadas e interpretação clara das limitações. Em organizações integradas, manter filtros de locais compactos, conectados primeiro (ordem estável), três colunas no mobile quando couberem; em quantidade par de locais com sobra, Todos os locais pode ocupar a linha inteira. Exibir itens do cupom logo abaixo do vídeo. Ícones de polegar indicam a classificação automática Compatível/Divergência, nunca voto humano ou prova de perda; estados pendentes e não verificados permanecem neutros. A visualização mensal deve respeitar escopo/retentividade e limites de leitura, não executar IA nem converter erro de consulta em zero. Reutilizar `PdvMonitoringSale` e componentes existentes, nunca uma página paralela por ERP. Comparar somente grandezas comparáveis e coberturas suficientes. Diferenças são possíveis inconsistências a revisar, não prova de perda. Não inventar itens ausentes nem duplicar a venda como acontecimento.
- Processamento visual/IA no backend/nuvem conforme o contrato existente; conector fiscal não roda IA/FFmpeg próprio nem captura novamente as câmeras. Proteger a operação do caixa: fila persistente em disco, paginação/concorrência limitada, limpeza conforme retenção, recuperação após restart/internet, watchdog/limites onde suportados. Medir CPU/RAM do computador e separadamente do Agent, FFmpeg, conector e ERP quando possível, latência de consulta, filas e disco em horário comparável de expediente; não apresentar telemetria global como consumo exclusivo da MonitorIA.

### D. Gates obrigatórios para liberar um fornecedor ou cliente

Registrar evidências no PR/handoff: fornecedor/versão, capacidades, ambiente, commits, versão do Agent/conector, escopo autorizado e resultado de cada etapa. Marcar pendência explicitamente. **Conexão, pareamento, teste unitário, venda recebida, build ou status online isolados NÃO são homologação ponta a ponta.**

1. **Descoberta:** documentação/amostras e consultas somente leitura; conciliar total e quantidade com o ERP para vendas reais de cada terminal, estorno/cancelamento suportado, casos ausentes e ambiguidades; confirmar fuso, latência e identificadores. Sem evidência, registrar bloqueio da capacidade.
2. **Contrato:** testes do adaptador com fixtures sanitizadas reais + casos inválidos; replay, revisões/cancelamentos, duplicidade, timeout/offline/restart, fila/ACK e isolamento entre tenants, módulos, fornecedores e terminais. Testar ida e volta de cada campo disponível até a UI, incluindo nomes/quantidades quando oferecidos.
3. **Core e regressão:** executar testes compartilhados do PDV Legal e Syndata e do novo adaptador; câmera dedicada sem vendas, com vendas, câmera convencional e escopo misto; dois caixas, filtro por câmera/local/período; clipes novos na frente de atrasados, recuperação e expiração, vídeo parcial/ausente, ambas as contagens e cancelamentos. Verificar não regressão de clientes sem PDV. Não criar testes específicos que apenas comprovam a existência de uma condição hardcoded.
4. **Homologação local/remota:** conferir autorização/entitlement e configuração do módulo, leitura real e recebimento recente; uma venda paga real por terminal autorizado deve ter recibo correto, vídeo da venda e zona/caixa corretos, miniatura/galeria, análise persistida, comparação e apresentação no mesmo dashboard da Dreams Foods/Bom Preço. Conferir execução da segunda contagem (inclusive inconclusiva legítima, não inventar resultado); avaliar acurácia com amostras visuais conferidas por humano, casos múltiplos e cancelamentos quando disponíveis. Se não houver evidência real, status permanece piloto/pendente.
5. **Estabilidade:** medir durante expediente sob vendas reais, testar retomada após restart/rede, fila crescendo e drenando, ausência de duplicatas, consumo e latência compatíveis com o caixa. Definir metas/limites com hardware e volume reais; não declarar melhora causal sem comparação equivalente. Relatar códigos de falha, backlog, idade da fila, expirações, proporção com vídeo e contagens, custo por execução. Logs não contêm segredos.
6. **Publicação:** autorização explícita e rollback por configuração da integração; preservar clientes, dados fiscais, vídeos, preços e entitlement. Cortesia segue seção 6.1. Separar documentação, web/backend, conector e release nativa; executar somente checks pertinentes (seção 9). Sem publicar instalador ou alterar produção sem aprovação. Checklist final identifica o que é comprovado e o que continua pendente.

### E. Mapa técnico atual para evitar reinvenção

Começar pela leitura da HEAD atual e confirmar paths (nomes legados `pdv-legal` não justificam duplicar funções). Referências existentes:

- Fiscal local: `pdv-connector/provider.py`, `syndata_reader.py`, `syndata_adapter.py`, `outbox.py`, `module_runtime.py` e `README.md` nesse diretório; projeção `src/lib/pdv-module-sales.ts` e `src/pdv/local-monitoring-sale.ts`. Fiscal remoto: `src/pdv-legal/live-worker.ts`, `tabletcloud-api.ts`, `contract.ts`.
- Vínculos/evidências: `src/pdv-legal/integration-assignment.ts`, `sale-clip-plan.ts`, `sale-clip-reconciliation.ts`, `sale-clip-recovery.ts`, `src/pdv/local-receipt-clip-plan.ts`, `local-receipt-clip-queue.ts`; rotas comuns `app/api/agent/pdv/sale-clips/` e `pdv_temporal_sessions`/`pdv_sale_clips`.
- Análise/contagens: `src/pdv-legal/temporal-ingestion.ts`, `temporal-runtime.ts`, `temporal-zone.ts`, `counter-review-runtime.ts`, `counter-review-selection.ts`, `supplementary-review.ts`, `sale-visual-evidence.ts`, `sale-evidence-presentation.ts`; `pdv_counter_review_controls` e `pdv_counter_review_runs`. A segunda contagem automática é opt-in controlado; uma análise inconclusiva permanece inconclusiva.
- Produto: `app/dashboard/events/page.tsx`, `app/dashboard/events/pdv-sale/page.tsx`, `src/pdv-legal/monitoring-sales.ts`, relatórios e gráficos existentes. Testes: `test/agent-pdv-sales-view.test.ts`, `test/pdv-supplementary-review.test.ts`, `test/android-pdv-fresh-evidence-priority.test.ts` e demais suites PDV existentes. Buscar contratos e testes antes de criar outros.

## 5. Política de IA — migração definitiva Luna

- Acontecimentos generativos: mesmo na rota econômica, comparar até três quadros disponíveis (início, pico, fim) em uma única chamada principal; no Detalhado, até quatro. O nível de interpretação e a quantidade de imagens não são quantidade de chamadas. Integrações usam roteamento por complexidade do acontecimento, sem fixar uma única rota pela denominação comercial. Não abrir chamadas extras por imagem nem reanalisar histórico automaticamente. Quadros ausentes devem ser diagnosticados, nunca duplicados ou inventados; quadro único é evidência estática, não prova de transição. A coleta multiquadro do Agent precisa de homologação e publicação próprias; não confundir aceitação no backend com captura instalada.


Fonte técnica: `src/ai/model-policy.ts`.

- Standard e VIP OpenAI: `gpt-6-luna`.
- `gpt-5-nano` é histórico financeiro, não modelo operacional (encerramento 11/12/2026).
- O vínculo com Projeto VIP, não o plano `intensive` nem o nome do modelo, permite Ling.
- Visão estruturada usa `low`; rota econômica Standard não crítica usa `none`, salvo câmeras temporais específicas. Não alterar PDV ou Ling.
- Pesquisa IA continua determinística sempre que possível; OpenAI é fallback quando necessário.

Piloto de imagens VIP autorizado em 26/10/2026: `MONITORIA_VIP_VISION_MODEL=inclusionAI/Ling-3.0-flash-VL`
seleciona Ling via DeepInfra somente nas imagens VIP, incluindo perfil inicial.
Standard e Pesquisa IA mantêm a política acima. Regras e reversão: `docs/operations/VIP-LING-PILOT.md`.

## 6. Supabase e Vercel

Acesso de inspeção pode ser usado para diagnóstico.

Sem pedido explícito do responsável:
- não aplicar migration;
- não executar `update`, `delete` ou alteração de configuração em produção;
- não mudar variáveis de ambiente;
- não disparar deploy manual;
- não alterar domínio ou billing.

Migrations já aplicadas são histórico executável: **nunca apagar ou reescrever migrations antigas**.

Projeto Supabase MonitorIA: `xwejfayeackbrilipgrj`.
Projeto Vercel MonitorIA: `prj_5YEoHm2nwgMhcQZooDGSYm4okdvk`.

## 6.1. Regra permanente — teste estendido e homologação comercial assistida

Quando o responsável autorizar um período de testes maior que o trial convencional, uma implantação assistida ou uma cortesia antes do início comercial, **usar o mecanismo existente de assinatura gerenciada com cortesia (`managed_monthly`)**, homologado na Dreams Foods e reaproveitado no Bom Preço em 08/12/2026. Não criar outro tipo de trial, assinatura, exceção global de entitlement ou fluxo de cobrança para essa finalidade.

- O trial Standard automático de 24 horas permanece inalterado. A cortesia gerenciada é uma modalidade assistida, não uma execução, extensão ou reinicialização de `trial_runs`. Não consumir o trial convencional para liberar uma homologação técnica.
- Antes de qualquer alteração, conferir a organização, câmeras, locais, vínculos ativos do Agent, perfis, assinaturas existentes, preço negociado e datas. Registrar somente o escopo e prazo autorizados pelo responsável; não copiar IDs, valores, datas ou quantidade de câmeras de outro cliente. Se o prazo não estiver definido, obter a autorização específica antes de conceder ou estender a cortesia.
- Reutilizar `billing_accounts.metadata.managedMonthly` (versão 1, `monthlyAmountCents`, `cameraCount`, `siteCount`, `cameraIds`, `configuredAt`), preservando demais metadados e o valor comercial acordado. Usar `source: "managed_monthly"`, `courtesy_until`, `max_cameras` e indicação de cortesia sem cobrança conforme o caso. Não substituir o preço comercial gerenciado pelo preço de catálogo do plano técnico.
- Criar ou ajustar `camera_subscriptions` **somente para as câmeras autorizadas**, com `status = 'active'`, plano técnico e versão de preço de catálogo compatíveis, período delimitado e `metadata.source = 'managed_monthly'`, `authorized_setup = true`, `courtesy_until` e `no_charge = true` quando a cortesia for gratuita. Manter o plano técnico da câmera coerente com a assinatura. Para piloto de evidências PDV que exige `intensive`, usar esse plano na câmera de caixa. Outras câmeras devem manter seus planos e autorizações originais.
- Para cortesia gratuita sem renovação, manter `cancel_at_period_end = true`, `grace_ends_at` no limite autorizado e nenhuma cobrança/renovação automática programada para a cortesia (verificar `next_invoice_at` e jobs de faturamento; não alterar cobranças legítimas de outros serviços/contratos da organização). Não fabricar pagamentos, faturas pagas ou contratos. O início da cobrança e qualquer prorrogação dependem de autorização do responsável. Ao prorrogar, atualizar datas coerentemente, manter o escopo e registrar a justificativa.
- Manter `entitlement_enforcement_enabled = true`. Não desabilitar a fiscalização comercial, não alterar RLS/autorização de tenant, não habilitar todas as câmeras cadastradas e não usar `operational_access_enabled` como substituto do entitlement: essa opção tem finalidade operacional distinta.
- Aplicar somente mediante autorização explícita de produção, com operação transacional, escopo por organização/câmera/Agent, proteção contra duplicatas e registro em `audit_logs` do plano, início/término, motivo e natureza gratuita. Preferir os fluxos administrativos existentes; quando for necessária manutenção de dados autorizada, seguir a seção 6 e preservar histórico, credenciais, pareamentos, perfis e dados de vendas.
- Verificar por leitura independente após a alteração: assinatura ativa e dentro da janela, câmera e plano corretos, quantidade de câmeras habilitadas, valor contratado preservado, ausência de cobrança não autorizada e expiração/renovação coerentes. Confirmar que o Agent recebeu a configuração e que existe captura real (quadros/buffer), acontecimento e vídeo. Em PDV, comprovar venda real associada ao terminal/zona e vídeo correto; entitlement ativo ou venda recebida isoladamente não significa evidência disponível. Registrar bloqueios de integração separadamente, sem declarar piloto funcional antes da validação.

Referências de operação: Dreams Foods (assinaturas gerenciadas com cortesia) e Bom Preço (uma câmera Intensivo, valor gerenciado preservado, cortesia de 24 horas sem trial convencional). Estes são precedentes do procedimento, não valores padrão para novos clientes.

## 7. Privacidade e segurança

- Credenciais de câmera permanecem locais e nunca devem aparecer no servidor, logs ou UI.
- Não implementar reconhecimento facial ou identificação civil.
- Não prometer leitura de placas.
- Nunca mostrar RTSP, senha, IP privado ou erro técnico cru ao cliente.
- Clarity pode acompanhar a landing pública VIP, mas **não deve carregar em dashboard, onboarding privado ou telas com evidências de câmera**.
- Buckets/evidências privadas usam acesso controlado/URL assinada conforme o fluxo existente.

## 8. Linguagem para o cliente

Evitar na UI comum: `ONVIF`, `RTSP`, `snapshot`, `frame`, `payload`, `token`, `endpoint`, `RLS`, `SMTP`, `polling`, `x64`, `Agent`.

DVR e NVR podem aparecer. Mensagem de erro deve explicar o que o cliente pode fazer.

## 8.1. Regra editorial obrigatória — gênero feminino

- Tratar o nome próprio como **a MonitorIA**, **da MonitorIA**, **na MonitorIA**, **pela MonitorIA**, **à MonitorIA** em TODA comunicação voltada ao cliente: landing Standard/VIP, /teste, SEO/metadados, dashboard e onboarding, relatórios, Pesquisa IA, suporte, e-mails e notificações.
- Manter o feminino mesmo quando se refira ao software ou serviço. Exemplo: “A MonitorIA encontrou...”, “dados da MonitorIA” e “A MonitorIA usa suas câmeras”.
- “A plataforma MonitorIA”, “a Pesquisa IA” e “a câmera” continuam gramaticalmente femininos; não alterar identificadores técnicos, URLs, IDs, nomes de tabelas, APIs, templates, marcas ou a semântica de termos como “o agente”, “o sistema”, “o conector”.
- **Exceção de integração aprovada:** o texto fixo do template Meta WhatsApp `monitoria_aviso_operacional_v1` deve continuar idêntico à versão aprovada até que `monitoria_aviso_operacional_v2`, redigida no feminino, esteja aprovada na Meta e configurada ponta a ponta. Não trocar texto nem nome de template já aprovado unilateralmente: isso pode interromper notificações de clientes. Todo novo template será no feminino.
- Antes de publicar nova copy, executar busca regressiva por `o MonitorIA`, `do MonitorIA`, `no MonitorIA`, `pelo MonitorIA`, `ao MonitorIA` e variantes em maiúsculas/minúsculas, ignorando apenas referências históricas e a exceção de template acima. Adicionar testes quando a frase for central ou disparada por integrações.

## 9. Entrega e validação

Fluxo oficial da BigCorps:
- GitHub é a fonte da verdade; trabalhar sempre sobre o estado atual do repositório. ZIP não é a entrega padrão.
- Implementações são executadas pelo Codex Cloud a partir de prompts definidos no chat. Se já houver uma branch da tarefa, continuar nela.
- Alterações médias/grandes usam branch temporária. Alterações pequenas e seguras só podem ir direto para `main` com autorização explícita. Nunca fazer merge na `main` sem aprovação explícita.
- Mudanças que exigem validação visual/web, depois de aprovadas, devem ser levadas à branch permanente `staging`, usada para Preview da Vercel. Não usar `staging` desnecessariamente para alterações sem validação visual.
- GitHub Actions fazem parte da validação; executar somente workflows relevantes. No MonitorIA, não compilar Agent/Windows/Linux/release nativa quando a alteração for somente web, dashboard, CSS, texto, documentação ou configuração de agentes. O Agent 1.0.3 continua congelado.
- Política anti-desperdício, obrigatório: ler `docs/operations/GITHUB-ACTIONS-COST-GATES.md` antes de editar CI, Agent ou criar workflows. Nunca reativar build Windows/Linux/assinatura em todo push ou PR. Para mudanças exclusivamente web/documentação, não executar gates nativos. Usar `workflow_dispatch` para suítes de upgrade nativo e releases; concorrência cancelável apenas para validação PR, nunca para builds assinados.
- Executar check/test e build somente conforme o escopo da mudança. Build local pode depender de variáveis disponíveis somente na Vercel; nesse caso usar check/test + GitHub Actions/Vercel do mesmo SHA conforme aplicável. Verificar erros de runtime quando aplicável.

Antes de considerar a implementação concluída, informar: branch, commit, arquivos alterados, testes executados, resultado, limitações/riscos e se está pronto para Preview, teste manual ou merge.

Não fazer push direto no GitHub sem pedido explícito.

## 10. Skills e revisão de agentes

- Skills são auxiliares e nunca prevalecem sobre código/testes/migrations atuais, `AGENTS.md` ou contratos canônicos existentes.
- As Skills oficiais `supabase` e `supabase-postgres-best-practices` (`supabase/agent-skills`) ficam no escopo do projeto para Codex e Claude Code. Use-as conforme o tema quando a tarefa envolver Auth, cookies/sessão, SSR Supabase, RLS, migrations, Postgres, índices, funções/triggers ou Realtime/Storage.
- Nenhuma Skill autoriza alteração de produção: sem migration ou `update`/`delete`/configuração em produção sem pedido explícito. Migrations antigas nunca são alteradas; continuam valendo as regras da seção 6.
- Fluxo preferencial: alteração pequena/trivial usa um agente; alteração crítica usa construtor + revisor independente. Nunca dois agentes escrevem simultaneamente no mesmo branch/worktree.
- Prefira revisão cruzada em auth/autorização, cookies e sessão Standard/VIP, migrations/RLS/Supabase, pagamentos/financeiro, APIs públicas, integrações externas, segurança/privacidade, grandes refactors e futura evolução do Agent 1.0.4.
- Para CSS, copy e alterações triviais, revisão por dois agentes não é obrigatória.
- MonitorIA Agent 1.0.3 continua congelado, conforme a seção 3.

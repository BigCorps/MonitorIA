# Jornadas de clientes — política local inicial (15/12/2026)

Decisão do proprietário: para a nova prevenção de perdas e contagem de circulação utilizar YOLOX, rastreamento e regras determinísticas, com Qwen local seletivo. Nenhuma chamada Luna, Ling, OpenCLIP ou outro modelo adicional nesta funcionalidade inicial. Não alterar o fluxo fiscal V4 já homologado nem as rotas convencionais de outros clientes. Qualquer revisão Luna futura exige decisão explícita.

Ideal Life: câmera ampla como fonte de acesso e circulação (zona 6 + zonas internas confirmadas); câmera dos caixas como evidência fiscal, não como contador adicional de entradas. Reutilizar perfil congelado, captura, ponte autenticada, evidência original e publicação. A ponte aceita apenas evidência temporal coerente e marca a origem local com market_local_evidence; as tags propostas pelo modelo não são confirmação. O painel anterior pode conter evidência legada e não constitui homologação local.

Métricas separadas: entradas, saídas, visitas completas, cobertura/inconclusivos, ocupação simultânea. Não somar detecções por quadro nem câmeras. Roupas e acessórios observáveis (cores, tipo de roupa, boné/chapéu, óculos, bolsas) podem auxiliar a interpretação dentro da trajetória observada; desconhecido quando não visível. Sem reconhecimento facial, embeddings de identidade, reaproveitamento de local_track_id entre eventos ou rastreamento entre lojas. Pessoas distintas no dia não equivalem a visitas: estimativa de reentrada é pesquisa futura condicionada à validação de privacidade, qualidade e política de retenção; não publicar como contagem exata. Ver docs/legal/PRIVACY-BOUNDARIES.md.

Antes de ativar: produzir relações de acesso no worker Inference a partir de trajetória observada e âncoras temporais, testar entradas/saídas, pedestres externos, múltiplas pessoas, oclusão, repetição, reinício, lacunas, zona/horário e cobertura fiscal. Qwen só para interpretação necessária; sem fallback externo da nova funcionalidade. Preservar prioridade fiscal. Não publicar suspeita de furto baseada somente em ausência de cupom, roupa, acessório ou presença. Esta política não comprova implantação na VM.

## Plano de ação versionado — 15/12/2026

1. Configuração visual reutilizável: objetivos, zonas de acesso e interior, sem dependência de cliente no motor comum.
2. Continuidade: sequência de registros, lacunas, oclusões e ambiguidades; IDs locais apenas no próprio evento.
3. Ponte local YOLOX/tracker + Qwen seletivo: homologar relações e âncoras do worker real, proveniência, recuperação e custo zero de IA externa para a nova função.
4. Cruzamento fiscal: reutilizar o contrato comum de vendas, escopo por unidade/câmera/terminal, cobertura e atrasos, pagamento, cancelamento parcial, integral, estorno, não pago e desconhecido separados. A primeira entrega é conciliação de contexto por terminal, sem vínculo individual. Revisões tardias exigem reavaliação idempotente antes de publicar.
5. Comportamentos relevantes: retirada, devolução, ocultação e saída com mercadoria; evidência temporal suficiente e revisão humana; sem afirmar furto automaticamente.
6. Vendas e Eventos/Tudo: Situação adversa com descrição e vídeo original, sem seção nova, sem duplicar venda nem sobrescrever título fiscal; ausência de compra isolada é atenção, não prova de perda.
7. Circulação e métricas: entradas, saídas, visitas completas, permanência, ocupação, horários de pico e conversão somente quando sustentada. Contagem agregada por câmera de acesso, sem somar quadros/caixas. Descrever cores de roupas e acessórios visíveis com YOLOX/Qwen na trajetória. Pessoas distintas por dia é estimativa ainda a qualificar; não construir identidade persistente, vincular descritores entre visitas ou prometer deduplicação de reentradas. Separar cobertura desconhecida de zero. Expor nos relatórios e Pesquisa IA existentes.
8. Homologação Ideal Life em produção: câmera ampla e caixa, dois terminais, comparar vídeos reais e cupons, falsos positivos e negativos, integridade, custo e capacidade.
9. Disponibilização progressiva: configurar outros clientes conforme cobertura e autorização; Bom Preço com apenas caixa mantém vendas atuais, sem conclusão sobre jornada da loja.

Status: etapas 1 e 2 no backend publicado; etapa 3 ponte disponível, worker/VM não homologados; etapa 4 conciliação de contexto em desenvolvimento; etapas seguintes não concluídas. Sem alterações de regras fiscais V4 nem revisão Luna nesta nova função.

### Apresentação inicial da situação adversa

Card e detalhe reutilizam o evento original e suas mídias, sem criar outro acontecimento ou modificar venda. Somente revisão visual de ocultação qualificada localmente, sem decisão humana e sem conflito com fluxo de caixa, recebe o título Situação adversa e status Divergência visual · revisar. Não equivale a divergência fiscal ou furto. Ausência de cupom não gera este card. O cruzamento individual com evidências do caixa, reavaliação de jornada, saída sem compra e garantia da disponibilidade de vídeo continuam pendentes. A mídia original permanece sujeita às regras de evidência/retenção; não declarar vídeo disponível quando ausente.

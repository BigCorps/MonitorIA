# Protect 1.1.0 R3 — revisão da versão nativa

## Referências

O build comercial 1.0.4 foi qualificado a partir de `540537b31172bc4ace98061650689b5ad7daf806`. A árvore `protect/pilot` coincide com a referência `5e132070202e7e6554c7b7fa55c2c277d43ebd27` do manifesto de baseline. O pacote público foi publicado com SHA-256 `7548cf4c8243a4153925353746eec2d8ed284f14e49ccb2c494d1ec80288fcbe`. A R2 foi assinada a partir de `2b0fb2a87b3273514b73a813af7b7e762ff62130` e preservada no seu rascunho original.

## Diagnóstico

Na R2, o pareamento orientava iniciar a proteção antes de ter aparelhos. A ação permitia iniciar com inventário vazio. Com o supervisor ativo, o assistente tentava adquirir o mesmo lock exclusivo antes de abrir a janela. O teste Windows reproduz a contenção e comprova que o arquivo que permanece após a liberação não bloqueia a operação. O relatório antigo não registra a etapa nem a exceção da falha após reiniciar, portanto a origem daquela tentativa específica continua aberta.

No Balcão, a consulta somente leitura de 4 de dezembro confirmou zero aparelhos na instalação nativa ativa e dois na instalação anterior revogada. Não foi feita redefinição ou migração de aparelhos entre vínculos.

## Comparação de comportamento

| Área | R3 e cobertura |
| --- | --- |
| Busca automática, fabricante e duplicidade | Duas observações recentes e conferência antes de gravar. A janela real foi exercitada com respostas simuladas. |
| Desconexão individual e em lote | O número de aparelhos deve corresponder às duas leituras de ausência. A janela com lote de dois e retorno parcial é testada. Endereço privado fixo requer uma segunda desconexão no modo individual. |
| Ethernet, Wi-Fi, gateway e ARP | O adaptador usa o mesmo resolvedor Windows da 1.0.4 e mantém o escopo autorizado. Uma interface indisponível é ignorada na enumeração e registrada. A execução com Ethernet, Wi-Fi e aparelhos reais segue para o campo. |
| Ausência, retorno, interrupção do roteador e IP novo | As transições do núcleo são comparadas com as da 1.0.4. Rediscovery, checkpoint, outbox e isolamento de eventos são exercitados por fixtures. |
| Pareamento e configurações | Os testes exercitam a primeira vinculação com transporte sintético, interoperabilidade DPAPI, guarda COM e adoção de dados da versão antiga. A reinstalação preserva os arquivos de teste. A migração com assinatura e credencial reais segue para o campo. |
| Início, parada, supervisor e Windows | O aplicativo diferencia parar de pausar para cadastrar. O pacote instalado exercita ambos os comandos e a preservação da preferência de inicialização. IPC, recuperação do núcleo e fim de filhos órfãos são validados. A retomada ponta a ponta sob Avast, logon e reinicialização real do Windows seguem para o campo. |
| Avisos, relatórios e histórico | A R3 usa o mesmo contrato de sincronização. A persistência local e deduplicação têm testes. Cada canal depende das preferências e da disponibilidade em produção. |
| Interface e diagnóstico | A janela principal e o assistente são testados em WinForms. A posição do diagnóstico é testada em diferentes larguras. Escalas de DPI em monitores reais seguem para o campo. O histórico técnico fica em diretório separado da configuração, com eventos limitados e campos sanitizados. |

A R3 é uma candidata interna. Preservar a R2. Não promover o binário no site ou na Store antes da validação prática.

## Qualificação automatizada

O [gate sem assinatura](https://github.com/BigCorps/MonitorIA/actions/runs/47432469531) aprovou o commit `670465090dee52e5f403e04d77088c084b0246e0`. Ambos os instaladores sem assinatura mediram 64.511.801 bytes e apresentaram SHA-256 `98f399c788092f5e4dbd95f4bb282c342fc92258a429e42e35cf5c6db5f057ec` nessa execução. Esses binários ficaram no runner. A geração assinada qualifica novamente o mesmo SHA, pois o Inno precisa reconstruir o pacote com o payload e o desinstalador assinados. A execução assinada preserva e confere os bytes finais no novo rascunho `protect-native-1.1.0-private-qa-r3`. O rascunho R2 permanece separado.

A execução Windows aprovou 238 asserções declaradas pelo núcleo, 51 transições comparadas, o assistente WinForms e a QA dos dois instaladores. A suíte Protect do backend passou 30 testes no workspace.

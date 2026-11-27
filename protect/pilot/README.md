# MonitorIA Protect · homologação na Casa Verde

O piloto acompanha uma maquininha na rede autorizada. A janela mostra o estado, a última detecção, o tempo sem detecção e os acontecimentos recentes.

## Instalação e primeiro teste

1. Baixe e execute `MonitorIA-Protect-Piloto-Setup.exe`. O instalador abre a janela da MonitorIA Protect e cria atalhos próprios no menu Iniciar.
2. Na janela, clique em **Identificar maquininha**. O cadastro funciona localmente e pode ser concluído antes de vincular os avisos.
3. Selecione a conexão autorizada da loja. Siga o assistente para desligar o Wi-Fi da maquininha, reconectar, reiniciar e dar um nome ao equipamento. Aguarde o Wi-Fi voltar antes de confirmar cada etapa.
4. Clique em **Iniciar / reiniciar** para aplicar a atualização à tarefa existente. Aguarde até aparecer **Conectada**. Você pode fechar a janela. Mantenha o computador ligado e a conta do Windows conectada. A tela pode ficar bloqueada. Após reiniciar o Windows, entre na mesma conta para retomar.
5. Com os avisos habilitados no celular, clique em **Testar aviso**. Na primeira vez, use um código novo gerado para a Casa Verde em **Instalador → Conectar computador**, com a mesma conta que ativou os avisos. O piloto usa esse código uma vez e preserva o computador de câmeras. Confirme o recebimento no celular.
6. Desligue só a maquininha ou seu Wi-Fi. Acompanhe **Verificando ausência** e **Ausente**, registre o horário do push, depois reconecte e confirme o aviso de retorno. A ausência é confirmada na primeira verificação saudável após 60 segundos contínuos sem evidência do terminal. Uma busca complementar em segundo plano tenta reencontrar o endereço.

O piloto usa pasta, tarefa e atalhos próprios. Para remover, use o atalho **Remover Piloto**. O histórico local permanece disponível para conferência. O instalador experimental precisa de assinatura Authenticode antes de distribuição regular. Siga a política de execução do Windows da loja.

## Acompanhamento de 24 horas

Comece em um computador Windows que possa ficar ligado, com uma única conexão estável. Anote o modelo e o fabricante físico, a operadora informada, o horário de cada ação, os horários de ausência e retorno, o recebimento no celular e qualquer falso positivo.

| Cenário | Conferência |
| --- | --- |
| Desligar a maquininha, desligar apenas o Wi-Fi, sair da cobertura ou alternar para 4G | Meça a latência do evento de ausência e compare com o horário do push. |
| Reconectar, reiniciar ou mudar o IP da maquininha | Confira a identificação do mesmo terminal, o tempo de retorno e se houve ausência indevida. |
| Repouso e uso normal do computador | Registre se a maquininha responde em repouso e se houve impacto no computador ou nas câmeras. |
| Desligar o roteador ou desconectar vários equipamentos | Confira se aparece interrupção da rede quando o roteador fica inacessível. |
| Interromper apenas a internet | Confira se o histórico local continua e se avisos vencidos deixam de ser enviados após a volta. |
| Encerrar a tarefa ou reiniciar o computador | Cronometre a recuperação e confirme a retomada após entrar no Windows. |
| Operar por pelo menos 24 horas | Clique em **Salvar diagnóstico**. Compartilhe o JSON e as anotações de horário. O arquivo omite credenciais e identificadores de rede. Para marcar um falso positivo confirmado, clique com o botão direito no histórico e escolha a opção correspondente. |

Uma ausência representa perda de detecção na rede autorizada. A compatibilidade depende da validação do modelo em campo.

## Homologação com várias maquininhas

Atualize na mesma conta do Windows para carregar o cadastro anterior. Clique em **Iniciar / reiniciar** uma vez para atualizar a tarefa. Use **Identificar maquininha** para confirmar um terminal específico ou **Busca automática** para selecionar candidatos encontrados na mesma rede. O fabricante exibido na busca automática é uma sugestão. O monitor ativo continua em execução durante novos cadastros.

Clique com o botão direito no equipamento para editar nome e operadora, escolher uma foto local, ajustar o tempo de ausência, pausar por uma hora, reativar ou remover. Fechar a janela recolhe a interface para a bandeja. O histórico permite selecionar a data, o tipo de acontecimento e o equipamento. Os horários usam o fuso de São Paulo na Casa Verde.

Valide a ausência de um terminal enquanto os outros permanecem conectados. Repita com vendas, tela apagada, troca de IP e perda geral da rede. Após as 24 horas, exporte o diagnóstico e registre o recebimento de cada push no celular.

### Pareamento comercial em homologação

O instalador compilado com o parâmetro NSIS `PROTECT_COMMERCIAL_API` usa a pasta, a tarefa agendada e as credenciais da edição comercial. A edição piloto mantém seus próprios dados e não usa códigos comerciais. Use somente o endereço HTTPS exato do ambiente aprovado, incluindo `/api/protect/installation`. O pacote comercial atual destina-se à validação interna.

Na Central Protect, selecione o estabelecimento, gere um código e cole em **Conectar local** no aplicativo. Na primeira confirmação do servidor, a instalação grava o estabelecimento autorizado. Para recuperar o vínculo, desvincule a instalação na Central e gere um novo código para o mesmo estabelecimento. A descoberta e o cadastro funcionam antes da ativação. O monitoramento contínuo só começa quando o servidor autoriza uma assinatura ativa, e volta ao modo de configuração após o vencimento sem apagar o cadastro.

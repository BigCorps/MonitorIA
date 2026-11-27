# MonitorIA Protect · homologação na Casa Verde

O piloto acompanha uma maquininha na rede autorizada. A janela mostra o estado, a última detecção, o tempo sem detecção e os acontecimentos recentes.

## Instalação e primeiro teste

1. Baixe e execute `MonitorIA-Protect-Piloto-Setup.exe`. O instalador abre a janela da MonitorIA Protect e cria atalhos próprios no menu Iniciar.
2. Na janela, clique em **Identificar maquininha**. Cole o código privado do piloto, quando fornecido. Deixe o campo em branco para testar somente o monitoramento local.
3. Selecione a conexão autorizada da loja. Siga o assistente para desligar o Wi-Fi da maquininha, reconectar, reiniciar e dar um nome ao equipamento. Aguarde o Wi-Fi voltar antes de confirmar cada etapa.
4. Clique em **Iniciar monitoramento**. Aguarde até aparecer **Conectada**. Você pode fechar a janela. Mantenha o computador ligado e a conta do Windows conectada. A tela pode ficar bloqueada. Após reiniciar o Windows, entre na mesma conta para retomar.
5. Com os avisos habilitados, clique em **Testar aviso** e confira o celular.
6. Desligue só a maquininha ou seu Wi-Fi. Acompanhe **Verificando ausência** e **Ausente**, registre o horário do push, depois reconecte e confirme o aviso de retorno. A mudança pode levar mais de um minuto, conforme o tamanho e a resposta da rede.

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
| Operar por pelo menos 24 horas | Clique em **Salvar diagnóstico**. Compartilhe o JSON e as anotações de horário. O arquivo omite credenciais e identificadores de rede. |

Uma ausência representa perda de detecção na rede autorizada. A compatibilidade depende da validação do modelo em campo.

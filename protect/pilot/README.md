# MonitorIA Protect · piloto da Loja de Serviços

Piloto para um terminal em um computador Windows dedicado, conectado à rede autorizada. Use uma conta Windows local com senha e permissão de administrador para registrar a tarefa. A tarefa roda com privilégios limitados. Mantenha os arquivos extraídos em uma pasta fixa. O pacote contém scripts experimentais sem assinatura Authenticode. A execução depende da política da máquina, que deve ser respeitada.

## Instalar

1. No Windows PowerShell, abra a pasta extraída e execute `.\Protect.ps1`. Escolha a conexão autorizada e siga as instruções para desconectar, reconectar e reiniciar a maquininha. Aguarde a conexão Wi-Fi antes de confirmar cada retorno. O cadastro recusa resultados ambíguos.
2. Abra o Windows PowerShell como administrador na mesma conta e execute `.\Install-Task.ps1`. Informe a senha da conta Windows quando solicitada. A tarefa roda em segundo plano e deve retomar após reinício ou encerramento inesperado. Para trocar de equipamento, pare a tarefa, refaça a identificação e inicie-a novamente.
3. Execute `.\Protect.ps1 -Mode Status` para verificar o nome, o estado e a última detecção. O histórico local fica em `%LOCALAPPDATA%\MonitorIAProtectPilot\events.jsonl`.

Para remover a tarefa, execute `.\Install-Task.ps1 -Remove` no Windows PowerShell elevado. Os dados locais permanecem disponíveis para a homologação.

## Ativar e testar os avisos

O responsável técnico deve disponibilizar a rota do piloto em um ambiente HTTPS de validação autorizado. A conta destinatária deve já ter um dispositivo inscrito em Avisos na organização da Loja de Serviços. A rota usa a inscrição existente e requer uma credencial exclusiva do piloto.

Para cadastrar com push, use a configuração entregue pelo responsável técnico antes de fazer a identificação:

```powershell
$url = Read-Host 'Endereço HTTPS do serviço do piloto'
$token = Read-Host 'Código privado do piloto' -AsSecureString
.\Protect.ps1 -PushUrl $url -PushToken $token
Remove-Variable token
```

Com a tarefa em execução, rode `.\Protect.ps1 -Mode TestPush`. Confira o recebimento no celular e anote o horário. O teste local registra a tentativa. O recebimento no celular confirma a entrega.

## Homologar por 24 horas

Comece em um computador Windows que possa ficar ligado, com uma única rede estável. Use os horários do histórico local e do celular para registrar cada cenário. Anote o modelo e o fabricante físico, a operadora informada, o horário da ação, os horários de ausência/retorno, eventual aviso recebido e qualquer falso positivo.

| Cenário | Conferência |
| --- | --- |
| Desligar a maquininha, desligar apenas o Wi-Fi, sair da cobertura ou alternar para 4G | Aguardar o evento de ausência e medir a latência. |
| Reconectar, reiniciar ou mudar o IP da maquininha | Verificar retorno com o mesmo identificador e medir a latência. |
| Repouso e uso normal do computador | Registrar se o terminal responde em repouso e se houve impacto no uso do computador. |
| Desligar o roteador ou desconectar vários equipamentos | Conferir se aparece interrupção geral quando o roteador fica inacessível e registrar o comportamento com os demais equipamentos. |
| Interromper apenas a internet | Verificar se o histórico local continua e se avisos vencidos deixam de ser enviados após a volta. |
| Reiniciar o computador e encerrar a tarefa inesperadamente | Conferir a retomada sem iniciar sessão interativa e medir o intervalo de recuperação. |
| Deixar em operação normal por ao menos 24 horas | Consolidar interrupções, falsos avisos, tempos reais e compatibilidade do modelo. |

Uma ausência representa perda de detecção na rede autorizada. A rede e o modelo só devem ser considerados compatíveis após a validação em campo.

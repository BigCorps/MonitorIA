# MonitorIA · Android Lite

Para a VM Inference compartilhada, seguir o [perfil Inference com R2](../infra/android-lite/inference.md) e o [roteamento por instalação](../infra/android-lite/ROUTING.md). O provisionamento da Cloud continua separado. Não executar o instalador da Cloud na Inference.

Piloto privado para ligar um gravador em rede local ao fluxo de duas câmeras usado pela Rubi 2.0. Não altera o aplicativo SK-210. O pacote de laboratório `cam.monitoria.lite.pilot` usa uma chave descartável e ainda depende de ativação no servidor. Para instalar no caixa com atualizações posteriores, gerar uma versão interna com identidade e assinatura persistentes pelo processo privado aprovado, sem trocar o aplicativo de vendas.

## O que roda em cada lugar

| Onde | Trabalho |
| --- | --- |
| Android 7.1 ou mais recente | Abre uma conexão RTSP/TCP por canal no gravador da LAN com autenticação Digest. Encaminha vídeo H.264/H.265 por TLS para a VM. Descarta áudio e informações de controle que identifiquem o equipamento. Não decodifica quadros, executa IA nem grava vídeo no caixa. |
| VM | Uma instalação isolada recebe até quatro canais. Cada canal tem uma porta RTSP diferente na interface local privada. O Agent Linux usa a captura e o histórico locais existentes. |
| Backend | Autoriza cada canal pela organização, unidade, agente Linux, câmera e vigência comercial. Recebe contadores do aparelho. Nenhuma credencial do gravador passa pelo backend. |
| Rubi 2.0 | O par entrada e caixa usa as regras de continuidade da visita, evidências independentes, confronto fiscal e leitura privada no Cloudflare R2. Câmeras adicionais não se tornam automaticamente um terceiro ângulo da visita. |

O serviço tem aviso no Android e botão para parar. Começa após consentimento explícito. No retorno de uma falha de rede usa espera progressiva. Uma recusa da senha ou a falta de confirmação na primeira resposta com senha interrompe as tentativas até uma nova entrada de senha. O app usa o Android Keystore e não exporta os campos de configuração. Nova chave, usuário ou endereço exigem a senha novamente.

O aplicativo usa a mesma rede local Wi-Fi ou Ethernet para o gravador, a resolução de nome, o controle e o envio de vídeo. A rede precisa oferecer internet e estar identificada pelo Android como não tarifada. Redes celulares ou VPN não recebem o vídeo. Se a rede ficar indisponível, o envio aguarda o retorno.

O processo mantém buffers limitados por canal. A cada dois segundos verifica se o Android indica pouca memória. Nesse caso libera as conexões e aguarda pelo menos 60 segundos após o último aviso para tentar retomar. **Não há cópia local para recuperar perdas** quando a internet cai, o caixa suspende o serviço ou o envio é pausado. Uma lacuna de vídeo deve aparecer como cobertura insuficiente. O protocolo local do DVR pode trafegar sem cifragem na rede da loja. Usar apenas em rede confiável e com usuário dedicado de visualização.

## Preparar antes do AnyDesk

Começar pelo [diagnóstico da VM](../infra/android-lite/PREFLIGHT.md) e conferir o [procedimento de assinatura](SIGNING.md). O pacote interno `cam.monitoria.lite` possui identidade separada do de laboratório e do aplicativo anterior.

1. Validar a versão de Android e a permissão de instalar APK no equipamento. Conferir a assinatura usada para atualizações. Não desativar proteções do caixa. Separar um acesso local ao DVR com somente visualização dos canais contratados.
2. Em ambiente aprovado, revisar a migration `20261230230500_android_lite_relay.sql` e o [procedimento da VM](../infra/android-lite/README.md). Reservar o DNS de serviço e uma porta de entrada exclusiva de 21000 a 21999 na VM. O gravador não recebe nenhuma porta pública. Confirmar o certificado TLS com a versão do Android da loja.
3. Conferir o pareamento do Agent Linux e os direitos vigentes de cada câmera. O fluxo de rede novo aceita uma única fonte com vários canais. Habilitar em ambiente próprio com `MONITORIA_ANDROID_LITE_ENABLED=true` e `MONITORIA_LITE_GATEWAY_HOST` em subdomínio direto de `monitoria.cam`. A origem de controle no APK é fixa em `https://monitoria.cam/api/agent/lite`. O piloto não aponta para um domínio de preview.
4. Em `/dashboard/admin/android-lite`, usar a unidade, o agente e os IDs reais das câmeras. Começar com as duas câmeras de interesse no fluxo secundário. Canais de 1 a 8, até quatro simultâneos. Reservar os vínculos adicionais na emissão se autorizados. Pausar canais individuais com o seletor. O código aparece na emissão e deve ser protegido como credencial até a revogação. Na VM instalar somente o resumo do segredo, o UUID e o mapa de câmeras. A chave de instalação não é uma chave do Agent Linux.
5. Prevalidar o receptor com vídeo sintético, checar isolamento e decodificação na VM. Confirmar que o runtime validado para a loja tem os recursos de fechamento da versão escolhida. O hash do provisionador garante identidade do binário, não garante por si só que ele incorpore as alterações da Rubi. Não substituir um executável em uso. Para a coleta da dupla de visita, a configuração Linux `MONITORIA_RUBI_CLOSURE_CAMERA_IDS` aceita exatamente os dois UUIDs da unidade separados por vírgula. Conferir a versão e a retenção efetivas no processo isolado antes de habilitar os fechamentos.
6. Acompanhar em homologação a meta operacional da Rubi de 30 horas de segmentos na VM e sete dias de evidências privadas em R2, condicionadas ao plano e ao espaço autorizado. Conferir as permissões por câmera e bucket. Nunca copiar UUID, chaves, URLs privadas, zona de caixa ou credenciais de outra unidade.

## Uma sessão assistida

1. Instalar o pacote interno autorizado. Confirmar se a rede local alcança o gravador via Wi-Fi ou Ethernet. Informar o código, endereço privado, porta e usuário. O gravador pode receber outro IP por DHCP. O app não faz varredura e exige atualização local se o endereço mudar.
2. Pedir ao responsável que digite a senha **no próprio caixa**. A tela pode escurecer no AnyDesk enquanto o campo de senha está em foco. Tocar em outro campo ao terminar. Confirmar o envio e permitir as notificações. Não usar o código de criptografia do Hik-Connect como senha.
3. Conferir a imagem real e o papel de cada canal antes de vincular na VM. Identificar o caixa e a entrada pela imagem, sem presumir a ordem de instalação. Aceitar a qualidade secundária apenas se as mãos, itens e saída forem distinguíveis. O painel pode alterar cada canal para o fluxo principal. Validar que não foi adicionado áudio.
4. Voltar ao aplicativo do caixa, manter uma venda normal e conferir a memória do processo, os horários, a continuidade nas duas câmeras e a recepção na VM. Conferir retomada após pausa autorizada. O indicador de envio do Android sozinho não confirma que o vídeo foi armazenado. Se houver impacto no atendimento, pausar e retirar o aplicativo. Não reiniciar o PDV durante a operação da loja.

## Conferência depois da instalação

A cada minuto o aparelho solicita a configuração e cada fluxo ativo renova sua autorização na VM. Uma recusa explícita encerra o envio na verificação seguinte. Em indisponibilidade do backend, a autorização anterior dura no máximo 120 segundos. Para dois canais ativos, são cerca de 4.320 consultas de controle ao dia, além das reconexões. O vídeo segue direto para a VM. Alterar a qualidade ou pausar não requer a senha. Revogar é definitivo e requer novo código local. A validade de piloto pode ser renovada no painel por até 30 dias de cada vez.

- O executor privado `dailyVisitWorker` em `src/pdv/visit-daily-review.ts` chama `runPrivateVisitReview`. O executor na VM fornece o dia fiscal completo, permissões vigentes, dados da conferência fiscal e o conjunto de visitas observadas com as evidências de entrada, saída, devoluções e caixa. O caminho antigo de Onii permanece separado. Para TouchPay, vincular conta, revisão, unidade, PDV e identificador da máquina. Para Linvix, confirmar terminal e horário de conclusão. Os leitores reutilizados da revisão `99310cd` estão ligados ao executor por `touchPayDayReader` e `linvixDayReader`. Nenhuma configuração de credenciais, rotina de importação ou ativação da outra branch veio junto. O serviço fiscal entrega a autorização e o resumo independente do fechamento. Usar um banco SQLite local privado por executor e um destino que confirme a gravação pela chave idempotente recebida. Sem a confirmação, reprocessar o mesmo trabalho. Não gravar segredo, planilha, recebimento nem mídia nesse banco.
- Uma unidade comercial por item deve estar confirmada. Em caso de produtos vendidos por peso, sobreposição entre visitas, vídeo parcial, relógio incerto ou relatório incompleto, manter pendência. Só registrar cancelamento ou estorno explicitamente atestado pelo sistema de vendas. Saídas sem venda compatível e excesso observado são motivos para revisão humana, sem identificação civil ou acusação automática.
- `MONITORIA_RUBI_PRIVATE_PANEL_ENABLED` controla o painel existente. Para outra unidade, usar um perfil próprio habilitado na lista privada `MONITORIA_VISIT_PRIVATE_PANEL_PROFILES`, com provedor explícito no vínculo. A autoridade independente, o catálogo, o conteúdo e a associação à revisão fiscal precisam estar íntegros. O leitor de R2 não emite provas. O detalhe fiscal exibe somente pares autorizados e verificados. Uma visita sem recibo fica na revisão privada. Não simular uma venda para exibi-la.
- A ativação da coleta na VM, o fechamento real, a emissão das provas e a publicação fiscal para cada unidade continuam sujeitos aos controles existentes. Não há agendamento novo, migração executada ou liberação automática.
- Para reverter, pausar pelo aparelho, revogar o acesso interno e retirar apenas os recursos da instalação isolada conforme o procedimento da VM. Remover os dados locais do aplicativo. Preservar os prazos de retenção já acordados.

## Compilação e testes locais

Na raiz do repositório, com JDK 17 ou 21, SDK Android plataforma 35, Build Tools 35.0.0, OpenSSL, zip, Node e dependências do projeto, Python 3.11+ e FFmpeg.

```bash
ANDROID_HOME=/caminho/do/sdk android-lite/build-pilot.sh
work=$(mktemp -d)
java -m jdk.compiler/com.sun.tools.javac.Main -source 8 -target 8 -d "$work" \
  android-lite/app/src/main/java/cam/monitoria/lite/{RtspSource,Uplink}.java android-lite/checks/*.java
java -cp "$work" cam.monitoria.lite.RtspSourceTest
java -cp "$work" cam.monitoria.lite.UplinkTest
(cd infra/android-lite && python3 -B -m unittest -v)
node --import tsx --test test/{touchpay-client,linvix-daily,pdv-xlsx-sales-diagnostic}.test.ts test/android-lite-*.test.ts test/lite-*.test.ts test/visit-*.test.ts test/rubi-integration-ci.test.ts
NODE_OPTIONS=--max-old-space-size=5550 npm run check
```

O script gera o APK de laboratório em `android-lite/out` e verifica a assinatura. A chave é temporária e não serve para atualizar uma instalação de produção. Não enviar o binário ou a chave ao Git.

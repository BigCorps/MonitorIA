# Android Lite · destino por instalação

O servidor escolhe o receptor a partir do UUID do acesso Lite. A porta faz parte do vínculo imutável no Supabase. O telefone recebe um destino somente quando a mesma operação `android_lite_lease` confirma o código, a validade do acesso, o vínculo da unidade, o Agent e os direitos dos canais. Cada receptor renova a autorização de sua câmera pela mesma rota. O APK já compara destino, porta e qualidade a cada renovação.

## Antes do AnyDesk

1. Conferir o perfil da VM, a reserva de capacidade, o pareamento Linux e os direitos das câmeras. Conferir também a implantação autorizada da API e da migration do piloto. O APK usa a origem de produção fixa. Um preview isolado não altera a origem no aparelho.
2. Configurar apenas no servidor `MONITORIA_ANDROID_LITE_ENABLED=true` e `MONITORIA_LITE_GATEWAY_ROUTES`. No primeiro uso, `[]` permite emitir um UUID e mantém o tráfego fechado. Na migração de ambiente existente, incluir **todos** os acessos que precisam continuar funcionando já no primeiro mapa. Conferir o inventário completo, pois o painel lista os 100 vínculos ativos mais recentes.
3. Em `/dashboard/admin/android-lite`, com permissão de operador, emitir o acesso do Agent e dos canais autorizados. Guardar o código em cofre privado na emissão. Usar somente o resumo SHA-256 e o ID do acesso para preparar o receptor. A senha do gravador permanece no Android.
4. Incluir o vínculo no mapa do servidor e conferir o ambiente efetivo da implantação. Cada item é uma lista JSON com UUID do **acesso Android Lite**, nome DNS do receptor TLS e porta numérica. O UUID da rede isolada, o ID do Agent e o ID da câmera têm outros papéis. Exemplo fictício de estrutura para preencher em ambiente privado:

   ```json
   [["<uuid-do-acesso>", "<subdominio>.monitoria.cam", 21023]]
   ```

5. O host deve ser um subdomínio direto de `monitoria.cam`, em minúsculas, sob controle da operação, com TLS 1.2 válido e sem proxy HTTP. Revisar titularidade, DNS e porta antes de liberar um vínculo. O mapa é privado. Não versionar o conteúdo real nem incluir credenciais. O intervalo de portas é de 21000 a 21999. A restrição de unicidade atual é global, inclusive entre VMs.
6. Conferir o painel. **Destino pendente** indica ausência de vínculo ou porta divergente. Mesmo com destino configurado, confirmar separadamente a disponibilidade do serviço, o certificado, a autorização real e a gravação das duas câmeras antes de concluir a instalação.

## Troca de VM e retorno

Preservar a instalação, a porta, os canais e o código. Preparar a nova VM de forma isolada e pausar os canais pelo painel. Confirmar a interrupção e desativar o receptor anterior antes da troca. A autorização do receptor verifica o acesso e o canal, sem atestar a identidade física da máquina. Desativar também a entrada antiga e suas credenciais locais. Preservar os originais e a fila. Alterar apenas o destino desse UUID no mapa, aplicar a configuração no servidor e retomar os canais. A comunicação pode ter uma lacuna nessa janela. O Android troca a conexão na próxima consulta válida. Para voltar, repetir o procedimento com o destino anterior. Revogar um código é definitivo e exige novo código no aparelho.

O mapa definido substitui inteiramente `MONITORIA_LITE_GATEWAY_HOST`. Uma instalação ausente é negada. Formato inválido, destino inválido, UUID ou porta em duplicidade invalidam o mapa inteiro. O modo anterior de destino único exige mapa ausente e host global configurado. Remover o host global após a migração evita retorno involuntário ao destino único. Uma configuração fechada mantém a revogação disponível no painel.

## Tráfego de controle

Em operação estável, o Android consulta a API aproximadamente uma vez por minuto. O receptor faz uma consulta por canal ativo a cada minuto. Com dois canais contínuos, a projeção é de 1.440 consultas do aparelho mais 2.880 do receptor em 24 horas. Cada pedido válido usa uma chamada RPC no Supabase. Só a comunicação do aparelho atualiza a telemetria nessa RPC, com intervalo mínimo de 40 segundos entre gravações. Falhas, reconexões e proteção de memória podem alterar as frequências. A indisponibilidade temporária da API admite até 120 segundos de autorização anterior. Uma negativa explícita interrompe o envio na próxima verificação.

Essa projeção cobre só o controle Lite. O Agent Linux, autenticação, painel, processamento fiscal e entrega de evidências têm tráfego próprio. O vídeo contínuo vai direto para a VM por TLS. A rota de controle rejeita campos extras e não transporta vídeo. O mapa é resolvido localmente no servidor, sem consulta adicional ao banco.

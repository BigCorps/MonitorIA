# SK210 local RTMP — compatibilidade e diagnóstico 0.2.6-private / code8

Origem: teste físico da câmera iMX C Prateleiras – Ideal Life, publicando
RTMP para o PDV Android 192.168.0.3:1935 na rede local. O Android exibiu
"A conexão chegou ao PDV, mas não entregou vídeo H.264 válido".
O áudio/microfone da câmera **já estava habilitado**; não assumir falha de H.264.

## Alterações
- S1 na negociação RTMP simples conforme especificação (primeiros oito bytes
  divididos em timestamp e campo zero, em vez de bytes aleatórios);
  comportamento padrão compatível com publicadores embarcados.
- Suporte adicional a objetos AMF0 tipados, sem remover limite de parsing
  ou expor dados do publicador.
- Progressão diferenciada: TCP, handshake, comando CONNECT, publicação com
  stream key correto, configuração AVC/H.264, quadros e H.265.
- UI exibe o motivo mais específico alcançado (sem URL, chave, credenciais
  ou mensagem técnica crua). Erro de chave temporária explicitamente separado
  de ausência de frames.
- Regressões de estágios, handshake e saída sanitizada; sem alterações no
  CameraService, MP4 fiscal, dados de clientes, VM ou configurações da Intelbras.

## Teste SK210
1. Instalar a atualização **por cima** com o mesmo certificado do code7.
   Não remover o aplicativo nem limpar a fila.
2. Em Prateleiras – Ideal Life (não CAIXA), permanecer com áudio ativado
   como já estava; não modificar gravações da Dreams nem a câmera fiscal.
3. Abrir "Receber transmissão diretamente neste PDV (sem VM)",
   gerar chave nova e alterar o destino RTMP personalizado no Mibo Smart.
   Manter a sessão temporária aberta (cinco minutos).
4. Registrar apenas a mensagem de etapa que aparece, sem chaves/URL.
   Se aparecer imagem, a conexão local está demonstrada, mas ainda não
   significa operação 24/7 ou paridade com eventos/MP4 do PDV.
5. Persistindo falha de publicação com protocolo proprietário, avaliar
   suporte adicional no receptor, ou a VM MediaMTX já existente.

## Gates
Release única pinada por SHA no repositório Downloads, sem novas
dependências; mesmos certificados, Gradle e testes PostgreSQL isolados,
Android instrumentado, integridade APK/manifesto. Migration code8 apenas
preparada, NÃO aplicada. Nenhum merge, flag, câmera, RTMP da VM ou serviço
de produção alterado.

## Controle de publicação
A primeira execução code8 chegou ao gate `android-gates`, porém o canal privado
não mostrou detalhes do compilador. Reexecutar somente com diagnóstico público
sanitizado (categoria e linha, sem código/credenciais) e sem publicar APK
quando houver qualquer falha. Nenhum comportamento da câmera foi alterado.

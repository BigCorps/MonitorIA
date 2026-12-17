# Central de Ajuda e integração VMpay

A Central de Ajuda lista o tutorial em `/ajuda`. O guia é público e estático e ficará em `https://monitoria.cam/ajuda/liberacao-api-vmpay` após a publicação. A opção Nayax / VMpay existente no catálogo registra interesse na integração. A etapa 7 direciona a configuração para o suporte da MonitorIA.

## Validação com a VMpay

- Revisão de 17/12/2026: o artigo oficial da VM Tecnologia aponta para [Solicitação de Acesso à API do VMpay](https://app.pipefy.com/public/form/HCEEqWwm), correspondente ao endereço referenciado no material consultado. O tutorial usa esse link, sem enviar dados automaticamente. O prazo e os campos atuais do formulário não foram confirmados diretamente com a Nayax. Links de pendências são específicos do protocolo.
- O [artigo oficial 53645801387931](https://vmtecnologiasupport.zendesk.com/hc/pt-br/articles/53645801387931-Como-gerar-uma-Chave-de-API-no-VMpay) foi consultado na revisão e confirma o perfil administrador, Configurações → Chaves de Operador e cadastro de nova chave. O tutorial mantém o link para a referência atualizada.
- As três imagens WebP foram criadas para o tutorial da MonitorIA e identificadas como ilustrações. A captura do formulário atual pode substituí-las após confirmação de acesso e permissão de reutilização.

## Documentos e liberação por conta

O comprovante cadastral fornecido, emitido em 03/07/2025, apresenta a razão social como `BIGCORPS TECNOLOGIA LTA`. O Contrato Social registrado apresenta `BIGCORPS TECNOLOGIA LTDA`. Solicitar ao responsável um Cartão CNPJ atualizado e confirmar a grafia a usar no formulário. A página identifica a origem da grafia exibida.

O Contrato Social integral contém identificadores pessoais, endereço residencial e assinaturas. Entregar os dados do representante legal exigidos pelo formulário por canal seguro, após o suporte validar a solicitação. Confirmar diretamente com o representante o e-mail a utilizar. Uma versão pública editada depende da aceitação pela VMpay e da aprovação da BigCorps.

Quando a operação aprovar os PDFs, provisionar um bucket **privado** `monitoria-vmpay-documents` no Storage do projeto. Carregar `cartao-cnpj-bigcorps.pdf` e `contrato-social-bigcorps.pdf` na raiz do bucket. Manter o acesso direto ao bucket restrito à equipe de operação e ao serviço de assinatura. Cadastrar os UUIDs das contas autorizadas na variável de servidor `MONITORIA_VMPAY_DOCUMENT_USER_IDS`, separados por vírgulas.

As rotas de download sob `/dashboard/support/documentos-vmpay/` exigem sessão e presença na lista de autorização. Verificam que o bucket é privado antes de emitir um link de 60 segundos. Quando a conta ou o documento estiver pendente de liberação, o cliente é encaminhado ao bloco de suporte do painel.

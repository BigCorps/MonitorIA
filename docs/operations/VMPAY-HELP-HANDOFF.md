# Central de Ajuda e integração VMpay

A Central de Ajuda lista o tutorial em `/ajuda`. O guia é público e estático e ficará em `https://monitoria.cam/ajuda/liberacao-api-vmpay` após a publicação. A opção Nayax / VMpay existente no catálogo registra interesse na integração. A etapa 7 direciona a configuração para o suporte da MonitorIA.

## Validação com a VMpay

- Revisão de 17/12/2026: o artigo oficial da VM Tecnologia aponta para [Solicitação de Acesso à API do VMpay](https://app.pipefy.com/public/form/HCEEqWwm), correspondente ao endereço referenciado no material consultado. O tutorial usa esse link, sem enviar dados automaticamente. O prazo e os campos atuais do formulário não foram confirmados diretamente com a Nayax. Links de pendências são específicos do protocolo.
- O [artigo oficial 53645801387931](https://vmtecnologiasupport.zendesk.com/hc/pt-br/articles/53645801387931-Como-gerar-uma-Chave-de-API-no-VMpay) foi consultado na revisão e confirma o perfil administrador, Configurações → Chaves de Operador e cadastro de nova chave. O tutorial mantém o link para a referência atualizada.
- As três imagens WebP foram criadas para o tutorial da MonitorIA e identificadas como ilustrações. A captura do formulário atual pode substituí-las após confirmação de acesso e permissão de reutilização.

## Documentos e liberação por conta

O comprovante cadastral fornecido, emitido em 03/07/2025, apresenta a razão social como `BIGCORPS TECNOLOGIA LTA`. O Contrato Social registrado apresenta `BIGCORPS TECNOLOGIA LTDA`. Solicitar ao responsável um Cartão CNPJ atualizado e confirmar a grafia a usar no formulário. A página identifica a origem da grafia exibida.

O Contrato Social integral contém identificadores pessoais, endereço residencial e assinaturas. Entregar os dados do representante legal exigidos pelo formulário por canal seguro, após o suporte validar a solicitação. Confirmar diretamente com o representante o e-mail a utilizar. Uma versão pública editada depende da aceitação pela VMpay e da aprovação da BigCorps.

Em 18/12/2026 o proprietário reenviou os dois PDFs e autorizou sua disponibilização aos clientes com login, inclusive sem pagamento vigente. Os originais (102.983 e 592.752 bytes) foram inseridos por conexão administrativa em `public.monitoria_vmpay_documents`, separada de `monitoria_media_assets`, seguindo o padrão privado já utilizado pelos adesivos: RLS habilitado, leitura direta e RPC restritos ao serviço, checagem de associação à organização e hashes dos originais antes de entregar bytes. Migração `20261218180654_monitoria_vmpay_private_documents.sql`. Não incluir PDFs ou seus conteúdos no repositório, nem criar bucket público.
 
Os downloads existentes sob `/dashboard/support/documentos-vmpay/` preservam o login, validação de sessão do proxy, MFA exigido, vínculo à organização e arquivos fixos, com resposta attachment, no-store e SHA-256. Não há mais lista manual de contas nem dependência de bucket. A autorização dos adesivos continua condicionada ao pagamento vigente. Se necessário, rollback do código restaura o comportamento anterior, sem tornar os documentos públicos; a equipe pode suspender a entrega revogando a função específica, mantendo os originais protegidos.

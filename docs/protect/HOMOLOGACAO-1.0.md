# Homologação integrada do MonitorIA Protect 1.0

## Instalador

| Verificação | Resultado |
| --- | --- |
| Candidato inicial | O Downloads homologou a instalação nova e a atualização da própria versão 1.0.0. O pacote do commit `ddfbe813e9f876c7e3ede49e1ac29993a35dd803` foi recuperado e conferido. [Execução](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46102279685) |
| Atualização do piloto | A instalação nova usava outro diretório de dados. O candidato atualizado oferece importação explícita depois que o estabelecimento for confirmado. Mantém cadastro, parâmetros e histórico no computador. A proteção comercial exige pareamento independente e assinatura válida. |
| Windows PowerShell 5.1 | O Downloads instalou o 0.4.4 compilado do mesmo código usado em sua homologação, manteve a interface e a tarefa em execução, instalou o 1.0.0 e verificou o cadastro, o histórico, o pareamento DPAPI e a tarefa comercial. [Execução](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46103853302) |
| Candidato para assinatura | Código Windows `32873e70962aca5aa7b1f4a74e96b771990c9fd6`. SHA-256 do EXE sem assinatura `eb77257378fb089232dbafd2be8f20083aae6e5198bc7a6bdd778aa3ea7d1870`. SHA-256 do ZIP criptografado `65ec2a8b02aafc674e79ce668f4952594b4d5ab9d319a76f13390141ac8a2c63`. [Artefato interno](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46103853302/artifacts/15245609742) |
| Pré-verificação | O Downloads conferiu o artefato ativo, o SHA do código privado, os dois executáveis, o destino HTTPS e a chave de criptografia. Os quatro vínculos SSL.com estão indisponíveis no Downloads. O token de leitura do código também não tem acesso ao GitHub Actions privado. [Execução](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46104342167) |

A tarefa e os dados da versão experimental permanecem disponíveis durante a avaliação comercial. Para concluir a transição de uma instalação existente, confirme a assinatura ativa e a primeira detecção na Central e encerre o monitoramento pelo piloto. A pasta do piloto continua disponível para recuperação. O histórico importado é local. Credenciais, fila de avisos e estado antigo de presença ficam na instalação de origem.

## Assinatura e distribuição

O instalador comercial já está assinado. O Downloads recuperou o arquivo aprovado e verificou novamente Authenticode, certificado, carimbo de tempo e SHA-256. O rascunho restrito é a release `461286675`, com o executável `803144208`. O SHA-256 assinado é `f69e24b82de5dca24af76a12b0392c2527ff70a3ab5c6e68d43160eb01944b93`. Reutilize a release e o executável existentes. [Rascunho restrito](https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/untagged-4d08469830d039728902)

As etapas autenticadas de assinatura e homologação do pacote assinado passaram na execução privada. A criação de rascunho nessa execução falhou e foi recuperada com sucesso pelo Downloads. O repositório principal voltou a privado e o workflow recuperou o requisito de visibilidade privada. [Assinatura](https://github.com/BigCorps/MonitorIA/actions/runs/46105308859) · [Recuperação e rascunho](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46105615658)

Após autorização explícita, publique o rascunho existente com a tag estável `protect-windows-1.0.0-homologacao`. Em terminal sem credenciais, baixe o executável pelo caminho versionado dessa tag e confronte o SHA-256 com o hash aprovado. Habilite `MONITORIA_PROTECT_SIGNED_DOWNLOAD_READY` somente após essa verificação. O endereço da release sem tag é somente para colaboradores.

## Web, banco e provedores

- A Vercel marcou o Preview do commit de infraestrutura `50207cf` como READY. A branch tem configuração de Preview do piloto e o Supabase vinculado não tem uma branch de testes. A validação comercial com gravações usa a instância local isolada. [Preview de infraestrutura](https://vercel.com/ithiels-projects/monitoria/DDA8AZEKqjcnbZXurn9EmAdxhVbw)
- O histórico de produção confirma as duas migrations de relatórios que servem de base ao Protect e a presença das tabelas de PDV que elas consultam. O Supabase de produção consultado não tinha as tabelas comerciais Protect. As nove migrations comerciais passaram em PostgreSQL 17 local, com sete verificações integradas. A aplicação em produção continua dependente da janela aprovada.
- O teste PostgreSQL isolado executa as migrations do Protect com os componentes de Auth, Avisos e relatórios representados por fixtures. Cobre escopo de organização, regras de autenticação, primeiro estabelecimento, assinatura independente, lote de pagamento, conciliação, créditos e bloqueio individual, pareamento, inventário, saúde e relatórios. O teste de contrato com provedores e os testes unitários usam dados controlados.
- O navegador Chromium percorreu a landing, criação de conta, primeiro estabelecimento, Central, segundo estabelecimento e pedido agrupado de R$ 549,80 com Next.js, GoTrue, PostgREST e PostgreSQL locais. O código de pareamento emitido pela Central foi consumido uma vez pela API. O simulador do Agent sincronizou dois equipamentos, ambos exibidos na Central, e o servidor manteve o modo de configuração sem pagamento. A instância de Auth de teste confirma o e-mail automaticamente e a emissão Pix ficou desligada. Duas contas existentes acessaram sua organização e seus locais pelo login com senha sem JavaScript, usando o formulário POST.
- O Preview de onboarding exige uma origem HTTPS aprovada em `MONITORIA_PROTECT_TEST_ORIGIN`, a mesma URL de callback autorizada no Supabase, um banco de teste e proteção de acesso na Vercel. O modo atual de Preview mantém pagamentos e avisos reais limitados à organização habilitada.
- Falta executar a matriz real de e-mail de confirmação, Standard, VIP e Protect-only no ambiente autorizado. Push, WhatsApp aprovado, SMS e Pix precisam de evidência de entrega ou confirmação do provedor. Uma confirmação simulada cobre a lógica interna. A cobrança real precisa de autorização e da operação de pagamento no banco. [Pix](PIX-PREVIEW.md) · [Avisos](AVISOS-PREVIEW.md)

## Controles da homologação final

A primeira ativação em produção é limitada a um e-mail autorizado para o cadastro e a uma organização para a Central, Pix e avisos. A liberação para novos clientes em geral exige ampliar o escopo dos trabalhadores de Pix, avisos e relatórios após a homologação assistida por essa coorte.

| Ambiente | Configuração |
| --- | --- |
| Vercel | `MONITORIA_PROTECT_RELEASE_ENABLED` e `MONITORIA_PROTECT_SIGNED_DOWNLOAD_READY` habilitam a superfície comercial. `MONITORIA_PROTECT_RELEASE_SIGNUP_EMAIL` restringe cadastro e criação da primeira organização. Configure `MONITORIA_PROTECT_RELEASE_ORG` com o UUID autorizado antes da entrada na Central. |
| Vercel | Controle instalação com `MONITORIA_PROTECT_INSTALLATION_ENABLED`. Controle o Pix e o cron de conciliação com `MONITORIA_PROTECT_PIX_RELEASE_ENABLED` e `MONITORIA_PROTECT_PIX_RECONCILIATION_RELEASE_ENABLED`. |
| Vercel | Controle avisos com `MONITORIA_PROTECT_ALERTS_RELEASE_ENABLED`, `MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED`, `MONITORIA_PROTECT_PAID_RELEASE_APPROVED` e `MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED`. Para relatórios use também `MONITORIA_PROTECT_REPORTS_RELEASE_ENABLED` e `MONITORIA_PROTECT_REPORTS_RELEASE_USER`. Os canais pagos exigem opt-in verificado. |
| Supabase | A Edge Function Pix usa `MONITORIA_PROTECT_PIX_SCOPE_MODE=release` e `MONITORIA_PROTECT_RELEASE_ORG` com o mesmo UUID. Exige as flags já existentes de Pix e conciliação. Para emitir cobranças de créditos, habilite `MONITORIA_PROTECT_PIX_RELEASE_CREDITS_ENABLED` depois de aprovar os canais pagos. |

O modo da Edge Function é único por ambiente. Altere o modo somente depois de concluir ou desabilitar o checkout de Preview que use a mesma função. Se reverter o frontend, a conciliação de pagamentos já emitidos deve continuar supervisionada até o fechamento das cobranças. O cron dedicado do Protect mantém o cron de cobrança e os avisos de câmeras nas rotas atuais. Os endpoints do instalador em produção aceitam somente o domínio oficial, inclusive quando o deployment antigo ainda tem um endereço próprio.

## Implantação e rollback

1. Conferir o SHA web e o SHA Windows qualificado. Confirmar que commits web posteriores não mudaram a pasta do instalador nem seus recursos. Preservar a release anterior.
2. Validar migrations na ordem cronológica e conferir permissões e chamadas de relatórios com o schema isolado. Registrar o ponto de restauração e o procedimento de recuperação do banco antes da janela de implantação.
3. Preparar a Edge Function Pix, rotas comerciais e as filas de aviso usando as configurações de produção apropriadas. Confirmar callback de autenticação, a conciliação com o Banco Inter e o destino permitido dos avisos. O Pix Protect consulta diretamente a cobrança no banco. A chegada de uma notificação externa sozinha não ativa a assinatura. Manter a exposição da landing, do checkout e do novo backend fechada até a aprovação.
4. Verificar um download HTTPS versionado, Authenticode e digest a partir de uma sessão sem login. Registrar o SHA do executável oficial antes de expor o link.
5. Após a autorização de merge e implantação, liberar o produto de forma controlada e verificar login, primeiro local, canais, pedido Pix, ativação, aplicação da franquia, separação entre locais, relatórios e a jornada de câmeras.
6. Em rollback, fechar contratação, disponibilidade do download e despachos do Protect. Reverter o alias web para a implantação anterior. Preservar pedidos, assinaturas, créditos, registros da conciliação e do histórico. Reconciliar pedidos já emitidos antes de reabrir cobranças. Reverter o Windows pela distribuição anterior aplicável e manter as duas pastas de dados. A reversão destrutiva de migrations exige um plano específico para os dados criados.

O roteiro físico final requer uma instalação Windows e uma maquininha compatível na mesma rede. Confirmar identificação, ausência e retorno, comportamento em repouso e retomada após queda de internet ou reinício do computador. O teste comercial em produção usa um local próprio com destinos opt-in e pagamento autorizado.

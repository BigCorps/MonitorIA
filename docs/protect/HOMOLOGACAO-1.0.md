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

A assinatura usa o mesmo artefato depois de um gate de homologação bem-sucedido. O workflow preparado verifica a identidade do certificado contra o instalador oficial Windows do Agent 1.0.9, valida Authenticode e carimbo de tempo, calcula o SHA-256 e guarda uma cópia criptografada antes de testar o EXE assinado. A repetição da homologação roda sobre o mesmo arquivo assinado. O rascunho restrito vem depois desses testes.

A execução nesse repositório deve continuar suspensa enquanto a cobrança bloquear o Actions privado. A alternativa temporária exige autorização explícita do proprietário e um pedido único vinculado ao SHA homologado e ao ID do artefato. Depois da assinatura, retire a permissão temporária no workflow e confirme que o repositório voltou à visibilidade privada. Para a distribuição use o Downloads, valide o digest do pacote recuperado e use o token nativo do Downloads com permissão `contents: write` para o rascunho e a publicação aprovada. Quando o Actions privado estiver ativo, o acesso ao artefato requer Actions read naquele repositório, ou transferência restrita da cópia criptografada feita pelo mantenedor.

## Web, banco e provedores

- A Vercel registrou o último Preview como bloqueado pela colaboração da equipe. A preparação local usa o build de produção do Next.js com uma URL de Supabase local. [Implantação bloqueada](https://vercel.com/ithiels-projects/monitoria/4gxEnHWKrT6RsBoP1Ujh7aMcVbGA)
- O histórico de produção confirma as duas migrations de relatórios que servem de base ao Protect e a presença das tabelas de PDV que elas consultam. O Supabase de produção consultado não tinha as tabelas comerciais Protect. As nove migrations comerciais devem passar em banco isolado antes de qualquer aplicação em produção.
- O teste PostgreSQL isolado executa as migrations do Protect com os componentes de Auth, Avisos e relatórios representados por fixtures. Cobre escopo de organização, regras de autenticação, primeiro estabelecimento, assinatura independente, lote de pagamento, conciliação, créditos e bloqueio individual, pareamento, inventário, saúde e relatórios. O teste de contrato com provedores e os testes unitários usam dados controlados.
- O Preview de onboarding exige uma origem HTTPS aprovada em `MONITORIA_PROTECT_TEST_ORIGIN`, a mesma URL de callback autorizada no Supabase, um banco de teste e proteção de acesso na Vercel. O modo atual de Preview mantém pagamentos e avisos reais limitados à organização habilitada.
- Falta executar a matriz real de e-mail de confirmação, Standard, VIP e Protect-only no ambiente autorizado. Push, WhatsApp aprovado, SMS e Pix precisam de evidência de entrega ou confirmação do provedor. Uma confirmação simulada cobre a lógica interna. A cobrança real precisa de autorização e da operação de pagamento no banco. [Pix](PIX-PREVIEW.md) · [Avisos](AVISOS-PREVIEW.md)

## Implantação e rollback

1. Conferir o SHA web e o SHA Windows qualificado. Confirmar que commits web posteriores não mudaram a pasta do instalador nem seus recursos. Preservar a release anterior.
2. Validar migrations na ordem cronológica e conferir permissões e chamadas de relatórios com o schema isolado. Registrar o ponto de restauração e o procedimento de recuperação do banco antes da janela de implantação.
3. Preparar a Edge Function Pix, rotas comerciais e as filas de aviso usando as configurações de produção apropriadas. Confirmar callbacks, assinatura dos webhooks, destino permitido de testes e configuração de retenção. Manter a exposição da landing, do checkout e do novo backend fechada até a aprovação.
4. Verificar um download HTTPS versionado, Authenticode e digest a partir de uma sessão sem login. Registrar o SHA do executável oficial antes de expor o link.
5. Após a autorização de merge e implantação, liberar o produto de forma controlada e verificar login, primeiro local, canais, pedido Pix, ativação, aplicação da franquia, separação entre locais, relatórios e a jornada de câmeras.
6. Em rollback, fechar contratação, disponibilidade do download e despachos do Protect. Reverter o alias web para a implantação anterior. Preservar pedidos, assinaturas, créditos, registros da conciliação e do histórico. Reconciliar pedidos já emitidos antes de reabrir cobranças. Reverter o Windows pela distribuição anterior aplicável e manter as duas pastas de dados. A reversão destrutiva de migrations exige um plano específico para os dados criados.

O roteiro físico final requer uma instalação Windows e uma maquininha compatível na mesma rede. Confirmar identificação, ausência e retorno, comportamento em repouso e retomada após queda de internet ou reinício do computador. O teste comercial em produção usa um local próprio com destinos opt-in e pagamento autorizado.

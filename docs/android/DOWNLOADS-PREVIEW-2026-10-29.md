# Android SK210 — runner público, fonte privada

## Estado inspecionado

Fonte Android preservada: `c37e45609960e5b8b1ab976ec69de5da1be1fe57`, PR#88,
branch `feature/android-private-agent-sk210`. Main observada em 29/10/2026:
`4347ecdcddea5f88da23c5953094f51bcdf36598`. Não houve mudança no aplicativo,
applicationId `cam.monitoria.agent.privatepilot`, versão `0.1.0-private`/code1,
backend, migrations ou Agents Windows/Linux nesta preparação.

O job Android 39833151014 falhou antes do runner (runner_id 0, steps vazios).
A anotação fornecida pelo proprietário foi:
“The job was not started because recent account payments have failed or your spending limit needs to be increased.”
Trata-se de bloqueio de conta/uso pago, não de compilação. Não é possível distinguir
pagamento recusado de limite zerado somente por essa mensagem. Separadamente,
existiram falhas de disco e quotaArtifacts, já tratadas no código de CI.

A API inicialmente retornou o MonitorIA como `private:false`; o proprietário restaurou para `private:true` durante esta tarefa,
confirmado por nova leitura. O workflow novo exige fonte privada e acesso autorizado;
não tenta torná-la pública nem usa o GITHUB_TOKEN do Downloads como fallback.

## O que o Windows realmente comprovou

- Commit 9ccd39305567756deb72ac6b973898430d4d15bf em `work/pdv-pilot-transfer`
  contém relatório, não uma compilação Android ou autorização de leitura entre repositórios.
- Build 40868863727: MonitorIA, SHA `b0136683ea9ba6d8fcce61ae5ce585545d3f0937`,
  workflow_dispatch, wrapper `build-agent-v106-windows-pilot.yml` chamando workflow local.
- Transfer 40870376602: MonitorIA, SHA `d4ef20fbca201e98337d1f2a242de1f730c3dbb9`,
  `publish-agent-v105-public-downloads.yml`, reutilizou o EXE assinado, sem recompilar.
  Leitura da origem com GITHUB_TOKEN próprio; escrita no Downloads com secret existente
  `MONITORIA_DOWNLOADS_PUBLISH_TOKEN`.
- Destino público: `pdv-pilot-b0136683ea9b-40868863727`, exatamente cinco assets,
  sem alteração da versão padrão. Essa release não foi tocada.
- Os workflows Windows já presentes no Downloads têm outra origem fixa. O unsigned
  run 40128771338 passou; o signed 40128578843 falhou no preflight de credenciais,
  antes de checkout. Isso não comprova acesso à fonte **privada** pelo token padrão.

## Novo caminho Android

Workflow novo e exclusivo no Downloads, somente `workflow_dispatch`, sem inputs de
branch/ref mutáveis, com fonte fixada em 40 hex após revisão. Nenhuma compilação foi
disparada para diagnosticar ambiente. Runners padrão de repositórios públicos não
consomem a franquia privada, conforme https://docs.github.com/en/billing/concepts/product-billing/github-actions .
O funcionamento efetivo ainda depende do preflight de acesso/assinatura; não declarar
build concluído pelo histórico de outro workflow.

Só o YAML genérico de CI fica no Downloads. O driver, os testes e toda a fonte do
aplicativo permanecem no MonitorIA privado. Checkout temporário, sem persistir token,
cache de fonte ou artifacts. Diagnósticos são redirecionados a arquivos temporários
privados e removidos; não são anexados nem copiados ao repositório público. No erro,
a saída pública é apenas a fase, sem traceback/conteúdo do código.

Uma única rodada executa Node/Auth/interop6, Kotlin17, PostgreSQL17.6 sintético21,
licenças21 e instrumentados Android13 (22, incluindo reboot real por BOOT_COUNT).
Somente após passar: assinar com o keystore **já existente**, validar certificado,
package, versão e SHA256, inspecionar conteúdo do APK e publicar três assets:

1. `MonitorIA-Android-Preview-<version>-<source12>.apk`;
2. `android-preview-manifest.json`;
3. `SHA256SUMS.txt`.

Tag `android-preview-<source12>-<runId>`, prerelease separada, `make_latest:false`,
sem overwrite. Draft primeiro, download de retorno e hashes antes de publicar.
Não altera latest Windows/Linux, Store, landing ou flags de produção. O manifesto
registra SHA da fonte e SHA do workflow separadamente, testes, versão, certificado,
hash e ausência de homologação física. Não contém clientes, endereços de câmera,
configurações, chaves ou logs. Validação de assinatura repetida antes do upload.

Nenhum APK Android foi encontrado nas releases inventariadas de MonitorIA e Downloads.
Isso não autoriza criar chave substituta: a fingerprint esperada é sempre obrigatória.
Se surgir APK existente sem manifesto verificável, outra chave, fonte já publicada
ou versionCode não crescente, o preflight bloqueia antes da build para revisão.

## Configuração estritamente necessária

No **MonitorIA-Downloads**, reutilizar bindings já existentes, se disponíveis,
preferencialmente no environment protegido `android-private-signing`:

- `MONITORIA_PRIVATE_SOURCE_TOKEN`: acesso autorizado Contents:read somente a
  BigCorps/MonitorIA. Não solicitar write, admin ou escopo amplo. O token padrão
  do Downloads não lê outro repositório privado. Não criar outro token se o binding
  Windows existente já atende.
- `MONITORIA_ANDROID_SIGNING_STORE_B64`, `MONITORIA_ANDROID_STORE_PASSWORD`,
  `MONITORIA_ANDROID_KEY_ALIAS`, `MONITORIA_ANDROID_KEY_PASSWORD`: mesmo keystore
  Android persistente, sem troca/geração no runner.
- variável `MONITORIA_ANDROID_CERT_SHA256`: fingerprint do certificado existente.

Secrets de environment do MonitorIA não migram automaticamente para outro repo.
Não foram lidos nem alterados. Disponibilizar por configuração segura, nunca chat.
Não reutilizar as credenciais SSL.com Windows nem a chave TWA como substitutas.
A escrita de release usa apenas GITHUB_TOKEN efêmero Contents:write limitado ao job
no Downloads; não precisa de novo publish token. Nenhuma permissão de fonte é ampliada.

O arquivo novo precisa estar registrado na default branch do Downloads para
workflow_dispatch. A preparação usa branch/PR separadas, sem merge automático;
revisar/integrar só o novo YAML não altera canais/release Windows. Depois de bindings
comprovados, uma execução manual; nunca uma sequência de builds para descobrir secrets.
A CI pesada antiga do Android no MonitorIA foi restringida a manual, evitando
compilações repetidas em PR/labels e preservando seu modo privado de assinatura.

## Limites

Testes do driver são simulados e não são assinatura real nem homologação SK210/PDV.
Sem build, assinatura e download de retorno concluídos, não há APK pronto ou SHA256
para entrega. Continuam pendentes a homologação física e a autorização operacional
separada para schema/flag/projeto; nenhuma dessas operações faz parte do build.

A compilação Gradle/NPM não recebe o keystore ou senhas. A assinatura usa somente
apksigner/zipalign do SDK35.0.0 após os testes, com a chave existente e senha via
variáveis de ambiente, sem argumento contendo a senha. A cópia temporária do
keystore é removida mesmo na falha. Comandos de dependências não herdam os arquivos
de comando/resumo do GitHub. O publicador exige allowlist também dos campos do
manifesto, além dos três nomes de assets. A tag do Downloads aponta para o commit
do workflow público; os arquivos automáticos Source code desse repositório não
contêm o checkout privado, que nunca entra no Git do Downloads.

Validação desta preparação: 34 testes comportamentais do driver aprovados,
py_compile e git diff --check aprovados; YAML manual e pins de actions inspecionados.
São testes do empacotador, não execução dos gates Android listados acima. A tag
pública é criada explicitamente no SHA do workflow; conflito interrompe sem overwrite.
O resumo final usa os links dos assets após publicação, não o URL temporário do draft.

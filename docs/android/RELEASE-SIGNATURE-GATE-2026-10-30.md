# Android — correção do gate criptográfico

## Execução real

Downloads run `41074804460`, job `124128028423`, workflow
`12abd26c43c804648690bd7246bfddba4d9e009c`, fonte Android fixada em
`d6cc3dbb94827423f7eedfce3c36f723999ce677`.

Passaram: acesso privado, bindings, checkout, compilação, lint, protocolo Node,
licenças, PostgreSQL sintético e etapa instrumentada Android 13 com reinício real.
Falhou a etapa combinada assinatura/verificação; publicação não executou.
O log público mostra somente o erro sanitizado. Os diagnósticos privados foram
removidos pelo cleanup, portanto não se afirma ter recuperado a mensagem interna
desse runner.

## Reprodução local sem recompilar

Foi usado o APK unsigned local já compilado da mesma implementação do aplicativo
(código do app inalterado desde c37e456), com a primeira chave definitiva existente.
Nenhuma chave foi gerada ou substituída nesta correção. A assinatura diagnóstica
local reproduziu `APK v2 signature required` no verificador antigo.

SDK build-tools 35.0.0 / apksigner:

- verificação padrão: `Verifies`, v3=true, v2=false;
- verificação explícita `--min-sdk-version 24 --max-sdk-version 27`: `Verifies`,
  v2=true, mesmo certificado RSA-3072 esperado;
- APK: minSdk=33, targetSdk=35, pacote `cam.monitoria.agent.privatepilot`,
  versão `0.1.0-private`, versionCode=1, não-debuggable.

Para este APK, a verificação padrão seleciona v3; o resultado v2=false não prova
que seu bloco esteja ausente ou inválido. A reprodução local comprova um defeito
no gate anterior, compatível com a etapa que falhou no CI. Não substitui a
reexecução do workflow corrigido nem prova por si só que não haja outro bloqueio.

## Correção e segurança

O verificador exige: verificação padrão bem-sucedida com v3/v3.1, exatamente um
signer e fingerprint esperada; adicionalmente executa verificação criptográfica
v2 explícita e exige o mesmo signer/certificado. Não basta procurar presença do
bloco ou aceitar saída de comando com falha. Preservados package e rejeição de
APK debuggable. Não reduz minSdk, não afirma suporte a Android 7/8 e não troca
assinatura para contornar o gate.

O driver executa os sete testes do verificador após assinar/verificar e antes
de empacotar/publicar, sem repassar keystore ou senhas aos testes. O resumo de
contagens existente dos outros gates permanece inalterado.

## Validação desta correção

- 7 testes comportamentais: SDK real aceita assinatura v2+v3 válida e rejeita
  certificado diferente, APK adulterado e APK reempacotado sem assinatura;
  saídas simuladas rejeitam v3 sem v2, v2 sem v3 runtime e certificados diferentes
  entre esquemas.
- 34 testes existentes do driver aprovados.
- py_compile e git diff --check aprovados.
- A assinatura local foi somente diagnóstica; não é o pacote aprovado do CI nem
  foi publicada para o cliente. Relatórios locais não substituem proveniência do
  APK a ser gerado pelo runner no SHA fixado.

Revisão independente favorável por inspeção, condicionada aos gates do SHA final.

Pendentes: pin do novo commit privado no Downloads,
integração autorizada do workflow e uma execução controlada. Sem migration,
flag, autorização de projeto, deploy, distribuição Windows/Linux ou alteração
de produção. Homologação física SK210/PDV continua separada.

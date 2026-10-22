# MonitorIA Android — atualização VIP sem barra superior

A TWA tem duas origens confiáveis: `https://monitoria.cam` (principal) e
`https://vip.monitoria.cam` (adicional). A configuração precisa concordar
em `twa/twa-manifest.json`, no Android Manifest, em
`twa/app/src/main/res/values/trusted_origins.xml` e nos
`assetStatements` de `twa/app/src/main/res/values/strings.xml`.

**Versão preparada no repositório:** Android `1.0.1`, `versionCode 4`,
pacote **`cam.monitoria.twa`**. Não confundir com a versão do Agent de
Windows/Linux. Antes de enviar à Play, confirme na Play Console o maior
`versionCode` **já usado em todas as faixas**; ele precisa ser inferior a 4.
Se for 4 ou maior, ajuste `appVersionCode` no `twa/twa-manifest.json`
e `versionCode` no `twa/app/build.gradle` para um inteiro maior
e mantenha as versões sincronizadas.

## 1. Codespace: atualizar a main

```bash
cd /workspaces/MonitorIA
git switch main
git pull --ff-only origin main
git status --short
```

Se houver arquivos alterados, não descarte alterações do Codespace sem
conferir a origem. Não faça `bubblewrap init` nem `bubblewrap update`:
esse projeto Android já existe e a regeneração pode substituir os ajustes
multi-origem. Não crie uma keystore nova.

## 2. Conferir pré-requisitos, keystore e alias

A keystore correta da MonitorIA foi conferida via `keytool -list` e contém
uma `PrivateKeyEntry` com alias `monitoria`. O SHA-1 conferido corresponde
à impressão digital de upload exigida pela Play Console:
`0C:20:EC:19:39:CF:19:6F:42:92:6D:E7:44:D0:05:7A:13:3F:9E:7C`.
O `twa-manifest.json` usa o alias `monitoria`. **Não recrie nem renomeie a chave**.
A fingerprint SHA-256 da keystore local deve ser comparada ao certificado
de **upload** na Play Console antes do envio; o certificado de assinatura
do app instalado na Play pode ser diferente.

Se o `bubblewrap build` falhar em `apksigner` com erro de alias,
confira a presença de `"alias": "monitoria"` no
`twa/twa-manifest.json` após sincronizar a `main` e verifique o
`PrivateKeyEntry` da keystore instalada. Não publique senhas em logs: o CLI pode incluí-las na
linha de comando do apksigner quando ocorre uma falha.



```bash
java -version
bubblewrap --version
test -f /workspaces/MonitorIA/twa/android.keystore \
  && echo "Keystore de upload encontrada" \
  || echo "FALTA a keystore ORIGINAL — NÃO gere outra"
grep -n 'versionCode\|versionName' twa/app/build.gradle
grep -n 'appVersionCode\|appVersionName\|additionalTrustedOrigins' twa/twa-manifest.json
grep -n 'monitoria.cam' twa/app/src/main/res/values/strings.xml
```

Se a keystore estiver ausente, recupere a **mesma** chave de upload
utilizada nas versões anteriores da Play Store; nunca coloque a chave
ou senhas no Git.

## 3. Confirmar associação dos dois domínios

```bash
for host in monitoria.cam vip.monitoria.cam; do
  echo "==== $host ===="
  curl -fsSL "https://$host/.well-known/assetlinks.json" |
    python3 -m json.tool
done
```

Cada host precisa retornar JSON válido contendo
`delegate_permission/common.handle_all_urls`, o pacote
`cam.monitoria.twa` e a **fingerprint SHA-256 do certificado de assinatura
do aplicativo na Play Console** (não a chave de upload). Confira em
**Play Console → Integridade do app → Assinatura de apps**. Se falhar,
corrija as variáveis `TWA_PACKAGE_NAME` e
`TWA_SHA256_FINGERPRINTS` na Vercel/Production e o deploy antes de
testar a ausência da barra. O código do backend já atende o mesmo caminho
em ambos os hostnames, mas isso não substitui a validação HTTP real.

## Compatibilidade mínima Android e erro de compilação

A versão atual do Bubblewrap pode resolver `com.google.androidbrowserhelper:androidbrowserhelper:2.7.4`, que exige **API 24**. O projeto agora define `minSdkVersion 24` em dois arquivos:
- `twa/twa-manifest.json` (fonte de configuração Bubblewrap)
- `twa/app/build.gradle` (projeto Gradle atual)

Se aparecer `uses-sdk:minSdkVersion 21 cannot be smaller than version 24`, atualize a `main`, inspecione `git status --short` e confira os dois `minSdkVersion` antes de repetir `bubblewrap build`. Evite `tools:overrideLibrary`, que não corrige APIs ausentes nas versões antigas do Android. Android 7.0 (API 24) passa a ser o mínimo suportado. Nunca altere o `packageId` ou a keystore. O build local pode ter modificado arquivos rastreados; preserve suas alterações antes de sincronizar.

## 4. Gerar AAB sem regenerar o projeto Android

```bash
cd /workspaces/MonitorIA/twa
bubblewrap build
test -s app-release-bundle.aab && ls -lh app-release-bundle.aab
```

O Bubblewrap pode solicitar senhas **localmente**: não as cole em
conversas ou commits. Baixe o arquivo
`/workspaces/MonitorIA/twa/app-release-bundle.aab` pelo Explorer do
Codespace (clique direito → Download). Não envie o APK nem o
`android.keystore` à Play. Se o build regenerar arquivos, confira
`strings.xml` e `trusted_origins.xml` antes de publicar: os dois
domínios precisam continuar presentes.

## 5. Play Console e teste

1. Publicar esse **AAB** primeiro na faixa **Teste interno** do app
   existente `cam.monitoria.twa`, nunca criar outro aplicativo.
2. Instalar **via Play Store** no Android de teste e testar login,
   navegação Standard → VIP e VIP → Standard, sem barra de URL,
   passkeys e notificações push. Verificar também links de evidências.
3. Após o teste interno real, liberar à produção.

Um deploy web não atualiza o AAB já instalado. Caso a barra continue
visível após o novo AAB, investigar a validação de Digital Asset Links
de **cada** origem no aparelho antes de aplicar qualquer workaround.

Referência oficial:
https://developer.chrome.com/docs/android/trusted-web-activity/multi-origin/

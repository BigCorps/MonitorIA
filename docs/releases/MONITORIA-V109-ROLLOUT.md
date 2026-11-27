# MonitorIA 1.0.9 — finalização e publicação coordenada

## Android convencional (primeira distribuição)

Aplicação cam.monitoria.agent, Android 13+, 0.3.1 / versionCode 2. Não usa o certificado do PDV privado. O APK sem assinatura é apenas candidato qualificado: nunca distribuí-lo.

Crie a chave localmente, em uma pasta fora do repositório, usando Java JDK 17+ (keytool) e o GitHub CLI autenticado como proprietário. Crie o ambiente android-conventional-signing nas configurações do repositório MonitorIA, restringindo a branch codex/agent-v109-stability e aprovando execuções. Use senha forte e backup cifrado independente do GitHub. Não cole segredos em chats, logs ou arquivos versionados.

PowerShell, em pasta privada escolhida pelo responsável:

```powershell
$key = Join-Path $PWD "monitoria-conventional.p12"
if (Test-Path $key) { throw "A chave já existe. Não substituir." }
keytool -genkeypair -keystore $key -storetype PKCS12 -alias monitoria-conventional -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=MonitorIA Android, O=BigCorps, C=BR"
if ($LASTEXITCODE -ne 0) { throw "Falha na criação da chave" }
keytool -exportcert -keystore $key -alias monitoria-conventional -file monitoria-conventional.cer
if ($LASTEXITCODE -ne 0) { throw "Falha na exportação do certificado público" }
$fingerprint = (Get-FileHash monitoria-conventional.cer -Algorithm SHA256).Hash.ToLower()
[Convert]::ToBase64String([IO.File]::ReadAllBytes($key)) | gh secret set MONITORIA_ANDROID_CONVENTIONAL_SIGNING_STORE_B64 --repo BigCorps/MonitorIA --env android-conventional-signing
if ($LASTEXITCODE -ne 0) { throw "Não foi possível configurar o keystore" }
gh secret set MONITORIA_ANDROID_CONVENTIONAL_STORE_PASSWORD --repo BigCorps/MonitorIA --env android-conventional-signing
gh secret set MONITORIA_ANDROID_CONVENTIONAL_KEY_PASSWORD --repo BigCorps/MonitorIA --env android-conventional-signing
"monitoria-conventional" | gh secret set MONITORIA_ANDROID_CONVENTIONAL_KEY_ALIAS --repo BigCorps/MonitorIA --env android-conventional-signing
gh variable set MONITORIA_ANDROID_CONVENTIONAL_CERT_SHA256 --body $fingerprint --repo BigCorps/MonitorIA --env android-conventional-signing
```

Digite a mesma senha PKCS12 nas duas solicitações de secret. Guarde o p12 e a senha em locais seguros e distintos. Não gere uma segunda chave no futuro. Certificado público pode ser compartilhado. O workflow verifica assinatura e fingerprint, instalação API 33 e manifesto antes de criar draft.

## Store / Blob

Somente MonitorIA-Store-Setup.exe da release draft 461102678 (asset 802214908). SHA256: 4b7d14e3868e0c5e4632ba200b5db66f2c26e7b82f3b6cbcf5aa63fa507b7ee0. Upload ao Blob público já usado pela Microsoft, caminho novo agent/1.0.9/MonitorIA-Store-Setup.exe, sem sobrescrever a versão 1.0.6. Verificar SHA256 do download HTTPS público e enviar URL imutável ao Partner Center. Não publicar Store no GitHub para usuários; manter link apps.microsoft.com. Não enviar outros instaladores ao Blob.

## Rollout de downloads

Preservar os drafts assinados e seus hashes. Somente após homologação física, validação de backend/migração e aprovação de publicação, publicar os drafts de Windows 24/7, Linux x64/ARM64, Android convencional e PDV conforme seu canal. PDV continua com autorização por integração; o download convencional tem identidade independente. As URLs fixas da 1.0.9 já estão no catálogo, mas não devem ser oferecidas antes da publicação. Sem links latest, sem URLs de draft unsigned.

Definir coordenadamente em Production (e Preview apenas para validação controlada): AGENT_RECOMMENDED_VERSION e AGENT_DOWNLOAD_PUBLISHED_VERSION = 1.0.9, AGENT_WINDOWS_DOWNLOAD_URL, AGENT_LINUX_X64_DOWNLOAD_URL, AGENT_LINUX_ARM64_DOWNLOAD_URL conforme V109_INSTALLER_URLS. AGENT_ANDROID_DOWNLOAD_URL conforme V109_ANDROID_URL, MONITORIA_ANDROID_CONVENTIONAL_ENABLED=true e NEXT_PUBLIC_MONITORIA_ANDROID_DOWNLOAD_ENABLED=true somente após pareamento e entitlement homologados. MONITORIA_PDV_V109_PUBLISHED=true apenas após validar o canal integrado. Atualizar CURRENT_AGENT_VERSION para 1.0.9 na promoção definitiva, e atualizar testes de fallback. Conferir URLs reais anonimamente e HTTP 307 nas rotas públicas e autenticadas, Standard, VIP, trial, instaladores, integrações, diagnóstico, versões e aviso de atualização. Não trocar versões históricas, compatibilidade de atualização, ou testes de baseline indiscriminadamente. Verificar versões reais dos executáveis, pacote e recursos nativos. Manter rollback 1.0.6 e URLs antigas até conclusão. Auditar alertas operacionais para que não comparem versões Android com versão desktop.

## Liberação autorizada em 27/11/2026

Responsável autorizou distribuição antes da homologação física, a ser feita individualmente com clientes. Banco: migração aplicada 20261127224412_android_conventional_agent_and_channel_version_alerts_v109. Releases diretas publicadas como prerelease preservando todos os hashes e manifestos assinados, sem reconstrução; Store permanece draft e URL Blob confirmada pelo responsável. Preservar a 1.0.6 para rollback. Não anunciar 1.0.9 como disponível na Microsoft Store antes da certificação.

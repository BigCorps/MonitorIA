# Assinatura do Android Lite 0.1.1

Este procedimento prepara um APK local e verifica a assinatura. Nenhum dos comandos publica arquivos, altera o aparelho ou aciona CI.

| Finalidade | Pacote | Versão | Código | Identidade |
| --- | --- | --- | --- | --- |
| Laboratório | cam.monitoria.lite.pilot | 0.1.1-pilot | 2 | Descartável em cada compilação |
| Candidato interno | cam.monitoria.lite | 0.1.1 | 2 | Certificado persistente do ambiente privado |

O candidato tem pacote próprio. O Android não transfere os dados dos aplicativos anteriores para ele. Para evitar outro acesso ao caixa, usar na instalação inicial apenas o candidato aprovado. Atualizações futuras devem conservar o pacote e a assinatura, com código de versão maior. Se houver outra sessão de vídeo ativa, encerrá-la antes de iniciar a nova.

## Conferir sem acesso a segredos

Usar Linux, Python 3, JDK 17 ou 21 com keytool e o SDK Android com plataforma 35 e Build Tools 35.0.0. Definir ANDROID_HOME com o caminho absoluto do SDK. Na raiz do projeto, executar a prova local sem herdar vínculos privados.

~~~sh
env -i PATH="$PATH" ANDROID_HOME="$ANDROID_HOME" python3 -I android-lite/checks/test_signing.py
~~~

A prova usa uma cópia temporária dos fontes e credenciais descartáveis. Confere os dois pacotes, assinatura v2 e v3, rejeição de certificado divergente e de APK alterado, ausência de credenciais e proteção contra sobrescrita. Não preserva APKs, chaves ou senhas. Para gerar apenas um APK de laboratório, executar o comando abaixo.

~~~sh
env -i PATH="$PATH" ANDROID_HOME="$ANDROID_HOME" android-lite/build-pilot.sh
~~~

O arquivo fica em android-lite/out/MonitorIA-Lite-0.1.1-piloto.apk. Por usar assinatura descartável, não permite uma atualização normal entre duas compilações de laboratório.

## Preparar o candidato em ambiente privado

Usar uma cópia limpa do SHA revisado e um executor privado e isolado. O executor deve fornecer os vínculos existentes do ambiente android-private-signing. Manter as credenciais fora do repositório, dos argumentos do shell, do histórico e dos logs. Não disponibilizar esses vínculos a um PR público nem a código não aprovado.

| Vínculo | Origem |
| --- | --- |
| MONITORIA_ANDROID_SIGNING_STORE_B64 | Segredo do repositório de chaves existente em Base64 |
| MONITORIA_ANDROID_STORE_PASSWORD | Segredo de acesso ao repositório |
| MONITORIA_ANDROID_KEY_ALIAS | Nome protegido da chave autorizada |
| MONITORIA_ANDROID_KEY_PASSWORD | Segredo da chave autorizada |
| MONITORIA_ANDROID_CERT_SHA256 | Referência independente e protegida do certificado esperado |

~~~sh
android-lite/build-candidate.sh
~~~

A ausência de qualquer vínculo interrompe a geração. O script verifica o certificado antes de assinar e valida o pacote final conforme o [procedimento de verificação](../docs/android/RELEASE-SIGNATURE-GATE-2026-10-30.md). Exige um único assinante com a mesma impressão SHA-256 na verificação padrão v3 e na verificação dedicada v2 para APIs 24 a 27. Confere também pacote, versão, minSdk 25, targetSdk 35 e ausência de depuração.

A saída validada é android-lite/out/MonitorIA-Lite-0.1.1-interno.apk. O script não sobrescreve um candidato existente. Usar um diretório de trabalho limpo para cada execução. Registrar no ambiente protegido o SHA do código aprovado e o SHA-256 do APK emitido. Se a execução falhar, não usar um arquivo anterior como resultado da tentativa.

Para verificar novamente o candidato, basta disponibilizar a referência confiável MONITORIA_ANDROID_CERT_SHA256 e o SDK. A verificação dispensa a chave e as senhas.

~~~sh
python3 -I android-lite/build_lite.py verify-candidate android-lite/out/MonitorIA-Lite-0.1.1-interno.apk
~~~

A assinatura não comprova desempenho, instalação, compatibilidade física ou autorização de distribuição. A liberação segue os [controles operacionais aplicáveis](../docs/operations/GITHUB-ACTIONS-COST-GATES.md).

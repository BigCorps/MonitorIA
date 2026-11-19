# Android — causa reproduzida do gate verify

Run41089523165, job124179445676, workflow1f09a81d6721b443946e10c19cec23d7b659e3e0,
fonte72bbc9d02251f9734983bbd52cf3cb44c4ed9c71. O diagnóstico sanitizado indicou
`gate=verify`. Alinhamento e assinatura foram concluídos antes desse gate.

O log comprova que a action do emulador instalou Build Tools37.0.0 automaticamente.
O assinador usa35.0.0, mas verify-release.py selecionava a maior versão instalada.
SDK37 mudou a saída do certificado de `Signer #1 certificate SHA-256 digest:`
para `V3.0 Signer: certificate SHA-256 digest:`. O regex antigo não encontrava o
certificado e emitia `Unexpected release certificate`, apesar de a assinatura
criptográfica ser válida e a fingerprint corresponder à chave definitiva.

## Reprodução sem build ou chave nova

SDK37 Linux obtido de dl.google.com, SHA1 conferido contra repository2-1.xml:
70954e99f4c3d9d46ee70fa32624672fe7cd6ebe. Com o mesmo APK diagnóstico local:

1. verifier antigo selecionando37: rejeita com Unexpected release certificate;
2. apksigner37 direto: Verifies, v3=true, mesmo certificado RSA3072 esperado;
3. verifier corrigido com35 e37 reais coexistindo: passa usando35.

Isso reproduz um bloqueio concreto na subetapa confirmada pelo runner. Não exige
outro secret, mudança de plano, regeneração de chave nem flexibilização da assinatura.

## Correção

Pin explícito35.0.0 no verifier, igual ao signer. Exige apksigner/aapt nesse pin;
se ausentes, falha sem fallback. Mantém v3 runtime, v2 explícito, signer único,
certificado esperado e package/nondebuggable. A instalação adicional de versões
pela action deixa de alterar a ferramenta de confiança. Não adiciona input
inexistente à action nem remove ferramentas compartilhadas do runner.

## Validação e limites

9 testes comportamentais do verifier e41 testes do driver aprovados; teste real
com SDK35+37 coexistindo aprovado; py_compile/diff-check aprovados. Revisão
independente favorável por inspeção. Código do aplicativo, versão e chave inalterados.
Nenhum build remoto ou publicação executado nesta correção. O APK local é apenas
diagnóstico; entrega continua dependente da execução do workflow no novo SHA,
assinatura/verificação/testes e download de retorno da release. Piloto físico
SK210 continua separado. Não altera produção, Agent desktop ou main do MonitorIA.

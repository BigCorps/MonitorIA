# Android — diagnóstico sanitizado da etapa final

Run `41079435472`, job `124144290152`, workflow
`572daf70c17b3c364e17e28ad092be074945d92b`, fonte
`d8499a35cba89dee5d442ba36479904f2574e92c`.

A instrumentação Android passou novamente; assinatura/verificação combinada
falhou e publicação não executou. O wrapper público não identifica a subetapa;
os arquivos privados foram removidos. Não se pode afirmar que o certificado,
o keystore, os testes agregados ou o empacotamento tenham causado essa falha.
A correção anterior do verificador v2/v3 permanece coberta por testes, mas não
resolveu comprovadamente o bloqueio do runner.

## Reprodução local sem build novo

Com o APK unsigned local já compilado da mesma implementação do app e a primeira
chave definitiva, passaram: zipalign, assinatura SDK, verificação v3/v2, sete
testes reais/simulados do verificador, empacotamento e inventário dos três arquivos.
O resumo de testes foi substituído apenas nessa reprodução diagnóstica porque os
relatórios instrumentados do runner não existem neste ambiente. Logo, isso não
valida o resumo real de CI nem autoriza distribuir esse APK local como homologado.
Nada foi publicado e nenhuma assinatura foi substituída.

## Correção do diagnóstico, sem enfraquecer gates

- Marcadores de subetapa conhecidos: resumo JVM/Android/Node/PostgreSQL/licenças/
  testes do driver; bindings/SDK/APK; decode/align/sign/verify/testes/package.
- O relatório público contém somente IDs de uma lista fechada e contagens inteiras
  limitadas. Nunca conteúdo de logs, mensagens arbitrárias, classes/testes,
  dependências, caminhos, chaves, tokens ou senhas.
- Modo `status` lê o relatório com allowlist, tamanho limitado e rejeição de
  symlink/estrutura inválida. Fallback genérico, sem traceback ou eco do arquivo.
- O workflow só mostra esse relatório filtrado quando a etapa de assinatura falhar.
- Reporter Node passa a ser TAP explícito, preservando os mesmos seis testes e a
  exigência de zero falhas/skips. Não se presume que esse fosse o erro do runner.
- Gates e certificado esperado preservados; nenhuma nova tentativa remota lançada.

## Validação

41 testes do driver passaram (sete regressões novas de contagens/privacidade/
subetapas), sete testes do verificador passaram e seis testes Node passaram com
TAP explícito, zero falhas/skips. py_compile e diff-check aprovados. Revisão independente favorável; o revisor
reexecutou os 41 testes sem falhas. Atualização do pin do Downloads e integração
autorizada são gates antes da próxima rodada.

Não declarar causa confirmada até obter relatório do runner. Se falhar de novo,
o diagnóstico indicará qual gate exige correção sem publicar logs privados.
Nenhuma alteração em produção, Agent desktop, chave, versão ou código do app.

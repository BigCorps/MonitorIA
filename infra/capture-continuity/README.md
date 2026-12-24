# Continuidade de captura privada — candidato Agent/Cloud 1.1.0

**Estado:** implementação candidata, não ativada, não ligada aos gravadores atuais. Incidente Rubi de 24/12/2026: perfil da GERAL expirado até 12h49 BRT; a recuperação Onii confundia falha de consulta do banco com 401. O Medium reduz a pressão no banco, mas não é garantia de continuidade.

## Contrato

- A rota Onii volta a validar o módulo e a licença em cada operação. Falha de consulta retorna 503; 401 é negativa verificada; 429 conserva o rate limit. Não há cache de credenciais ou busca de dados sem autorização.
- O status Onii e a rota de perfil do piloto explicitamente configurado podem emitir uma autorização **distinta** de captura privada. Exigem `captureLease=1` e opt-in exato em `MONITORIA_PRIVATE_CAPTURE_LEASE_SCOPES` (lista de `purpose/organizationId/agentId/cameraId`, propósitos `onii` e `ordinary`), desligado por padrão. Reutilizam as consultas e verificações existentes; nenhum novo cron/RPC. Nunca emitir para sessão histórica, licença expirada ou escopo indeterminado.
- A autorização contém propósito, organização, Agent, câmera, vínculo e revisão de perfil (polígono fiscal ou revisão ordinary), instante de emissão e vencimento. Prazo máximo aprovado: 2 horas desde a emissão, nunca além do entitlement. A política local reduz conservadoramente esse prazo por latência e margem de relógio.
- O protótipo Python só aceita resposta HTTPS autenticada **fresca**, em memória, de uma requisição iniciada e correlacionada pelo próprio gravador. Não é uma credencial bearer nem um token verificável vindo de disco; nunca persistir ou restaurar em restart. Sem dependência de provider ou chave nova. A política de gravação online permanece separada.
- A falha temporária permite apenas copiar originais fechados no período da autorização, para área privada/quarentena. Não permite ler evidência, montar/publicar clipe fiscal, usar URL assinada, inferir ou alterar a fila. Uma negativa confirmada, mudança de escopo, relógio incompatível, prazo atingido, ausência de autorização ou limite de recursos interrompe a rotina. Uma revogação remota durante queda total de rede só é observável no retorno da comunicação ou vencimento.
- A resposta atrasada de uma requisição superada não pode reabrir a autorização. Negativa atrasada invalida também uma requisição em voo. Verificar antes e imediatamente no commit atômico. Após retorno, expor apenas originais que passem por revalidação live do mesmo módulo/câmera/perfil/licença e política já existente de cobertura fiscal; nunca completar lacunas ou somar ângulos.

## Gate obrigatório antes de ativar

1. Integrar a política aos gravadores antecipados CAIXA e GERAL do PR #438 sem reiniciar a captura principal, usando lock e origem local vinculada; não diminuir a retenção de 30 h e não ampliar quota/reserva. Integrar a nova emissão ao cliente de perfil com leitura e validação explícitas; não reutilizar permissões ordinárias expiradas. Autorização de cliente auto-registry fora do piloto ainda precisa distinguir falha RPC de ausência de candidato.
2. Mídia fica na mesma timeline e arquivo privado quando possível, com índice de quarentena e prazo original; sem cópia dupla e sem upload offline. Uma revogação explícita cancela permissão e impede liberação de quarentena. Dar tratamento à mídia conforme prazo e contrato, sem antecipar exclusão de evidência publicada.
3. Em ambiente isolado: simular 401 verdadeiro, 403, 429, 503/522, timeout, 59/119/121 min, expiração do entitlement, perfil alterado, troca de câmera, relógio regressivo, latência, resposta fora de ordem, restart, disco e perda de stream. Medir continuidade, cobertura, CPU/IO, retenção, recuperação idempotente e falta de mídia genuína.
4. Sem habilitar env/config de produção, merge, release ou modificar cliente antes de revisão independente, CI e autorização de ativação. Pilotar somente Rubi, observar primeiro fechamento real, depois escalar. Desligar o opt-in e voltar o consumidor autorizado anterior é o caminho de rollback; não apagar arquivos publicados.

## Testes

`python3 -B -m unittest discover -s infra/capture-continuity -p 'test_*.py'` e testes TypeScript `test/onii-recovery-outage.test.ts`, `test/private-capture-lease.test.ts`. Estes são testes de contrato; não certificam relay, captura real, upload ou operação após duas horas.

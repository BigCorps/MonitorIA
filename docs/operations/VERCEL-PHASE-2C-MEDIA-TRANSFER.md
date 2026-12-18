# Fase 2C — transferência de mídia (piloto opt-in, ainda não homologado)

Responsável pela liberação: proprietário BigCorps. Autorizado 18/12/2026: backend compatível, uma VM Inference, fallback, sem atualizar Agents Windows nem liberar para todos os clientes. GitHub é a fonte da verdade; publicação web apenas pelo coordenador 2B.

## Baseline observado (18/12/2026, janela móvel de 24h)

- 2.272 ingestões de eventos, 7.548 frames, 1.279,2 MB de bytes conhecidos (128 live / 479 frames / 71,3 MB; 546 shadow / 1.802 frames / 266,4 MB; 1.598 web ou legado / 5.267 frames / 941,5 MB).
- PDV temporal: 151 sessões, 9.264 frames e 334 MB de bytes conhecidos, separados do cálculo de storage_assets.
- Vídeos: 9,32 GB de clips com tamanho conhecido; existem outros sem tamanho conhecido.
- São bytes registrados no banco/manifesto, não faturamento ou Fast Origin Transfer da Vercel. Não extrapolar economia monetária.
- As rotas de downloads já devolvem redirects assinados em caminhos ordinários. Exceção legítima: transformação da geometria anamórfica para visualização; não eliminar nem modificar original.
- Agent Linux cloud-link (agent/src/v102/api.ts, submitCameraEventV102) é o produtor do JSON Base64; o Python da Inference consome as evidências. Atualizar somente o Python não elimina o tráfego de entrada. Uploads diretos de clipes existentes devem permanecer iguais.

## 2C.1 — primeiro candidato, sem alteração de captura
- Resolver a lista temporal privada de 2–64 frames em uma única chamada createSignedUrls, sem alterar TTL, bytes, ordenação, concorrência, hash SHA-256, autorização ou máscara. Validação por path exato, origem HTTPS/host, bucket, token e conjunto de respostas, antes de baixar. Mantém o caminho de recuperação de vídeo original.
- Compartilhar o schema de metadados dos eventos v2 sem mudar o contrato Base64; preparar schema estrito de manifesto, caminho de staging derivado pelo servidor e verificadores de bytes (tamanho, MIME, JPEG, SHA-256). Testes unitários não são homologação de upload.
- Não ativar nenhum endpoint de upload direto no presente PR. Gates integrais do web e regressão dos fluxos PDV e eventos continuam necessários antes de alteração da main.

## 2C.2 — trabalho necessário para o backend autorizado (não realizado neste candidato)
Construir um único pipeline de admissão legado/direto. Não criar uma segunda implementação de elegibilidade ou cobrança, nem utilizar uma URL fornecida pelo Agent como identidade do objeto.

1. Prepare autenticado (mesmo authenticateAgentCamera da v2) com flags desligadas por padrão e allowlist servidor ligada exatamente a uma instalação Linux, org/câmera e prazo. Verificar sessão, estado, entitlement, trial, plano efetivo e rate limit. Reusar envelope/limites originais (até 4 labels únicos, 1 KiB–2 MiB por frame, total 3 MiB, duração até 15 min). Gravar grant vinculado ao Agent/evento/câmera/org, manifesto e fingerprint, lease curto, limite de grants ativos e bytes. Nenhum job/ACK nesta etapa.
2. URLs assinadas para bucket staging privado com MIME/teto restritos e nomes imutáveis derivados do grant, upsert:false. A janela nativa de assinatura de upload no Supabase é 2h (https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl); lease de confirmação proposto de 10 min não revoga esse token. Nunca confundir expirações; sem token/URL em logs, sem privilégio Storage genérico no cliente. Cleanup só depois que a capacidade de upload expirou, por rotina existente e com limite, sem tocar objetos canônicos. Não criar cron extra.
3. Confirm autenticado revalida escopo, plano, sessão, validade e grant. Ler tamanho real e stream limitado com timeout, verificar MIME, bytes, JPEG e SHA-256 (não confiar em hash/ETag do cliente). Fixar identidade imutável do objeto e garantir não mutação durante verificação/cópia; copy server-side de staging para canonical, quando comprovado suporte cross-bucket e não substituição. SDK tem opção destinationBucket; documentação pública descreve copy no mesmo bucket. Homologar a operação real em staging antes de usar. Se o único caminho seguro for retransmitir bytes pelo web, não declarar redução de transferências.
4. Admitir exclusivamente pelo mesmo mecanismo de job/ingestão e frozen context, seleção de labels do plano, caminho canônico, storage_assets/event_ingestion_frames, prontidão da evidência e processamento/ordinary bridge atuais. Nenhum ACK antes de todos os objetos e manifesto duráveis. Repetições/fallback usam o mesmo eventId (camera_id,agent_event_id); grants concorrentes e confirm não podem criar segunda análise, cobrar duas vezes ou substituir objeto confirmado. Uma falha após criação do job exige compensação segura/recovery, nunca ACK falso.
5. Fallback v2 existente com os MESMOS bytes previamente preparados e eventId. Não recapturar/reencodificar para tentar novamente, não descartar spool antes do ACK, preservar recuperação de sessão por repair, retry e restart. Rejeições de autorização/revogação não são contornadas via fallback. Confirmar comportamento com resposta perdida/timeout durante confirm; observar o estado durável e não sobrescrever nem apagar evidência admitida. Caso inelegível usa legado de modo transparente.

## 2C.3 — candidato Linux separado e homologação real (não realizado)
- Seguir AGENTS.md e GITHUB-ACTIONS-COST-GATES.md. Não tocar agent/** no PR web; candidato Linux cloud-link em branch nativa própria, opt-in local/servidor simultâneo, não publicar tags ou instaladores Windows, sem trocar versão recomendada nem compartilhar credenciais.
- Teste em VM controlada, escopo identificado com o responsável: fluxo legado, direto, rejeição de hash/escopo/revogado/expirado, upload incompleto, queda de rede, restart, replay/fallback e recuperação de sessão. Manter captura e outras câmeras/VMs.
- Comparar por janela e volume de eventos: bytes Base64 recebidos, bytes web→Storage, bytes Storage→web; invocações, p50/p95, ACKs duráveis, duplicidades, retries/fallback, idade da fila, 4xx/5xx, disponibilidade/evidência, SHA e qualidade original. Sem redução de resolução, amostragem, retenção, chamadas ou alteração de regras de IA. Não ajustar preços.
- Rollback: desativar allowlist (novos grants negados), cliente retorna legado; preservar fila, bytes e grants para recuperação/auditoria até expiração segura. Gate de produção 2B intacto. Expandir apenas após autorização e resultados comparáveis do piloto.
- 2D separada: mover trabalho pesado de mídia/IA para infraestrutura adequada, com controle de custo e contratos existentes. Não confundir esta otimização de assinatura com migração do runtime.

Status: primeiro candidato em preparação; nenhuma VM, bucket, flag, política, cron, dados ou produção alterados.

# Ativação automática da prevenção de perdas — continuidade 22/12/2026

Objetivo autorizado: novas câmeras comerciais elegíveis sem vendas em live; não repetir as etapas 2C/2D ou testes positivos anteriores, não tocar na main/deploy/fiscal.

## Estado real

- Ideal Life ENTRADA e Rubi GERAL permanecem configuradas em live (issue MonitorIA-Inference #17); não alterar as estações existentes.
- A seleção de estação ainda depende da lista privada `MONITORIA_ORDINARY_EVENT_STATIONS`, autenticação de broker por escopo e de o worker/Agent real estar pronto. Não ampliar acesso global, não criar credenciais reaproveitadas e não considerar simples câmera online como pronta.
- O modo novo `market_auto`, protegido por `MONITORIA_ORDINARY_AUTO_MARKET_ENABLED=1`, permite à infraestrutura provisionar uma estação já autorizada em uma única modalidade, sem estágio shadow obrigatório e sem uma segunda lista de Agent para sincronizar o perfil. Não habilitar esse modo em estação sem worker dedicado, Agent 2C/ordinary compatível e autenticação.
- Na ingestão: somente câmera/Linux/Agent/organização exatos; verificar ausência de vínculo fiscal nos dois esquemas (PDV Legal e agent_pdv_terminals, inclusive Onii e Syndata). Qualquer vínculo, inclusive draft/pausado, bloqueia este auto-opt-in conservador, bem como falha de consulta. Não consultar histórico de vendas para deduzir função.
- O perfil congelado precisa conter a meta exata, zona de acesso real, circulação de cliente e mercadoria marcada; caso contrário manter a ingestão convencional (sem shadow novo). Não inventar soleiras ou mercadorias. Reaproveitar migration seletiva de 18/12 e regras de prova: não acusa furto; caso qualificado vai para revisão humana. Não modificar pagamentos, perfil histórico, PDV V4 nem a rota 2C.
- Flags e modos atuais preservados. Sem ativação global, migração ou alteração de produção neste commit.

## O que falta para o onboarding completamente automático (bloqueio explícito)

A estação ainda não é cadastrada dinamicamente. Hoje a configuração é variável Vercel, cópia de configuração local do systemd e chave do detector específica do tenant. Um simples novo modo não elimina a configuração inicial. Implementar registro persistente privado e revogável por câmera com confirmação do provisionador HMAC já existente da VM (vínculo verificado entre instalação, Agent, câmera, site e organização; capacidade e Qwen dedicado prontos). Armazenar somente digest de token na autorização backend, token em arquivo privado da VM; renovar/revogar sem adicionar cron nem enviar credenciais ao browser. Fazer a seleção na ponte e profile sync por esse registro, respeitando modos explícitos existentes. Atualizar a estação e as chaves autorizadas sem interromper as atuais. Não expor a chave fiscal ou service_role na VM, não realizar deploy Vercel por nova câmera e não escrever diretamente no ERP.

Não criar schema/migration especulativa: Supabase CLI/instância local não disponíveis no executor; exigir validação isolada do novo contrato de provisionamento, não repetir homologações existentes. Confirmar comportamento de idempotência, retry com mudança de perfil/vínculo e restauração antes de ativar a flag. Nenhuma nova câmera deve ficar esperando numa fila por inexistência de estação.

## Validação deste incremento

Dois testes novos e focados passaram (perfil/vínculo exato, inclusive bloqueio em falha de consulta), executados com Node local 24 usando type stripping e extensão .ts somente na cópia temporária. Sem build completo ou suíte antiga; não declarar produção homologada. O caminho de recebimento e repetição precisa de revisão coordenada com a mudança do registro, antes do merge.

Para economia de VM, ver branch MonitorIA-Inference `codex/phase-3b-adaptive-motion-lab`: reuso de detecções idênticas, candidato de região e cobertura preservada; não criar novo decoder. Checar custos de Fast Origin Transfer desde os horários de 2C/2D, sem tomar gasto de ciclo acumulado como economia atual. Nenhuma economia adicional prometida sem medição.

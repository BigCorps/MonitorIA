# Avisos — evidências reais são bloqueador de lançamento

Estado observado em 16/10/2026:
- `app/avisos/e/[id]/page.tsx` existe nas versões Standard e VIP, autenticada via `requirePushActor`; exige organização, MFA e recibo UUID.
- A RPC `public.aviso_evidence_receipt(uuid,uuid)` **não está instalada** no Supabase de produção. Uma URL ilustrativa como `/avisos/e/exemplo-001` não identifica recibo válido e deve continuar sem expor evento.
- A função SQL planejada está em `supabase/migrations/20261015232500_avisos_durable_backend_off.sql`, que também toca subsistemas financeiros; **não** aplicar essa migration integralmente sem revisão de compatibilidade com as funções atuais de crédito da Pesquisa IA.
- O template Meta homologado `monitoria_aviso_operacional_v1` possui botão **Ver Evidência** com URL dinâmica. No teste administrativo a URL usa UUID deliberadamente fictício. Isso **não comprova** consulta de evidência real.

## Critérios de aceitação antes de clientes

1. Instalar e homologar a consulta SQL de evidência e dependências mínimas, por migrações seguras e controladas, sem alterar regras de saldo/reservas/cobrança existentes por acidente.
2. Para mensagem de Avisos **real**, gerar e salvar recibo opaco único, vinculado ao dispatch, regra, organização, destinatário e evento(s). Não usar ID direto de câmera, de mídia ou de evento como sufixo do botão.
3. A URL canônica no template é `https://monitoria.cam/avisos/e/{receiptId}` (UUID real). Em `vip.monitoria.cam`, respeitar o mesmo contrato, a origem e o login da organização. O caminho `/avisos/e/exemplo-001` citado em planejamento é apenas exemplo textual.
4. Ao clicar, se não houver sessão: pedir login; se MFA for necessário: exigir MFA; validar sempre o destinatário autenticado, a organização, permissão RLS, retenção e existência do acontecimento antes de exibir evidências. Negar sem revelar dados se receipt não pertencer ao usuário, tiver expirado ou estiver revogado.
5. Evidência de evento deve conduzir à página de acontecimento correspondente, validando acesso de storage/clips; aviso puramente operacional pode mostrar explicação sem vídeo. Nunca construir página pública ou tornar gravações publicamente acessíveis.
6. E2E em Standard/VIP no navegador e telefone: ocorrência real -> regra -> reserva financeira única -> Push/SMS/Meta autorizado -> recibo -> clique -> evento correto; confirmar tratamento de timeout, replay, bloqueio de outro tenant, logout e organização trocada.
7. Um cliente não pode receber mensagem sem consentimento e telefone confirmado; uma mensagem não pode consumir mais de um crédito, e Push não cobra. Só habilitar `delivery_enabled`, `paid_enabled` e worker após homologação completa e rollout controlado.

## Proteções
Preservar PWA/TWA, Agent 1.0.3, Pesquisa IA, fluxo VIP/Standard e PDV Legal. Nenhum link fictício de QA serve como evidência de produção. A entrega de SMS foi recebida em teste individual; Meta permanece pendente de confirmação no aparelho. O trabalho de evidências não altera, por si, os gates de envio.

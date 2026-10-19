# Fechamento e provável criança

Mudança exclusiva do backend e do catálogo compartilhado de Avisos; não altera o Agent ou instaladores. Não habilita organizações, câmeras, regras ou consentimentos automaticamente e não reprocessa acontecimentos históricos.

## Fechamento

`establishment_closed` / “Loja fechou” exige uma sessão `closing_procedure` concluída com resultado `establishment_closed`, evidência atual e uma transição visual real de `open` ou `closing` para `closed` no marcador principal de acesso. A primeira observação já fechada não comprova um fechamento. A sessão gera no máximo um alerta, mesmo após resolução/reanálise. O aviso reutiliza autorização do destinatário, consentimento do canal, créditos, limites e entrega existentes.

## Provável criança

`probable_child` / “Provável criança identificada” está disponível somente por Push. Usa a classificação aproximada já produzida em `events.analyzed_payload.people`, com `apparentAgeGroup=child` e confiança de pelo menos 0,60. Requer o objetivo `PROINF_CHILD_ADULT_CLASSIFICATION` no perfil ativo da câmera; a implantação não acrescenta esse objetivo globalmente. A indicação continua sujeita a revisão humana e não identifica civilmente uma pessoa.

É enviado um aviso para cada novo acontecimento analisado elegível, com deduplicação pelo identificador do acontecimento. Não é um aviso por quadro, nem uma promessa de identificar cada pessoa ou cada passagem. A continuação de uma pessoa em outro acontecimento pode gerar outro aviso. Somente este código por Push ignora o intervalo de silêncio: dois acontecimentos distintos próximos continuam elegíveis. Outros códigos e canais preservam seus intervalos e limites.

O scanner mantém lote máximo de 100 e frescor de 15 minutos. Falha de captura, atraso na análise, evidência expirada, falta de consentimento ou dispositivo inválido podem impedir um envio. Não há chamadas adicionais ao modelo nem envio direto a provedores nesta mudança.

## Piloto ConviteIA

Escopo autorizado: fechamento pela câmera Entrada; provável criança pelas duas câmeras existentes da ConviteIA. Configuração operacional, adesão do próprio destinatário e confirmação do canal continuam separadas da migração. Os limites pagos existentes são compartilhados entre abertura e fechamento, não uma franquia adicional por aviso.

Validação automatizada: comportamento PostgreSQL exercita transições, escopo por organização/câmera/perfil, classificação estruturada, intervalo de silêncio, duplicação, frescor, retenção, consentimentos, dispositivo e preservação de permissões. A entrega real depende de um novo acontecimento físico elegível e de confirmação de entrega.

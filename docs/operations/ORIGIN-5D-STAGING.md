# 5D.1 — reutilização da capacidade temporária

22/12, 17h10–17h40 BRT. A rota 13 registrou 24 respostas 409 e duas 200. Não há causa individual no medidor. Na coleta seguinte Ideal Life (caixa e entrada), Rubi Geral e Manhattan tinham 64 quadros temporários cada, Green Plaza 63. As sete instalações tinham confirmações anteriores. Havia 66 grants vencidos na amostra (soma de 12,16,10,2,13,6,7). A reserva contabiliza inclusive ACKs até limpeza física. Para essas quatro instalações o limite cheio impede qualquer quadro novo. Fallback preserva evidência, mas transfere bytes pela Function.

Mover SOMENTE cleanupExpiredDirectGrants de retention (a cada 3h) para media-retention (15 min), sem novo cron. Nenhuma mudança em URLs assinadas, prazo mínimo de staging, confirmação, jobs, Storage, limite físico de 64 quadros/128 MiB, retenção de evidências ou política de IA. Manter exclusão física antes da liberação e limite de 64 grants por execução. Falha parcial retorna 207. A espera após cleanup_after pode continuar maior que 15 min com fila, indisponibilidade ou atraso. O limite ainda pode ser atingido dentro das próprias três horas.

Após deploy conferir grants vencidos, nova admissão e ACK por câmera, rota 13 e volume da rota 8 por evento. Comparar janelas completas e observar a próxima execução. Rollback pelo coordenador reverte o cron proprietário. Sem mudanças manuais no Storage ou cadastro. Pendências de 5D: Linux fora do escopo, Windows com autorização bilateral nova, PDV somente onde ainda necessário. Não expandir pela simples remoção do filtro de plataforma.

Consulta de leitura para acompanhar 5A, sem conteúdo de clientes.

```sql
with scopes as (select agent_id,count(*) filter(where enabled and revoked_at is null) enabled from event_direct_upload_production_scopes group by 1)
select case when a.platform='win32' then 'Windows' when s.enabled>0 then 'Linux com escopo' else coalesce(a.platform,'unknown') end as grupo, m.route,m.outcome,sum(m.n) calls,sum(m.incoming) bytes,sum(case when m.incoming>10000 then m.incoming else 0 end) large_buckets
from private.origin_meter_5a m left join agents a on left(encode(sha256(convert_to('meter-20261222:'||a.id::text,'UTF8')),'hex'),20)=m.station left join scopes s on s.agent_id=a.id where m.route in (7,8) and m.bucket>='2026-12-22 20:10Z' and m.bucket<'2026-12-22 20:40Z' group by 1,2,3 order by 6 desc;
select sum(frame_count) frames, count(*) filter(where cleanup_after<now()) overdue,
 count(acknowledged_at) ack from public.event_direct_upload_grants group by agent_id;
```

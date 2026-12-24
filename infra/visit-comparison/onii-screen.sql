WITH params AS (
 SELECT '__ORG__'::uuid org, '__SITE__'::uuid site, '__MODULE__'::uuid module,
        '__BRANCH__'::text branch, '__TERMINAL__'::text terminal,
        '__GERAL__'::uuid geral, '__GERAL_AGENT__'::uuid ga, '__GERAL_PROFILE__'::uuid gp,
        '__CAIXA__'::uuid caixa, '__CAIXA_AGENT__'::uuid ca, '__CAIXA_PROFILE__'::uuid cp,
        '__ACTIVATED_AT__'::timestamptz activated, '__LOCAL_DATE__'::date AS civil_day,
        nullif('__CAIXA_FROM__','')::timestamptz grant_start,
        nullif('__CAIXA_UNTIL__','')::timestamptz grant_end
),
-- Trusted internal values only. Leave grant boundaries empty unless independently
-- verified for this checkout. No fiscal decisions, individual links or sales IDs.
scope AS MATERIALIZED (
 SELECT p.*, t.zone_id, m.activated_at, m.sales_visible_from,
        (m.config->'oniiVisitReview' @> '{"version":1,"enabled":true}') AS channels_enabled,
        p.civil_day::timestamp AT TIME ZONE 'America/Sao_Paulo' AS day_start,
        (p.civil_day+1)::timestamp AT TIME ZONE 'America/Sao_Paulo' AS day_end
 FROM params p
 JOIN public.agent_pdv_modules m ON m.id=p.module AND m.organization_id=p.org AND m.site_id=p.site
     AND m.agent_id=p.ca AND m.provider='onii' AND m.branch_code=p.branch
     AND m.enabled AND NOT m.paused AND m.activated_at IS NOT NULL AND m.config->>'kind'='onii_daily_file_v1'
 JOIN public.agent_pdv_terminals t ON t.module_id=m.id AND t.terminal_id=p.terminal AND t.camera_id=p.caixa
 JOIN public.camera_zones z ON z.organization_id=p.org AND z.id=t.zone_id AND z.camera_profile_id=p.cp AND z.zone_type='service'
 WHERE p.caixa<>p.geral AND (SELECT count(*) FROM public.agent_pdv_terminals t2 WHERE t2.module_id=p.module)=1
   AND NOT EXISTS (
     SELECT FROM (VALUES (p.geral,p.ga,p.gp),(p.caixa,p.ca,p.cp)) AS v(cam,agent,profile)
     WHERE NOT EXISTS (
        SELECT FROM public.cameras c
        JOIN public.camera_profiles cp ON cp.camera_id=c.id AND cp.organization_id=p.org AND cp.id=v.profile AND cp.is_active
        JOIN public.agent_cameras ac ON ac.camera_id=c.id AND ac.agent_id=v.agent AND ac.enabled
        JOIN public.agents ag ON ag.id=ac.agent_id AND ag.organization_id=p.org AND ag.site_id=p.site AND ag.status<>'disabled'
        WHERE c.id=v.cam AND c.organization_id=p.org AND c.site_id=p.site AND c.pairing_status='paired'
     )
   )
),
bounds AS (
 SELECT s.*,greatest(s.activated,s.day_start,s.activated_at,s.sales_visible_from) AS lo,least(now(),s.day_end) AS hi
 FROM scope s
),
-- Group connected overlapping intervals exactly once. Touching endpoints
-- never overlap. An episode is neither a visit nor an identified customer.
spans AS (
 SELECT i.id, i.camera_id=b.geral AS wide, greatest(i.started_at,b.lo) a, least(i.ended_at,b.hi) z,
        (i.started_at<b.lo OR i.ended_at>b.hi) AS cut,
        (i.status='completed' AND i.source_agent_id=CASE WHEN i.camera_id=b.geral THEN b.ga ELSE b.ca END
         AND EXISTS (SELECT FROM public.events e WHERE e.analysis_job_id=i.analysis_job_id
           AND e.organization_id=b.org AND e.site_id=b.site AND e.camera_id=i.camera_id
           AND e.profile_id=CASE WHEN i.camera_id=b.geral THEN b.gp ELSE b.cp END AND e.deleted_at IS NULL)
         AND (i.camera_id=b.caixa OR (i.ordinary_result#>'{metrics,coverage,gaps}')='[]'::jsonb)) IS TRUE AS valid
 FROM bounds b JOIN public.event_ingestions i ON i.organization_id=b.org AND i.camera_id IN (b.geral,b.caixa)
    AND i.started_at<b.hi AND i.ended_at>b.lo AND i.ended_at>i.started_at
 WHERE b.hi>b.lo
),
sweep AS (
 SELECT s.*,max(z) OVER(ORDER BY a,z,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end FROM spans s
),
episodes AS MATERIALIZED (
 SELECT s.*,sum((prev_end IS NULL OR prev_end<=a)::int) OVER(ORDER BY a,z,id) AS k FROM sweep s
),
groups AS (
 SELECT k,min(a) a,max(z) z,count(*) FILTER(WHERE wide) ng,count(*) FILTER(WHERE NOT wide) nc,
        bool_or(cut) cut,bool_and(valid) valid
 FROM episodes GROUP BY k
),
report AS MATERIALIZED (
 SELECT f.sale_id sid,f.fact,(f.fact->>'sourceTransactionAt')::timestamptz stamp,f.fact->>'status' st,
        CASE WHEN b.channels_enabled THEN to_jsonb(f)->>'review_channel' END AS channel
 FROM bounds b JOIN public.onii_daily_facts f ON f.module_id=b.module AND f.local_date=b.civil_day
 WHERE b.day_end<=now()
),
-- Aggregate once per transaction. Multiplicity is explicit in the canonical
-- snapshot. Fractions remain commercial quantities, never physical counts.
attempts AS (
 SELECT f.sid,f.st,f.stamp,f.channel,
        CASE WHEN f.st='Sucesso' AND f.sid=f.fact->>'sourceSaleId'
             AND f.stamp>=greatest(b.activated_at,b.sales_visible_from)
             AND r.sale_id IS NOT NULL AND r.receipt->>'source'='onii'
             AND r.receipt->>'branchCode'=b.branch AND r.receipt->>'terminalId'=b.terminal
             AND r.receipt->>'saleId'=f.sid AND r.receipt->>'hasPaymentRecord'='true' AND r.receipt->>'isReversed'='false'
             AND r.receipt->>'registeredUnits' ~ '^[0-9]{1,15}[.][0-9]{3}$'
             AND v.ok AND v.milli::text=f.fact->>'paidQuantityMilli' AND v.milli::text=f.fact->>'attemptedQuantityMilli'
          THEN CASE WHEN (r.receipt->>'registeredUnits')::numeric*1000=v.milli THEN v.milli END END paid_milli,
        v.lines, v.nsku, v.frac
 FROM report f CROSS JOIN bounds b
 LEFT JOIN public.agent_pdv_receipts r ON r.module_id=b.module AND r.sale_id=f.sid AND r.terminal_id=b.terminal AND r.sale_received_at=f.stamp
 LEFT JOIN LATERAL (
   SELECT bool_and(q IS NOT NULL AND n IS NOT NULL AND nullif(sku,'') IS NOT NULL) ok,
          sum(q*n) milli, sum(n) lines,count(DISTINCT sku) nsku,bool_or(q%1000<>0) frac
   FROM (
     SELECT it->>'sku' sku,
       CASE WHEN it->>'quantityMilli' ~ '^[1-9][0-9]{0,13}$' THEN (it->>'quantityMilli')::numeric END q,
       CASE WHEN it->>'occurrences' ~ '^[1-9][0-9]{0,4}$' THEN (it->>'occurrences')::numeric END n
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.fact->'items')='array' THEN f.fact->'items' ELSE '[]'::jsonb END) it
   ) l
 ) v ON true
 WHERE f.stamp>=b.lo AND f.stamp<b.hi
),
-- A timestamp must be inside an actual wide-camera interval. A long
-- checkout cannot bridge a gap in wide coverage or duplicate an attempt.
-- Build disjoint [start,end) slices from source changes, never receipt times.
-- Two simultaneous events on one camera still yield a single slice. Keep
-- boundaries when events touch, even if the number of active angles is stable.
edges AS (
 SELECT e.k,v.at_time,sum(v.delta) FILTER(WHERE e.wide) dg,
        sum(v.delta) FILTER(WHERE NOT e.wide) dc
 FROM episodes e CROSS JOIN LATERAL (VALUES(e.a,1),(e.z,-1)) v(at_time,delta)
 GROUP BY e.k,v.at_time
),
slices AS (
 SELECT k,at_time a,lead(at_time) OVER w z,coalesce(sum(dg) OVER w,0)>0 in_wide,
        coalesce(sum(dc) OVER w,0)>0 in_checkout
 FROM edges WINDOW w AS (PARTITION BY k ORDER BY at_time)
),
matched AS MATERIALIZED (
 SELECT e.k,e.a,e.z,e.in_wide,e.in_checkout,a.sid
 FROM slices e JOIN attempts a ON a.stamp>=e.a AND a.stamp<e.z
 WHERE e.in_wide OR e.in_checkout
),
-- Compact, review-only subintervals containing report records. Never use
-- the split to promote an ambiguous parent to a one-to-one match.
parts AS (
 SELECT m.k,m.a,m.z,m.in_wide,m.in_checkout,count(*) records,
        count(*) FILTER(WHERE t.st='Sucesso') paid,
        count(*) FILTER(WHERE t.st='Cancelada') cancelled,
        count(*) FILTER(WHERE t.st='Recusada') refused,
        count(*) FILTER(WHERE t.st='expired') expired,
        count(*) FILTER(WHERE t.st='Pendente') pending,
        count(*) FILTER(WHERE t.st IS NULL OR t.st NOT IN ('Sucesso','Cancelada','Recusada','expired','Pendente')) unknown,
        count(*) FILTER(WHERE t.channel IN ('tef','ecommerce')) known,
        count(*) FILTER(WHERE t.channel='tef') tef,
        count(*) FILTER(WHERE t.channel='ecommerce') ecommerce,
        count(t.paid_milli) verified,
        count(t.paid_milli) FILTER(WHERE t.channel='tef') paid_tef,
        count(t.paid_milli) FILTER(WHERE t.channel='ecommerce') paid_ecommerce,
        CASE WHEN count(t.paid_milli)=count(*) FILTER(WHERE t.st='Sucesso')
          THEN (sum(t.paid_milli)/1000)::numeric(24,3) END units
 FROM matched m JOIN attempts t USING(sid)
 GROUP BY m.k,m.a,m.z,m.in_wide,m.in_checkout
),
detail AS (
 SELECT k,jsonb_agg(jsonb_build_object(
   'inicio',to_char(a AT TIME ZONE 'America/Sao_Paulo','HH24:MI:SS.US'),
   'fim_exclusivo',to_char(z AT TIME ZONE 'America/Sao_Paulo','HH24:MI:SS.US'),
   'geral',in_wide,'caixa',in_checkout,'registros',records,'sucessos',paid,
   'canceladas',cancelled,'recusadas',refused,'expiradas',expired,
   'pendentes',pending,'outras',unknown,'qtd_comercial',units::text,
   'tef',case when known>0 then tef end,'ecommerce',case when known>0 then ecommerce end,
   'sem_formato',records-known,'recibos_verificados',verified,
   'recibos_tef',case when paid_tef+paid_ecommerce>0 then paid_tef end,
   'recibos_ecommerce',case when paid_tef+paid_ecommerce>0 then paid_ecommerce end,
   'recibos_sem_formato',verified-paid_tef-paid_ecommerce
 ) ORDER BY a) AS breakdown
 FROM parts GROUP BY k
),
-- Totals on a clock interval, not a matching or a customer count. Preserve
-- checkout-only timestamps even between two disjoint wide events. A missing
-- report or absent match never creates a zero or evidence of nonpayment.
interval_totals AS (
 SELECT m.k,count(*) interval_records,
        count(*) FILTER(WHERE NOT m.in_wide) checkout_only,
        count(*) FILTER(WHERE a.st='Sucesso') interval_paid,
        count(*) FILTER(WHERE a.st IN ('Cancelada','Recusada','expired')) interval_interrupted,
        count(*) FILTER(WHERE a.st IS NULL OR a.st NOT IN ('Sucesso','Cancelada','Recusada','expired')) interval_unknown,
        CASE WHEN count(a.paid_milli)=count(*) FILTER(WHERE a.st='Sucesso')
             THEN sum(a.paid_milli)/1000 END AS interval_units
 FROM matched m JOIN attempts a USING(sid)
 GROUP BY m.k
),
candidates AS (
 SELECT m.k,a.*,m.in_checkout, c.counter_items,c.probable_items
 FROM matched m JOIN attempts a USING(sid) CROSS JOIN bounds b
 LEFT JOIN LATERAL (
   SELECT CASE WHEN count(*)=1 THEN max(x.analysis_counter_visible_items) FILTER(WHERE x.ok AND x.analysis_counter_visible_items>=0) END counter_items,
          CASE WHEN count(*)=1 THEN max(x.analysis_probable_items) FILTER(WHERE x.ok AND x.analysis_probable_items>=0) END probable_items
   FROM (
    SELECT cl.analysis_counter_visible_items,cl.analysis_probable_items,
      (cl.part_count=1 AND cl.part_index=0 AND cl.agent_id=b.ca AND cl.zone_id=b.zone_id AND cl.analysis_zone_id=b.zone_id
       AND cl.branch_code=b.branch AND cl.terminal_id=b.terminal AND cl.status='ready' AND cl.analysis_state='analyzed'
       AND cl.visual_submitted AND cl.analysis_count_limited IS FALSE AND cl.analysis_uncertain_tracks=0 AND cl.error_code IS NULL
       AND cl.requested_start_at>=greatest(b.lo,b.grant_start) AND cl.requested_end_at<=least(b.hi,b.grant_end)
       AND cl.requested_start_at=a.stamp-interval '130 seconds' AND cl.requested_end_at=a.stamp+interval '10 seconds'
       AND cl.expires_at>now() AND NOT EXISTS(
         SELECT FROM report other WHERE other.sid<>a.sid
           AND other.stamp>=cl.requested_start_at AND other.stamp<cl.requested_end_at)
       AND abs(cl.actual_duration_seconds-extract(epoch FROM cl.requested_end_at-cl.requested_start_at))<=1
       AND b.grant_start IS NOT NULL AND b.grant_end IS NOT NULL) ok
    FROM public.pdv_sale_clips cl
    WHERE cl.organization_id=b.org AND cl.local_module_id=b.module AND cl.camera_id=b.caixa AND cl.sale_id=a.sid
      AND a.paid_milli IS NOT NULL AND m.in_checkout AND b.grant_start IS NOT NULL AND b.grant_end IS NOT NULL
   ) x
 ) c ON true
 WHERE m.in_wide
),
summary AS (
 SELECT k,count(*) n,bool_and(in_checkout) joined_checkout,count(*) FILTER(WHERE st='Sucesso') successes,
        count(paid_milli) verified,count(*) FILTER(WHERE st='Cancelada') cancelled,
        count(*) FILTER(WHERE st IN ('Recusada','expired')) refused,
        count(*) FILTER(WHERE st NOT IN ('Sucesso','Cancelada','Recusada','expired') OR st IS NULL) pending,
        sum(paid_milli)/1000 AS units,sum(lines) FILTER(WHERE paid_milli IS NOT NULL) lines,
        bool_or(frac) FILTER(WHERE paid_milli IS NOT NULL) fractional,
        max(nsku) FILTER(WHERE paid_milli IS NOT NULL) basket_skus,
        max(counter_items) visible,max(probable_items) estimated
 FROM candidates GROUP BY k
),
header AS (
 SELECT CASE WHEN b.module IS NULL THEN 'escopo_invalido'
        WHEN b.hi<=b.lo THEN 'fora_da_janela'
        WHEN b.day_end>now() THEN 'aguardando_fim_do_dia'
        WHEN NOT EXISTS(SELECT FROM report) THEN 'aguardando_arquivo'
        WHEN EXISTS(SELECT FROM report WHERE stamp IS NULL OR stamp<b.day_start OR stamp>=b.day_end) THEN 'arquivo_invalido'
        ELSE 'arquivo_presente_cobertura_nao_comprovada' END AS report_status,
        b.day_start<b.lo OR b.hi<b.day_end AS partial_day,
        b.grant_start IS NOT NULL AND b.grant_end>b.grant_start AS checkout_grant
 FROM params p LEFT JOIN bounds b ON true
),
results AS (
 SELECT h.*,g.*,s.n,s.joined_checkout,s.successes,s.verified,s.cancelled,s.refused,s.pending,s.units,s.lines,s.fractional,s.basket_skus,s.visible,s.estimated,
       d.breakdown,it.interval_records,it.checkout_only,it.interval_paid,it.interval_interrupted,it.interval_unknown,it.interval_units,
       (h.report_status='arquivo_presente_cobertura_nao_comprovada' AND g.valid AND NOT g.cut) display_context,
       (h.report_status='arquivo_presente_cobertura_nao_comprovada' AND g.valid AND NOT g.cut AND g.ng=1 AND g.nc<=1) eligible
 FROM header h LEFT JOIN groups g ON true LEFT JOIN summary s ON s.k=g.k LEFT JOIN interval_totals it ON it.k=g.k LEFT JOIN detail d ON d.k=g.k
)
SELECT report_status AS relatorio,partial_day AS dia_parcial,checkout_grant AS vigencia_caixa_informada,
       to_char(a AT TIME ZONE 'America/Sao_Paulo','HH24:MI:SS.MS') inicio_brt,
       to_char(z AT TIME ZONE 'America/Sao_Paulo','HH24:MI:SS.MS') fim_exclusivo_brt,ng AS eventos_geral,nc AS eventos_caixa,
       CASE WHEN k IS NULL THEN 'sem_intervalo_elegivel' WHEN cut THEN 'corte_parcial' WHEN NOT valid THEN 'fonte_incompleta'
            WHEN ng=0 THEN 'apenas_caixa' WHEN ng>1 OR nc>1 THEN 'sobreposicao_ambigua'
            WHEN NOT eligible THEN 'aguardar_relatorio'
            WHEN n IS NULL THEN 'sem_coincidencia_inconclusivo'
            WHEN n>1 THEN 'varias_transacoes' WHEN verified<>successes THEN 'recibo_nao_verificado'
            WHEN pending>0 THEN 'situacao_indefinida'
            WHEN successes=0 THEN 'tentativa_interrompida'
            WHEN nc=0 OR NOT joined_checkout THEN 'coincidencia_so_geral'
            ELSE 'coincidencia_de_horario' END AS triagem,
       CASE WHEN display_context THEN interval_records END AS registros_no_horario,
       CASE WHEN display_context THEN checkout_only END AS registros_fora_dos_trechos_geral,
       CASE WHEN display_context THEN interval_paid END AS sucessos_no_horario,
       CASE WHEN display_context THEN interval_interrupted END AS tentativas_interrompidas_no_horario,
       CASE WHEN display_context THEN interval_unknown END AS indefinidas_no_horario,
       CASE WHEN display_context THEN interval_units::numeric(24,3) END AS qtd_comercial_no_horario_sem_atribuicao,
       CASE WHEN display_context THEN breakdown END AS trechos_com_registros,
       CASE WHEN eligible THEN n END AS transacoes_candidatas,
       CASE WHEN eligible THEN successes END AS sucessos,
       CASE WHEN eligible THEN verified END AS recibos_verificados,
       CASE WHEN eligible THEN cancelled END AS canceladas,
       CASE WHEN eligible THEN refused END AS recusadas_ou_expiradas,
       CASE WHEN eligible THEN pending END AS pendentes_ou_desconhecidas,
       CASE WHEN eligible AND n=1 AND verified=1 THEN units::numeric(24,3) END AS quantidade_comercial,
       CASE WHEN eligible AND n=1 AND verified=1 THEN lines END AS linhas_com_repeticoes,
       CASE WHEN eligible AND n=1 AND verified=1 THEN basket_skus END AS codigos_distintos,
       CASE WHEN eligible AND n=1 AND verified=1 THEN fractional END AS ha_fracao,
       CASE WHEN eligible AND n=1 AND verified=1 THEN visible END AS bancada_visiveis,
       CASE WHEN eligible AND n=1 AND verified=1 THEN estimated END AS bancada_estimativa,
       'nao_verificada' AS mercadoria_na_saida
FROM results ORDER BY a,z

-- Ajuste exclusivo de textos comerciais; preservar os códigos dos planos e qualquer valor financeiro.
update public.camera_plan_catalog
   set display_name = case code
     when 'basic' then 'Econômico'
     when 'standard' then 'Equilibrado'
     when 'intensive' then 'Detalhado'
     else display_name end,
       updated_at = now()
 where code in ('basic','standard','intensive')
   and display_name is distinct from case code
     when 'basic' then 'Econômico'
     when 'standard' then 'Equilibrado'
     when 'intensive' then 'Detalhado' end;

update public.vip_plan_catalog
   set short_description = format(
      'Projeto VIP com %s câmeras no modo Detalhado incluídas.', included_cameras
   ), updated_at = now()
 where code in ('vip10','vip50','vip150')
   and short_description like '%Intensive%';

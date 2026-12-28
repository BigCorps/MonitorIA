-- Remove ambiguous all-letter hex conversions that corrupt ordinary Portuguese.
-- Preserve installed function settings/ACLs and legacy digit-bearing escapes.
do $patch$
declare
 definition text:=pg_get_functiondef('public.normalize_monitoria_generated_text(text)'::regprocedure);
 rule text;
begin
 foreach rule in array array[
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])ea([[:alpha:]À-ÖØ-öø-ÿ])', '\1ê\2', 'gi');$rule$,
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])ed([[:alpha:]À-ÖØ-öø-ÿ])', '\1í\2', 'gi');$rule$,
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])fa([[:alpha:]À-ÖØ-öø-ÿ])', '\1ú\2', 'gi');$rule$,
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])fc([[:alpha:]À-ÖØ-öø-ÿ])', '\1ü\2', 'gi');$rule$,
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])ca([[:alpha:]À-ÖØ-öø-ÿ])', '\1Ê\2', 'gi');$rule$,
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])cd([[:alpha:]À-ÖØ-öø-ÿ])', '\1Í\2', 'gi');$rule$,
$rule$  v_value := regexp_replace(v_value, '([[:alpha:]À-ÖØ-öø-ÿ])da([[:alpha:]À-ÖØ-öø-ÿ])', '\1Ú\2', 'gi');$rule$
 ] loop
  if (length(definition)-length(replace(definition,rule,'')))/length(rule)<>1 then
   raise exception 'ambiguous_text_rule_patch_mismatch';
  end if;
  definition:=replace(definition,rule,'');
 end loop;
 execute definition;
 if public.normalize_monitoria_generated_text('Pessoa se junta à atividade na bancada ao fundo; volumes manuseados no intermediário.')
   <> 'Pessoa se junta à atividade na bancada ao fundo; volumes manuseados no intermediário.' then
  raise exception 'normal_portuguese_text_corrupted';
 end if;
 if public.normalize_monitoria_generated_text('balce3o e interae7e3o')<>'balcão e interação' then
  raise exception 'legacy_numeric_hex_repair_regressed';
 end if;
end;
$patch$;

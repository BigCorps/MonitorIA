-- Authorized and applied production correction. Do not replay or reset any existing dispatch.
-- Final authorization may outlive the caller's HTTP wait while its original
-- posted request and financial hold are still valid. All other checks remain.
do $patch$
declare definition text:=pg_get_functiondef('public.aviso_gateway_authorize(uuid,uuid,text)'::regprocedure);
 target text:=$target$if not found or d.status<>'sending' or d.channel='push' then return false; end if;$target$;
begin
 if (length(definition)-length(replace(definition,target,'')))/length(target)<>1 then
  raise exception 'late_gateway_authorization_patch_mismatch';
 end if;
 execute replace(definition,target,$replacement$if not found or not (d.status='sending' or (d.status='manual_review' and d.reason_code is not distinct from 'ack_unknown')) or d.channel='push' then return false; end if;$replacement$);
end;
$patch$;

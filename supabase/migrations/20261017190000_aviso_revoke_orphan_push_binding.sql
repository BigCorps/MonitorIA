-- User-authorized repair of the specifically audited orphan only.
-- Preserve any device-backed binding, all other rows and all SQL functions.
UPDATE public.aviso_push_bindings b SET revoked_at = now()
WHERE b.id = '50cdbec3-438a-4db7-81f4-1f776be7add0'
  AND b.origin = 'https://vip.monitoria.cam' AND b.revoked_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM private.aviso_push_devices d
                  WHERE d.origin = b.origin AND d.device_id = b.device_id);

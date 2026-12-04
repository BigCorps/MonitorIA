"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";

const uuid = z.string().uuid();
const positiveInt = (max: number) => z.coerce.number().int().min(1).max(max);
const instant = z.string().datetime({ offset: true });
const capacity = z.object({
  organization: uuid,
  revision: z.union([uuid, z.literal("")]),
  agentId: z.union([uuid, z.literal("")]),
  mode: z.enum(["homologation", "contract"]),
  state: z.enum(["draft", "active", "paused", "ended"]),
  cameraLimit: positiveInt(64),
  groupCameraLimit: positiveInt(64),
  groupLimit: positiveInt(3),
  healthGraceSeconds: z.coerce.number().int().min(30).max(1800),
  durationMinutes: positiveInt(10080),
  budgetUsd: z.string().regex(/^\d{1,6}(\.\d{1,8})?$/).refine((value) => Number(value) > 0),
  windowStart: instant,
  windowEnd: instant,
}).refine((value) => value.groupCameraLimit <= value.cameraLimit && Date.parse(value.windowEnd) > Date.parse(value.windowStart));

export async function saveVipMosaicCapacity(_previous: string, form: FormData): Promise<string> {
  await requireInternalOperator();
  if (process.env.MONITORIA_VIP_MOSAIC_ADMIN_ENABLED !== "true") return "O controle está indisponível.";
  const parsed = capacity.safeParse(Object.fromEntries(form.entries()));
  if (!parsed.success) return "Confira os limites e as datas.";
  const { organization, revision, agentId, ...settings } = parsed.data;
  const { data, error } = await createAdminClient().rpc("save_vip_mosaic_managed_policy", {
    p_org: organization,
    p_expected: revision || null,
    p_settings: { ...settings, agentId: agentId || null },
  });
  if (error || !data) return "A configuração não foi salva. Confira a instalação ou recarregue a página se outra pessoa já tiver feito uma alteração.";
  revalidatePath("/dashboard/admin/vip-mosaic");
  return "Autorização atualizada.";
}

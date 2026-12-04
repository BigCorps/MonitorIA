import { z } from "zod";

export const AVISO_KINDS = [
  { code: "restricted_access", label: "Acesso a área restrita", source: "intelligent" },
  { code: "camera_low_quality", label: "Imagem com baixa qualidade", source: "intelligent" },
  { code: "process_incomplete", label: "Processo interrompido", source: "intelligent" },
  { code: "session_long", label: "Permanência prolongada", source: "intelligent" },
  { code: "object_removed", label: "Objeto retirado", source: "intelligent" },
  { code: "opening_late", label: "Abertura fora do horário", source: "intelligent" },
  { code: "establishment_opened", label: "Loja abriu", source: "intelligent" },
  { code: "establishment_closed", label: "Loja fechou", source: "intelligent" },
  { code: "probable_child", label: "Provável criança identificada", source: "intelligent" },
  { code: "queue_excessive", label: "Fila acima do esperado", source: "intelligent" },
  { code: "pdv_item_difference", label: "Possível diferença entre produtos observados e registrados no caixa", source: "intelligent" },
  { code: "camera_offline", label: "Câmera desconectada", source: "operational" },
  { code: "vip_mosaic_recovered", label: "O monitoramento do Mosaico foi retomado", source: "operational" },
  { code: "agent_offline", label: "Computador desconectado", source: "operational" },
  { code: "storage_pressure", label: "Espaço de armazenamento reduzido", source: "operational" },
  { code: "clip_failing", label: "Gravação indisponível", source: "operational" },
  { code: "analysis_failing", label: "Análise não concluída", source: "operational" },
] as const;
const codes = AVISO_KINDS.map(x => x.code) as [typeof AVISO_KINDS[number]["code"], ...typeof AVISO_KINDS[number]["code"][]];
export const AvisoRuleInput = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(3).max(100),
  alertCode: z.enum(codes),
  cameraId: z.union([z.string().uuid(), z.literal("all")]),
  channel: z.enum(["push", "sms", "whatsapp"]),
  cooldownMinutes: z.coerce.number().int().min(0).max(1440),
  dailyLimit: z.coerce.number().int().min(0).max(1000000),
  monthlyCreditLimit: z.coerce.number().int().min(0).max(10000),
}).superRefine((v,ctx) => {
  if (v.alertCode === "probable_child" && v.channel === "sms")
    ctx.addIssue({code:"custom",path:["channel"],message:"Este aviso está disponível por Push ou WhatsApp."});
  if (v.alertCode === "vip_mosaic_recovered" && (v.channel !== "push" || v.cameraId !== "all"))
    ctx.addIssue({code:"custom",path:["channel"],message:"O aviso de retomada do Mosaico usa notificações nos aparelhos e cobre a instalação."});
  if (v.channel === "push" && v.monthlyCreditLimit !== 0)
    ctx.addIssue({code:"custom",path:["monthlyCreditLimit"],message:"Push é gratuito e não usa créditos."});
});
export type AvisoRuleValues = z.infer<typeof AvisoRuleInput>;
export function getAvisoKind(code: string) { return AVISO_KINDS.find(x => x.code === code) ?? null; }
export function channelLabel(channel: string) { return channel === "push" ? "Neste aparelho · grátis" : channel === "sms" ? "SMS · 1 crédito" : "WhatsApp · 1 crédito"; }

/** Future deterministic matching. Never sends or debits; requires one organization and explicit camera scope. */
export function avisoMatches(rule: {
  organizationId:string; sourceKind:"intelligent"|"operational"; alertCode:string; cameraId:string|null; cameraScope?:"all"|"camera";
}, item: { organizationId:string; sourceKind:"intelligent"|"operational"; alertCode:string; cameraId:string|null }) {
  if(rule.cameraScope==="camera" && !rule.cameraId)return false;
  return rule.organizationId === item.organizationId &&
    rule.sourceKind === item.sourceKind && rule.alertCode === item.alertCode &&
    (!rule.cameraId || rule.cameraId === item.cameraId);
}

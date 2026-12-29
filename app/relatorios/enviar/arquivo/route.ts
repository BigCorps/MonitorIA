import { consumeRateLimit } from "@/src/lib/rate-limit";
import { readDiagnosticMultipart } from "@/src/pdv/diagnostic-multipart";
import { listReportTargets } from "@/src/pdv/delegated-report-targets";
import { prepareOniiDailyImport } from "@/src/pdv/onii-visit-file";
import { oniiDailyVariations } from "@/src/pdv/onii-daily-snapshot";
import { reply, sameOrigin, uploadSession } from "../session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return reply({ message: "Origem inválida." }, 403);
  try {
    const session = await uploadSession();
    if (!session) return reply({ message: "Acesso encerrado. Atualize a página e use um novo código." }, 401);
    const { admin, actor, hash } = session;
    const limit = await consumeRateLimit({
      scope: "pdv-report-file", subject: actor, limit: 12, windowSeconds: 60,
    });
    if (!limit.allowed) return reply({ message: "Aguarde um minuto antes do próximo envio." }, 429);
    const parsed = await readDiagnosticMultipart(request);
    if (!parsed.ok) return reply({ message: parsed.message }, parsed.status);
    const form = parsed.form;
    const id = form.get("module"), file = form.get("file");
    if (Array.from(form.keys()).length !== 2 || typeof id !== "string" || !(file instanceof File)) {
      return reply({ message: "Selecione uma unidade e um único relatório." }, 400);
    }
    const target = (await listReportTargets(admin)).find(t => t.id === id);
    if (!target) return reply({ message: "Unidade indisponível. Atualize a lista antes de enviar." }, 409);
    const { organizationId, branchCode, terminalId, exportStore, headers, review, revision } = target;
    let prepared;
    try {
      prepared = prepareOniiDailyImport(new Uint8Array(await file.arrayBuffer()), file.name, {
        moduleId: id, organizationId, branchCode, terminalId, exportStore, headers,
      }, review);
    } catch (error) {
      const message = error instanceof Error && error.message === "onii_unbound_store"
        ? "A loja no arquivo não corresponde à unidade escolhida."
        : "Confira se é o relatório de transações com itens de um único dia, no formato Onii.";
      return reply({ message: message + " Nenhuma venda foi importada." }, 422);
    }
    const { rows, snapshot } = prepared;
    const result = await admin.rpc("import_onii_daily_sales_scoped", {
      p_org: organizationId, p_module: id, p_user: actor, p_date: snapshot.localDate,
      p_rows: rows, p_upload_hash: hash, p_store: exportStore, p_revision: revision,
    });
    if (result.error || !result.data) {
      return reply({ message: "Importação não confirmada. Confira se o dia já terminou, o arquivo está completo e o acesso segue ativo. Se persistir, avise o administrador." }, 409);
    }
    const { published, existing, unpaid, outsideScope } = result.data;
    const variations = oniiDailyVariations(snapshot);
    if (variations.layoutChanged || variations.unrecognizedStatuses || variations.unrecognizedPaymentMethods) {
      console.warn("onii_daily_import_variations", { date: snapshot.localDate, ...variations });
    }
    return reply({ date: snapshot.localDate, published, existing, unpaid, outsideScope });
  } catch {
    return reply({ message: "Não foi possível confirmar o envio. Tente novamente com o mesmo arquivo." }, 503);
  }
}

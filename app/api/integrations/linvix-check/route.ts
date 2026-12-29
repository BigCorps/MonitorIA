import { NextResponse } from "next/server";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { readDiagnosticMultipart } from "@/src/pdv/diagnostic-multipart";
import { MAX_CSV_BYTES } from "@/src/pdv/csv-sales-diagnostic";
import { parseLinvixDaily } from "@/src/pdv/linvix-daily";
import { matchesBusinessDay, salesSetupAccess } from "@/src/pdv/sales-setup-access";

export const runtime = "nodejs";
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const denied = () => reply({ message: "Confira sua permissão e a unidade selecionada." }, 403);

export async function POST(request: Request) {
  try {
    // Next can normalize the hostname in request.url behind a proxy. Compare
    // against the request Host, never an origin supplied in the form.
    const host = request.headers.get("host");
    const fetchSite = request.headers.get("sec-fetch-site");
    if (
      process.env.MONITORIA_LINVIX_DIAGNOSTIC !== "true" ||
      !host ||
      (fetchSite && fetchSite !== "same-origin") ||
      request.headers.get("origin") !== new URL(request.url).protocol + "//" + host
    )
      return denied();
    const scope = await salesSetupAccess();
    if (!scope) return denied();
    const rate = await consumeRateLimit({
      scope: "linvix-check",
      subject: scope.userId,
      limit: 8,
      windowSeconds: 60,
    });
    if (!rate.allowed) return reply({ message: "Aguarde um minuto e tente novamente." }, 429);
    const result = await readDiagnosticMultipart(request);
    if (!result.ok) return reply({ message: result.message }, result.status);
    const f = result.form,
      day = f.get("day"),
      file = f.get("file");
    const site = scope.sites.find((s) => s.id === f.get("siteId"));
    if (!site) return denied();
    if (
      [...f.keys()].some((k) => !["file", "day", "siteId"].includes(k) || f.getAll(k).length !== 1) ||
      !(file instanceof File) ||
      !/\.xlsx$/i.test(file.name) ||
      file.size > MAX_CSV_BYTES ||
      typeof day !== "string" ||
      !matchesBusinessDay(day, site.timezone)
    )
      return reply(
        { message: "Envie o Excel 1004 de um dia encerrado no horário de Brasília, até 750 KB." },
        400,
      );
    try {
      const x = parseLinvixDaily(Buffer.from(await file.arrayBuffer()), day);
      return reply({
        day: x.localDate,
        saleCount: x.sales.length,
        lineCount: x.lines,
        unitCount: x.unitsMilli / 1000,
        totalCents: x.totalCents,
      });
    } catch {
      return reply(
        {
          message:
            "Confira a data, os pagamentos e os totais do arquivo original 1004. Descontos, devoluções ou pagamentos mistos precisam de revisão.",
        },
        422,
      );
    }
  } catch {
    return reply({ message: "A conferência está indisponível. Tente novamente mais tarde." }, 503);
  }
}

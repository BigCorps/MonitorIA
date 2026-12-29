import { randomUUID } from "node:crypto";
import {
  createTouchPayClient,
  parseTouchPayBearer,
  TouchPayError,
  type TouchPayPoint,
} from "../pdv/touchpay-client";
import type { TouchPayPointView, TouchPayResult } from "./contract";
import { touchPayVault, type Preview } from "./vault";
import type { touchPayStore } from "./store";

const changed = "O vínculo mudou ou o caixa já está em uso. Atualize a página e confira novamente.";
const invalid = "Confira a unidade, o caixa e a chave da TouchPay.";
const fail = (message: string): TouchPayResult => ({ status: "error", message });
const pointView = (p: TouchPayPoint): TouchPayPointView => ({
  id: p.id,
  localName: p.localName || p.localCustomerName || "",
  machineBoxId: p.machineBoxId,
});

function explain(error: unknown) {
  if (error instanceof TouchPayError) {
    switch (error.code) {
      case "unauthorized":
      case "credentials":
        return "A chave não foi aceita. Verifique se está válida e tem acesso de leitura.";
      case "rate_limited":
      case "timeout":
      case "unavailable":
        return "A TouchPay está indisponível ou limitou as consultas. Tente mais tarde.";
      case "point":
        return "Não foi possível identificar o ponto de venda com segurança.";
      case "date":
        return "Escolha um dia encerrado no horário de Brasília.";
      case "pagination":
      case "limit":
        return "A consulta não retornou todas as páginas. A conferência ficou pendente.";
      case "amount":
      case "duplicate":
      case "totals":
      case "transaction":
      case "response":
        return "Os dados de vendas estão incompletos, repetidos ou divergentes. A conferência ficou pendente.";
    }
  }
  return "Não foi possível confirmar a operação. Atualize a página antes de tentar de novo.";
}

type Scope = { userId: string; organizationId: string; siteId: string };

// Called after session, MFA, site ownership, local-day and rate checks.
// The only output is a display DTO. Neither transaction rows nor tokens belong in the dashboard.
export async function runTouchPaySetup(
  form: FormData,
  scope: Scope,
  store: ReturnType<typeof touchPayStore>,
  request: typeof fetch = fetch,
): Promise<TouchPayResult> {
  try {
    const intent = form.get("intent");
    const location = { organizationId: scope.organizationId, siteId: scope.siteId };
    if (
      form.get("siteId") !== scope.siteId ||
      !["check", "save", "recheck", "remove"].includes(String(intent))
    )
      return fail(invalid);
    const links = await store.connections();
    const current = links.find(
      (c) =>
        c.siteId === scope.siteId &&
        c.id === form.get("connectionId") &&
        c.revision === form.get("revision"),
    );
    if (intent === "remove") {
      if (!current || form.get("confirmRemoval") !== "yes") return fail(changed);
      return (await store.remove(current))
        ? { status: "removed", message: "Chave removida da MonitorIA." }
        : fail(changed);
    }
    const vault = touchPayVault();
    let token: string | null = null;
    if (intent === "recheck") {
      if (!current || !current.point.machineBoxId) return fail(changed);
      token = vault.open(
        {
          ...location,
          id: current.id,
          pointId: current.point.id,
          machineBoxId: current.point.machineBoxId,
        },
        await store.credential(current),
      );
    } else {
      token = parseTouchPayBearer(form.get("bearer"));
    }
    if (!token) return fail(invalid);
    if (intent === "save") {
      const x = vault.verify(scope.userId, location, token, form.get("proof"));
      if (!x || form.get("confirmed") !== "yes" || x.summary.day !== form.get("day"))
        return fail("A confirmação expirou ou os dados mudaram. Refaça a conferência.");
      return (await store.record(x, vault.seal(x, token)))
        ? {
            status: "saved",
            message:
              "Chave protegida e vendas conferidas. A integração com as câmeras ainda depende de validação.",
          }
        : fail(changed);
    }
    const client = createTouchPayClient(token, request);
    const points = (await client.listPointsOfSale()).map(pointView);
    if (!points.length) return fail("Nenhum ponto de venda disponível para essa chave.");
    if (points.length > 500)
      return fail("Há pontos de venda demais para conferir com segurança. Fale com a equipe.");
    const selected = intent === "recheck" ? String(current!.point.id) : form.get("pointId");
    if (!selected && points.length > 1)
      return { status: "choose", points, message: "Escolha o ponto de venda correspondente à unidade." };
    const point = selected ? points.find((p) => String(p.id) === selected) : points[0];
    if (!point || !point.machineBoxId || !point.localName || point.localName.length > 200)
      return fail("A TouchPay precisa identificar o ponto de venda e o caixa para confirmar esta unidade.");
    const existing = links.find((c) => c.point.machineBoxId === point.machineBoxId);
    if (
      (existing && (existing.siteId !== scope.siteId || existing.point.id !== point.id)) ||
      (intent === "recheck" && (current !== existing || point.localName !== current!.point.localName))
    )
      return fail(
        "O caixa já pertence a outro vínculo ou a identificação da loja mudou. Confira o cadastro.",
      );
    const result = await client.auditDay(point.id, String(form.get("day")));
    const summary = {
      day: result.day,
      saleCount: result.sales.length,
      lineCount: result.lineCount,
      unitCount: result.unitCount,
      totalCents: result.totalCents,
    };
    if (!summary.saleCount)
      return { status: "empty", point, summary, message: "Dia sem vendas. Nenhum vínculo foi alterado." };
    const x: Preview = {
      ...location,
      id: existing?.id ?? randomUUID(),
      revision: existing?.revision ?? null,
      pointId: point.id,
      machineBoxId: point.machineBoxId,
      localName: point.localName,
      summary,
    };
    if (intent === "recheck") {
      return (await store.record(x, null))
        ? { status: "saved", message: "Vendas e total da TouchPay conferidos. Resumo atualizado." }
        : fail(changed);
    }
    return {
      status: "review",
      point,
      summary,
      replacing: !!existing,
      proof: vault.issue(scope.userId, x, token),
      message: "O valor das vendas bate com o total da TouchPay. Confira a unidade antes de salvar.",
    };
  } catch (error) {
    return fail(explain(error));
  }
}

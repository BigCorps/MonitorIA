import { NextResponse } from "next/server";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { getAuthorizedPdvBranches } from "@/src/pdv-legal/authorized-terminals";
import { decryptPdvCredentials,getOfficialPdvCredentials } from "@/src/pdv-legal/credentials";
import { requestPdvClientCredentials,readPdvSalesPage,readPdvSaleDetail } from "@/src/pdv-legal/official-api";
import { pdvWindowInstantWithOffset } from "@/src/pdv-legal/provider-time";
import {
  requestTabletCloudToken,
  readTabletCloudSalesPage,
  readTabletCloudSale,
  type TabletCloudCredentials,
} from "@/src/pdv-legal/tabletcloud-api";
import { choosePilotSalesForInspection } from "@/src/pdv-legal/pilot-sale-inspection";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const headers = { "Cache-Control": "private, no-store" };
const reply = (value: Record<string, unknown>, status = 200) =>
  NextResponse.json(value, { status, headers });

/**
 * Diagnóstico PONTUAL dos dois terminais autorizados, para o administrador
 * da organização piloto. Nunca agenda sync, nunca persiste cupons e nunca
 * produz correspondências visuais ou afirmação de relógio calibrado.
 * A API externa devolve payloads sensíveis: somente a projeção mínima é
 * devolvida a uma sessão autenticada de administrador do piloto.
 */
export async function GET() {
  try {
    const scope = await getPdvPilotAdminScope();
    if (!scope) return reply({ ok: false, error: "forbidden" }, 403);

    const env = process.env;
    const orgId = env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
    const branchId = env.PDV_LEGAL_PILOT_BRANCH_CODE;
    if (!orgId || scope.organizationId !== orgId ||
        env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true" ||
        env.PDV_LEGAL_DISCOVERY_ENABLED !== "true" ||
        env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED !== "true" ||
        env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED !== "true" ||
        env.PDV_LEGAL_API_PROVIDER !== "tabletcloud") {
      return reply({ ok: false, error: "pilot_not_authorized" }, 403);
    }

    const timeZone = env.PDV_LEGAL_VERIFIED_TIME_ZONE;
    const encryptionKey = env.PDV_LEGAL_CREDENTIALS_KEY_B64;
    const integrationUsername = env.PDV_LEGAL_INTEGRATION_USERNAME;
    const integrationPassword = env.PDV_LEGAL_INTEGRATION_PASSWORD;
    const allowed = getAuthorizedPdvBranches(
      env.PDV_LEGAL_VERIFIED_TERMINALS_JSON, orgId,
    ).find(branch => branch.code === branchId);

    if (!branchId || !timeZone || !encryptionKey ||
        !integrationUsername || !integrationPassword ||
        !allowed || allowed.terminalIds.length !== 2) {
      return reply({ ok: false, error: "pilot_configuration_incomplete" }, 503);
    }

    const db = createAdminClient();
    const { data: connection, error: connectionError } = await db
      .from("pdv_legal_connections")
      .select("status,credential_ciphertext")
      .eq("organization_id", orgId)
      .maybeSingle();

    if (connectionError || connection?.status !== "paused" ||
        !connection.credential_ciphertext) {
      return reply({ ok: false, error: "pilot_connection_unavailable" }, 503);
    }

    const credential = decryptPdvCredentials(
      orgId, connection.credential_ciphertext, encryptionKey,
    );
    const official=getOfficialPdvCredentials(credential,branchId);
    const credentials: TabletCloudCredentials = {
      code: credential.code,
      apiToken: credential.apiToken,
      integrationUsername,
      integrationPassword,
    };

    // O orçamento de leitura já é distribuído no banco. Uma vaga por HTTP,
    // inclusive OAuth. Nada é consultado se a reserva não for concedida.
    const reserve = async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const { data, error } = await db.rpc(
          "pdv_legal_try_reserve_read_slot",
          { p_organization_id: orgId },
        );
        if (error) throw new Error("pdv_read_budget_unavailable");
        if (data === true) return;
        if (attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, 1150));
        }
      }
      throw new Error("pdv_read_budget_busy");
    };

    const limitedFetch: typeof fetch = async (url, init) => {
      await reserve();
      return fetch(url, init);
    };

    // A última janela cobre compras recentes, sem backfill, cron ou write.
    // Deixamos 90 segundos de lag, pois o fornecedor pode publicar depois.
    const now = Date.now();
    const window = {
      from: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      to: new Date(now - 90 * 1000).toISOString(),
      recheck: false,
    };
    const token=official?await requestPdvClientCredentials(official,limitedFetch):
      await requestTabletCloudToken(credentials,limitedFetch);
    const page=official?await readPdvSalesPage({accessToken:token.accessToken,clientId:official.clientId},{
      ...window,from:pdvWindowInstantWithOffset(window.from,timeZone),to:pdvWindowInstantWithOffset(window.to,timeZone),
    },branchId,null,limitedFetch):
      await readTabletCloudSalesPage(token.accessToken,window,branchId,null,timeZone,limitedFetch);
    const authorizedReferences = page.references.filter(ref =>
      allowed.terminalIds.includes(ref.terminalId),
    );
    const chosen = choosePilotSalesForInspection(
      authorizedReferences, allowed.terminalIds,
    );

    const sales: Array<Record<string, unknown>> = [];
    for (const ref of chosen.selected) {
      if(official){
        const sale=await readPdvSaleDetail({accessToken:token.accessToken,clientId:official.clientId},ref,branchId,limitedFetch);
        sales.push({branchId:ref.branchId,terminalId:ref.terminalId,saleId:ref.vendaId,
          openedAtProviderLocal:sale.openedAt,receivedAtProviderLocal:sale.receivedAt,
          totalAmount:sale.totalAmount,isCancelled:sale.hasCancellation,isReversed:sale.reversed,
          hasPaymentRecord:sale.paymentRecorded});
        continue;
      }
      const sale = await readTabletCloudSale(
        token.accessToken, ref, branchId, limitedFetch,
      );
      const amount = Number(sale.valorTotal);
      sales.push({
        branchId: ref.branchId,
        terminalId: ref.terminalId,
        saleId: ref.vendaId,
        openedAtProviderLocal: sale.dtAbertura ?? null,
        receivedAtProviderLocal: sale.dtRecebimento ?? null,
        totalAmount: Number.isFinite(amount) ? amount : null,
        isCancelled: sale.isCancelado,
        isReversed: sale.isEstornado,
        hasPaymentRecord: sale.formaPgtos.length > 0,
      });
    }

    return reply({
      ok: true,
      diagnosticOnly: true,
      visualSaleMatchVerified: false,
      clockCalibrationVerified: false,
      branchId,
      provider: official?"official":"tabletcloud",
      providerTimeZoneUsedForQuery: timeZone,
      from: window.from,
      to: window.to,
      authorizedTerminals: allowed.terminalIds,
      countOnSampledPageByTerminal: chosen.counts,
      pageMayBeIncomplete: page.nextCursor !== null,
      salesSampleIncomplete: page.nextCursor !== null || chosen.skipped > 0,
      sales,
    });
  } catch {
    // Nunca retornar o payload original do fornecedor nem dados de segredos.
    return reply({ ok: false, error: "pilot_sale_probe_unavailable" }, 503);
  }
}

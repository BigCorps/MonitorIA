import { NextResponse } from "next/server";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { getAuthorizedPdvBranches } from "@/src/pdv-legal/authorized-terminals";
import { decryptPdvCredentials,getOfficialPdvCredentials } from "@/src/pdv-legal/credentials";
import { createOfficialPdvSource, officialPdvDays } from "@/src/pdv-legal/official-source";
import type { PdvOfficialSaleReference } from "@/src/pdv-legal/official-api";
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
    const provider = env.PDV_LEGAL_API_PROVIDER;
    const officialRequired = provider === "official" ||
      (orgId === "551ce365-83ed-40b4-9b28-574e0adb228f" && branchId === "37766");
    if (!orgId || scope.organizationId !== orgId ||
        env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true" ||
        env.PDV_LEGAL_DISCOVERY_ENABLED !== "true" ||
        env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED !== "true" ||
        env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED !== "true" ||
        (provider !== "tabletcloud" && provider !== "official")) {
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
    if (!official && (officialRequired || !integrationUsername || !integrationPassword))
      return reply({ ok: false, error: "pilot_configuration_incomplete" }, 503);
    const credentials: TabletCloudCredentials = {
      code: credential.code,
      apiToken: credential.apiToken,
      integrationUsername: integrationUsername ?? "",
      integrationPassword: integrationPassword ?? "",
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
    const source = official ? createOfficialPdvSource({
      organizationId:orgId,authorizedOrganizationId:scope.organizationId,branchId,terminalIds:allowed.terminalIds,
      supplierScopeVerified:true,verifiedTimeZone:timeZone,credentials:official,
      beforeRequest:async()=>{},reserveRequestSlot:reserve,
    }) : null;
    const token = source ? null : await requestTabletCloudToken(credentials, limitedFetch);
    const officialRefs: PdvOfficialSaleReference[] = [];
    let authorizedReferences, incomplete = false;
    if (source) {
      // This authenticated inspection is intentionally sampled and bounded.
      for (const day of officialPdvDays(window, timeZone)) {
        const page = await source.listDay(day, 1);
        incomplete ||= page.nextPage !== null;
        officialRefs.push(...page.references.filter(ref => ref.receivedAt &&
          ref.receivedAt >= window.from && ref.receivedAt <= window.to));
      }
      authorizedReferences = officialRefs;
    } else {
      const page = await readTabletCloudSalesPage(token!.accessToken,window,branchId,null,timeZone,limitedFetch);
      authorizedReferences = page.references.filter(ref => allowed.terminalIds.includes(ref.terminalId));
      incomplete = page.nextCursor !== null;
    }
    const chosen = choosePilotSalesForInspection(
      authorizedReferences, allowed.terminalIds,
    );

    const sales: Array<Record<string, unknown>> = [];
    for (const ref of chosen.selected) {
      if(source){
        const officialRef=officialRefs.find(row=>row.vendaId===ref.vendaId && row.terminalId===ref.terminalId);
        if(!officialRef)continue;
        const sale=await source.details(officialRef);
        sales.push({branchId:ref.branchId,terminalId:ref.terminalId,saleId:ref.vendaId,
          openedAtProviderLocal:sale.providerOpenedAt,receivedAtProviderLocal:sale.providerReceivedAt,
          totalAmount:sale.totalAmount,isCancelled:sale.hasCancellation,isReversed:sale.reversed,
          hasPaymentRecord:sale.paymentRecorded});
        continue;
      }
      const sale = await readTabletCloudSale(
        token!.accessToken, ref, branchId, limitedFetch,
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
      pageMayBeIncomplete: incomplete,
      salesSampleIncomplete: incomplete || chosen.skipped > 0,
      sales,
    });
  } catch {
    // Nunca retornar o payload original do fornecedor nem dados de segredos.
    return reply({ ok: false, error: "pilot_sale_probe_unavailable" }, 503);
  }
}

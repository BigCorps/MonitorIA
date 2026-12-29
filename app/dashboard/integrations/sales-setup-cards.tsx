import { hasTouchPayOrigin } from "@/src/pdv/touchpay-client";
import { lastClosedDay, salesSetupAccess } from "@/src/pdv/sales-setup-access";
import { touchPayStore } from "@/src/touchpay/store";
import { touchPayVault } from "@/src/touchpay/vault";
import { TouchPayForm } from "./touchpay-form";
import { LinvixCheck } from "./linvix-check";
import styles from "./integration-request.module.css";

export async function SalesSetupCards({
  organizationId,
  userId,
}: {
  organizationId: string;
  userId: string;
}) {
  const touchPay = hasTouchPayOrigin() && !!process.env.MONITORIA_TOUCHPAY_CREDENTIALS_KEY_B64;
  const linvix = process.env.MONITORIA_LINVIX_DIAGNOSTIC === "true";
  if (!touchPay && !linvix) return null;
  try {
    const scope = await salesSetupAccess();
    if (!scope || scope.organizationId !== organizationId || scope.userId !== userId) return null;
    const sites = scope.sites.map(({ id, name }) => ({ id, name }));
    const yesterday = lastClosedDay();
    let touchPayPanel = null;
    if (touchPay) {
      try {
        touchPayVault();
        const allowed = new Set(sites.map((s) => s.id));
        const connections = (await touchPayStore(scope).connections()).filter((c) => allowed.has(c.siteId));
        touchPayPanel = <TouchPayForm sites={sites} connections={connections} yesterday={yesterday} />;
      } catch {
        touchPayPanel = <p>O cadastro da TouchPay está temporariamente indisponível.</p>;
      }
    }
    return (
      <>
        {touchPayPanel && (
          <section className={styles.pdvPilot} aria-labelledby="touchpay-heading">
            <div className={styles.pdvPilotHead}>
              <div className={styles.pdvPilotIcon} aria-hidden="true">
                TP
              </div>
              <div>
                <small>TOUCHPAY · VENDAS POR UNIDADE</small>
                <h2 id="touchpay-heading">Conectar TouchPay</h2>
              </div>
            </div>
            {touchPayPanel}
          </section>
        )}
        {linvix && (
          <section className={styles.pdvPilot} aria-labelledby="linvix-heading">
            <div className={styles.pdvPilotHead}>
              <div className={styles.pdvPilotIcon} aria-hidden="true">
                LX
              </div>
              <div>
                <small>LINVIX · RELATÓRIO 1004</small>
                <h2 id="linvix-heading">Conferir vendas detalhadas</h2>
              </div>
            </div>
            <LinvixCheck sites={sites} yesterday={yesterday} />
          </section>
        )}
      </>
    );
  } catch {
    return null;
  }
}

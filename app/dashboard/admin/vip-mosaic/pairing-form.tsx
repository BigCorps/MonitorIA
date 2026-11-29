"use client";

import { useActionState } from "react";
import { issueVipMosaicPairingCode, revokeVipMosaicPairingCode } from "./pairing-actions";

export function VipMosaicPairingForm({ organizations }: { organizations: readonly string[] }) {
  const [state, action, pending] = useActionState(issueVipMosaicPairingCode, null);
  const [revocation, revoke, revoking] = useActionState(revokeVipMosaicPairingCode, null);
  return (
    <div>
      <h2>Parear uma instalação VIP</h2>
      <form action={action}>
        <label>
          Organização
          <select name="organization" required defaultValue="">
            <option value="" disabled>Selecione a organização</option>
            {organizations.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>{" "}
        <label>
          ID do local dedicado
          <input name="site" type="text" required maxLength={36} autoComplete="off" spellCheck={false} />
        </label>{" "}
        <button className="panel-primary-action" type="submit" disabled={pending}>
          {pending ? "Gerando código…" : "Gerar código temporário"}
        </button>
      </form>
      {!pending && state && ("error" in state ? <p role="alert">{state.error}</p> : (
        <p role="status">
          Código de uso único <code>{state.code}</code>. Válido até{" "}
          {new Date(state.expiresAt).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" })} (Brasília).
        </p>
      ))}
      <form action={revoke}>
        <h3>Revogar um código de pareamento</h3>
        <label>
          Organização
          <select name="organization" required defaultValue="">
            <option value="" disabled>Selecione a organização</option>
            {organizations.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <label>
          Código de uso único
          <input name="code" type="password" required minLength={43} maxLength={43} autoComplete="off" />
        </label>
        <button type="submit" disabled={revoking}>Revogar código</button>
        {!revoking && revocation && <p role="status">{revocation}</p>}
      </form>
    </div>
  );
}

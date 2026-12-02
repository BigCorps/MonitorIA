"use client";

import { useState, useRef } from "react";
import billing from "@/app/dashboard/billing/billing.module.css";

export function ProtectPixCopy({ code }: { code: string }) {
  const [message, setMessage] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setMessage("Código Pix copiado.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setMessage("Selecione e copie o código manualmente.");
    }
  }
  return <>
    <label><span>Pix copia e cola</span><textarea ref={field} value={code} readOnly rows={5} onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" onClick={() => void copy()}>Copiar código Pix</button>
    {message && <small role="status" className={billing.successNotice}>{message}</small>}
  </>;
}

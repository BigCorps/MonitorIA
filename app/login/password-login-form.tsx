"use client";

import Link from "next/link";
import { useActionState, useEffect } from "react";
import type { PasswordLoginState } from "./actions";

type Props = {
  next: string;
  loginAction: (
    previousState: PasswordLoginState,
    formData: FormData,
  ) => Promise<PasswordLoginState>;
};

const INITIAL_STATE: PasswordLoginState = { status: "idle" };

export function PasswordLoginForm({ next, loginAction }: Props) {
  const [state, formAction, pending] = useActionState(
    loginAction,
    INITIAL_STATE,
  );

  useEffect(() => {
    if (state.status !== "authenticated") return;

    // A navegação de documento completo espera os cookies de sessão do
    // Server Action e evita uma transição RSC frágil no primeiro login.
    window.location.replace(state.next);
  }, [state]);

  return (
    <form action={formAction} className="auth-form">
      <input type="hidden" name="next" value={next} />

      <label>
        <span>E-mail</span>
        <input
          name="email"
          type="email"
          autoComplete="email"
          placeholder="voce@empresa.com.br"
          required
        />
      </label>

      <label>
        <span>Senha</span>
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="Mínimo de 8 caracteres"
          minLength={8}
          required
        />
      </label>

      <div className="auth-inline-row">
        <Link href="/forgot-password">Esqueci minha senha</Link>
      </div>

      <button className="auth-submit" type="submit" disabled={pending}>
        {pending ? "Entrando..." : "Entrar com senha"}
      </button>
    </form>
  );
}

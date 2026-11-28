"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import { createClient } from "@/src/lib/supabase/client";
import { loginWithPassword } from "./actions";
import styles from "./login-auth.module.css";

type Props = { next: string };

function loginErrorMessage(error: unknown): string {
  const code = (error && typeof error === "object" && "code" in error)
    ? String(error.code ?? "") : "";
  const message = (error instanceof Error ? error.message : String(error ?? "")).toLowerCase();
  const normalized = (code + " " + message).toLowerCase();

  if (/email_not_confirmed|email not confirmed/.test(normalized)) {
    return "Seu e-mail ainda precisa ser confirmado. Confira a mensagem da MonitorIA.";
  }
  if (/auth_method_disabled|method disabled/.test(normalized)) {
    return "Esta forma de entrar não está liberada para a sua conta. Use outra opção.";
  }
  if (/invalid_credentials|invalid login credentials/.test(normalized)) {
    return "E-mail ou senha incorretos. Confira os dados e tente novamente.";
  }
  return "Não foi possível concluir o acesso agora. Tente novamente.";
}

export function PasswordLoginForm({ next }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;

    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const password = String(form.get("password") ?? "");
    if (!email || password.length < 8) {
      setErrorMessage("Informe um e-mail válido e uma senha com pelo menos 8 caracteres.");
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;

      // Aguarde a sessão/cookies estarem persistidos antes da primeira página privada.
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!data.session) throw new Error("auth_session_missing");

      // Login por documento completo: não usa a transição RSC do Next.js
      // que pode falhar em webviews após autenticação.
      window.location.replace(next);
    } catch (error) {
      setErrorMessage(loginErrorMessage(error));
      setLoading(false);
    }
  }

  return (
    <form action={loginWithPassword} onSubmit={handleSubmit} className="auth-form" aria-busy={loading}>
      <input type="hidden" name="next" value={next} />
      {errorMessage ? <div className="form-alert error" role="alert">{errorMessage}</div> : null}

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

      <button className="auth-submit" type="submit" disabled={loading} aria-busy={loading}>
        {loading ? <span className={styles.spinner} aria-hidden="true" /> : null}
        <span role="status" aria-live="polite">{loading ? "Entrando..." : "Entrar com senha"}</span>
      </button>
    </form>
  );
}

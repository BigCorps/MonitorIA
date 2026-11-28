import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("login por senha não usa redirecionamento via Server Action/RSC", () => {
  const form = readFileSync("app/login/password-login-form.tsx", "utf8");
  const page = readFileSync("app/login/page.tsx", "utf8");

  assert.match(form, /supabase\.auth\.signInWithPassword/);
  assert.match(form, /supabase\.auth\.getSession/);
  assert.match(form, /window\.location\.replace\(next\)/);
  assert.match(form, /event\.preventDefault\(\)/);
  assert.match(form, /type="password"/);
  assert.match(page, /<PasswordLoginForm next=\{next\}/);
  assert.doesNotMatch(page, /action=\{loginWithPassword\}/);
  assert.doesNotMatch(form, /router\.push\(|redirect\(/);
});

test("login sem JavaScript envia a senha por POST com o destino original", () => {
  const form = readFileSync("app/login/password-login-form.tsx", "utf8");
  assert.match(form, /<form action=\{loginWithPassword\} onSubmit=\{handleSubmit\}/);
  assert.match(form, /<input type="hidden" name="next" value=\{next\}/);
});

test("login e autenticador exibem feedback visual durante a autenticação", () => {
  const password = readFileSync("app/login/password-login-form.tsx", "utf8");
  const social = readFileSync("app/login/auth-buttons.tsx", "utf8");
  const mfa = readFileSync("app/auth/mfa/mfa-challenge.tsx", "utf8");
  const loginCss = readFileSync("app/login/login-auth.module.css", "utf8");
  const mfaCss = readFileSync("app/auth/mfa/mfa.module.css", "utf8");

  assert.match(password, /disabled=\{loading\} aria-busy=\{loading\}/);
  assert.match(password, /styles\.spinner/);
  assert.match(social, /aria-busy=\{loading === "google"\}/);
  assert.match(social, /aria-busy=\{loading === "passkey"\}/);
  assert.match(social, /styles\.spinner/);
  assert.match(mfa, /aria-busy=\{working\}/);
  assert.match(mfa, /styles\.spinner/);
  assert.match(loginCss, /prefers-reduced-motion: reduce/);
  assert.match(mfaCss, /prefers-reduced-motion: reduce/);
});

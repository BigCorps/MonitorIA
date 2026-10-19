import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("login por senha usa navegação de documento completo após autenticar", () => {
  const action = readFileSync("app/login/actions.ts", "utf8");
  const form = readFileSync("app/login/password-login-form.tsx", "utf8");
  const page = readFileSync("app/login/page.tsx", "utf8");

  assert.match(action, /return \{ status: "authenticated", next \}/);
  assert.match(form, /window\.location\.replace\(state\.next\)/);
  assert.match(form, /useActionState/);
  assert.match(form, /<input type="hidden" name="next" value=\{next\}/);
  assert.match(form, /name="password"/);
  assert.match(page, /<PasswordLoginForm next=\{next\} loginAction=\{loginWithPassword\}/);
  assert.doesNotMatch(action, /signInWithPassword[\s\S]*?redirect\(next\)/);
});

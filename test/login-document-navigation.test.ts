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

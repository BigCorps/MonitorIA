import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("VIP compartilha exatamente a navegação responsiva, logo e menus Standard", async () => {
  const [vipLayout, sidebar, sharedCss] = await Promise.all([
    read("app/vip/dashboard/layout.tsx"),
    read("app/dashboard/dashboard-sidebar-client.tsx"),
    read("app/dashboard/dashboard-sidebar.module.css"),
  ]);
  assert.match(vipLayout, /DashboardSidebarClient/);
  assert.match(vipLayout, /DashboardSourceProvider/);
  assert.match(vipLayout, /variant="vip"/);
  assert.match(sidebar, /src=\{variant === "vip" \? "\/vip-favicon\.svg" : "\/favicon\.svg"\}/);
  assert.match(sidebar, /id: "overview"/);
  assert.match(sidebar, /id: "monitoring"/);
  assert.match(sidebar, /id: "cameras"/);
  assert.doesNotMatch(sidebar, /id: "recordings"/);
  // A análise avulsa continua exclusivamente na jornada de primeiro acesso.
  assert.match(await read("app/dashboard/first-run-setup.tsx"), /href="\/dashboard\/recordings"/);
  assert.match(sidebar, /id: "search"/);
  assert.match(sidebar, /id: "integrations"/);
  assert.match(sidebar, /preview && item\.id !== "overview"/);
  assert.match(sharedCss, /\.vipBadge/);
  assert.doesNotMatch(vipLayout, /Laboratório VIP/);
});

test("VIP com contrato ativo usa a home Standard, sem cópia do mesmo produto", async () => {
  const [vipPage, standardPage, standardLayout, standardSidebar, theme, css] = await Promise.all([
    read("app/vip/dashboard/page.tsx"),
    read("app/dashboard/page.tsx"),
    read("app/dashboard/layout.tsx"),
    read("app/dashboard/dashboard-sidebar.tsx"),
    read("app/vip/dashboard/vip-shared-theme.css"),
    read("app/dashboard/overview.module.css"),
  ]);
  assert.match(vipPage, /redirect\("\/dashboard"\)/);
  assert.match(standardPage, /getVipProjectForOrganization/);
  assert.match(standardLayout, /activeVipProject/);
  assert.match(standardLayout, /vip-dashboard-shell/);
  assert.match(standardSidebar, /variant=\{vipActive \? "vip" : "standard"\}/);
  // Fundo claro igual ao Standard, textos escuros e dourado somente nos acentos VIP.
  assert.match(theme, /--dashboard-surface: #ffffff/);
  assert.match(theme, /--dashboard-text: #142033/);
  assert.match(theme, /background: #f2f5f9/);
  assert.match(theme, /--dashboard-accent: #896812/);
  assert.match(theme, /\.vip-dashboard-shell \.dashboard-sidebar \{[\s\S]*?background: #080b0f/);
  assert.match(css, /var\(--dashboard-surface/);
});

test("QA sem pagamento imita layout da visão geral, sem liberar funcionalidades pagas", async () => {
  const [page, layout, preview, beta, project, actions] = await Promise.all([
    read("app/vip/dashboard/page.tsx"),
    read("app/vip/dashboard/layout.tsx"),
    read("src/vip/qa-preview.ts"),
    read("app/vip/dashboard/beta/page.tsx"),
    read("app/vip/dashboard/projects/[projectId]/page.tsx"),
    read("app/vip/dashboard/projects/[projectId]/actions.ts"),
  ]);
  for (const part of ["overview.aiCard", "overview.metrics", "overview.mainGrid", "overview.timelineCard", "overview.statusCard"]) {
    assert.ok(page.includes(part), part);
  }
  assert.match(page, /getVipQaPreviewForOrganization/);
  assert.match(layout, /preview=\{Boolean\(eligiblePreview\)\}/);
  assert.match(preview, /\.eq\("status", "awaiting_payment"\)/);
  assert.match(preview, /invoice\?\.status !== "open"/);
  assert.match(beta, /!isInternalOperatorEmail\(user\.email\)/);
  assert.doesNotMatch(project, /LABORATÓRIO VIP/);
  assert.match(actions, /\.eq\("status", "active"\)/);
  assert.doesNotMatch(page, /upsert\(|\.update\(|\.insert\(/);
});

test("VIP mobile usa dourado no hamburger e fecha menu; Standard mantém a própria cor", async () => {
  const [sidebar, css] = await Promise.all([
    read("app/dashboard/dashboard-sidebar-client.tsx"),
    read("app/dashboard/dashboard-sidebar.module.css"),
  ]);
  assert.match(sidebar, /className=\{styles\.menuButton\}[\s\S]*?data-variant=\{variant\}/);
  assert.match(css, /\.menuButton\[data-variant="vip"\]/);
  assert.match(css, /\.drawerHeader button\[data-variant="vip"\]/);
  assert.match(css, /color: #d4af37/);
});
